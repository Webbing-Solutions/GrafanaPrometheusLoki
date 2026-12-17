// ─────────────────────────────────────────────────────────────────────────────
// The backup control screen
//
// A page of its own, shown in the Backups dashboard as an iframe. It is served
// on the same domain as Grafana, under /backups/, so the browser sends it
// Grafana's session cookie. Every request is checked against Grafana with that
// cookie: only a signed-in Grafana server admin gets the page or its data.
//
// The screen never holds the API token. Its calls go to /backups/api/…, which
// this server passes on to the API's own /api/… with the token, for a short
// list of routes only, and with the Grafana login as the actor for the audit
// log.
//
// It listens on a port of its own (UI_PORT), apart from the API: the route
// from outside points here, so it can never reach /api or /agent.
// ─────────────────────────────────────────────────────────────────────────────
import Fastify from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// What the screen may ask the API for. Anything else is refused here.
const ROUTES = [
  ['GET', /^overview$/],
  ['GET', /^inventory$/],
  ['POST', /^schedules$/],
  ['PATCH', /^schedules\/[0-9a-f-]{36}$/],
  ['DELETE', /^schedules\/[0-9a-f-]{36}$/],
  ['POST', /^jobs$/],
];

// Inline styles are used for positions in the timelines; scripts are only
// the screen's own files. Only Grafana's own pages, on this domain, may frame it.
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "connect-src 'self'", "frame-ancestors 'self'", "base-uri 'none'",
  "form-action 'none'", "object-src 'none'"].join('; ');

export function buildUi({ api, adminToken, grafanaUrl, logger = false, fetchImpl = fetch, uiDir = UI_DIR }) {
  const app = Fastify({ logger });

  // The files of the screen, read once: a new version comes with a new image.
  const files = new Map();
  for (const name of fs.existsSync(uiDir) ? fs.readdirSync(uiDir) : []) {
    const type = TYPES[path.extname(name)];
    if (type) files.set(name, { type, body: fs.readFileSync(path.join(uiDir, name)) });
  }

  // ── Who is asking: Grafana decides ───────────────────────────────────────
  // A session is asked about at most every 30 seconds. Signing out of Grafana
  // or losing admin rights therefore takes effect here within that time.
  const seen = new Map();
  async function whoIs(cookie) {
    if (!cookie) return null;
    const hit = seen.get(cookie);
    if (hit && hit.until > Date.now()) return hit.user;
    let user = null;
    try {
      const res = await fetchImpl(`${grafanaUrl}/api/user`, {
        headers: { cookie, accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const u = await res.json();
        user = { login: String(u.login || u.email || 'unknown'), admin: u.isGrafanaAdmin === true };
      }
    } catch (e) {
      app.log.warn({ error: e.message }, 'Grafana did not answer the session check');
      return undefined; // unknown, not refused: not cached
    }
    if (seen.size > 1000) seen.clear();
    seen.set(cookie, { user, until: Date.now() + 30_000 });
    return user;
  }

  app.addHook('onSend', async (req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
  });

  const page = (title, text) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:14px/1.5 Inter,"Segoe UI",system-ui,sans-serif;color:#464f59;display:grid;place-items:center;min-height:90vh;margin:0}
p{max-width:28rem;text-align:center}b{color:#1d2329}</style></head><body><p><b>${title}</b><br>${text}</p></body></html>`;

  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/health') return;
    const user = await whoIs(req.headers.cookie);
    const wantsPage = !req.url.startsWith('/backups/api/');
    if (user === undefined) {
      return wantsPage
        ? reply.code(503).type('text/html').send(page('Grafana is not answering', 'The backup screen checks your Grafana session before it shows anything. Try again in a moment.'))
        : reply.code(503).send({ error: 'Grafana did not answer the session check' });
    }
    if (!user) {
      return wantsPage
        ? reply.code(401).type('text/html').send(page('Not signed in', 'Open this screen from the Backups dashboard in Grafana.'))
        : reply.code(401).send({ error: 'not signed in to Grafana' });
    }
    if (!user.admin) {
      return wantsPage
        ? reply.code(403).type('text/html').send(page('For administrators', 'Only Grafana server admins can manage backups.'))
        : reply.code(403).send({ error: 'only Grafana server admins can manage backups' });
    }
    req.user = user;
  });

  app.get('/health', async () => ({ ok: true }));

  app.get('/backups', async (req, reply) => {
    const q = req.url.indexOf('?');
    return reply.redirect(`/backups/${q < 0 ? '' : req.url.slice(q)}`);
  });

  const serve = (name, reply) => {
    const f = files.get(name);
    if (!f) return reply.code(404).send({ error: 'not found' });
    // The page itself always fresh; its files may be kept briefly.
    reply.header('Cache-Control', name === 'index.html' ? 'no-store' : 'private, max-age=300');
    return reply.type(f.type).send(f.body);
  };
  app.get('/backups/', async (req, reply) => serve('index.html', reply));
  app.get('/backups/:file', async (req, reply) => serve(req.params.file, reply));

  // ── The screen's calls, passed on with the token ─────────────────────────
  app.route({
    method: ['GET', 'POST', 'PATCH', 'DELETE'],
    url: '/backups/api/*',
    handler: async (req, reply) => {
      const rest = req.params['*'];
      if (!ROUTES.some(([m, re]) => m === req.method && re.test(rest))) {
        return reply.code(404).send({ error: 'not found' });
      }
      // A page on another site cannot set this header without the browser
      // asking first, and nothing here answers that question: so a change
      // can only come from this screen itself.
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'backup-control') {
        return reply.code(403).send({ error: 'missing X-Requested-With' });
      }
      const q = req.url.indexOf('?');
      const res = await api.inject({
        method: req.method,
        url: `/api/${rest}${q < 0 ? '' : req.url.slice(q)}`,
        headers: { 'x-api-key': adminToken, 'x-actor': req.user.login,
          ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        payload: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      });
      reply.header('Cache-Control', 'no-store');
      return reply.code(res.statusCode).type('application/json').send(res.body);
    },
  });

  return app;
}
