// ─────────────────────────────────────────────────────────────────────────────
// The backup control screen's data.
//
// Every 10 s the screen asks the API for one overview (src/server.js,
// /api/overview, through src/ui.js) and builds from it what app.js shows:
// per host its schedules, runs, recovery points, databases and volumes, and
// what is wrong. Nothing is worked out on the server that the screen can
// work out from the facts itself.
// ─────────────────────────────────────────────────────────────────────────────
'use strict';

const qs = new URLSearchParams(location.search);
// The dashboard passes its Client variable; without one, every client.
const scopeClient = /^[a-z0-9][a-z0-9_-]{0,40}$/.test(qs.get('client') || '') ? qs.get('client') : null;
const H = 3600e3;
const WINDOW = 168; // hours of history a timeline shows
const BACKUP_CONTAINER = 'grafana-prometheus-loki-backup';

let O = null;        // the last overview from the API
let D = null;        // what the screen shows, built from O
let hosts = [];
const dirsCache = new Map(); // host key → its folder scan, fetched for the editor

// ── Talking to the API ─────────────────────────────────────────────────────
// Relative to /backups/, so through this screen's own server, which adds the
// token. A change carries X-Requested-With, which a page on another site
// cannot send.
async function call(method, path, body) {
  const headers = { accept: 'application/json' };
  if (method !== 'GET') headers['x-requested-with'] = 'backup-control';
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`api/${path}`, { method, headers, credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

// ── Cron ───────────────────────────────────────────────────────────────────
// Enough of cron to say when a schedule runs next, and how often.
function cronFields(cron) {
  const [mi, ho, dm, mo, dw] = String(cron).trim().split(/\s+/);
  const parse = (field, lo, hi) => {
    const set = new Set();
    for (const part of String(field).split(',')) {
      const [range, stepText] = part.split('/');
      const step = Math.max(1, +stepText || 1);
      let a; let b;
      if (range === '*') { a = lo; b = hi; } else if (range.includes('-')) { [a, b] = range.split('-').map(Number); } else { a = +range; b = stepText ? hi : a; }
      for (let v = a; v <= b; v += step) if (v >= lo && v <= hi) set.add(v);
    }
    return set;
  };
  return { mi: [...parse(mi, 0, 59)].sort((a, b) => a - b), ho: [...parse(ho, 0, 23)].sort((a, b) => a - b),
    dm: parse(dm, 1, 31), mo: parse(mo, 1, 12), dw: new Set([...parse(dw, 0, 7)].map((d) => d % 7)),
    dmAny: dm === '*', dwAny: dw === '*' };
}
// The next n times (ms) a cron line fires after `from`. Times are UTC.
function cronNext(cron, from, n = 1) {
  const f = cronFields(cron);
  const out = [];
  const start = new Date(from);
  for (let day = 0; day < 400 && out.length < n; day++) {
    const base = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + day);
    const d = new Date(base);
    const dom = f.dm.has(d.getUTCDate()); const dow = f.dw.has(d.getUTCDay());
    const dayOk = f.mo.has(d.getUTCMonth() + 1)
      && (f.dmAny && f.dwAny ? true : f.dmAny ? dow : f.dwAny ? dom : dom || dow);
    if (!dayOk) continue;
    for (const h of f.ho) for (const m of f.mi) {
      const t = base + h * H + m * 60e3;
      if (t > from && out.length < n) out.push(t);
    }
  }
  return out;
}
const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const nth = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
// A cron line in words, for the presets the editor makes; anything else as is.
function humanCron(cron) {
  const [mi, ho, dm, mo, dw] = String(cron).trim().split(/\s+/);
  const num = (x) => /^\d+$/.test(x);
  const at = () => `${ho.padStart(2, '0')}:${mi.padStart(2, '0')}`;
  if (mo !== '*') return cron;
  if (num(mi) && ho === '*' && dm === '*' && dw === '*') return `Every hour at :${mi.padStart(2, '0')}`;
  if (!num(mi) || !num(ho)) return cron;
  if (dm === '*' && dw === '*') return `Every day at ${at()}`;
  if (num(dm) && dw === '*') return `Monthly on the ${nth(+dm)} at ${at()}`;
  if (dm === '*' && /^[0-7](,[0-7])*$/.test(dw)) {
    const days = [...new Set(dw.split(',').map((d) => +d % 7))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    return days.length === 7 ? `Every day at ${at()}` : days.length === 1 ? `${WEEKDAYS[days[0]]} at ${at()}` : `${days.map((d) => SHORT[d]).join(', ')} at ${at()}`;
  }
  return cron;
}

// ── Words for what went wrong ──────────────────────────────────────────────
const ENGINES = { postgres: 'PostgreSQL', mysql: 'MySQL', mongodb: 'MongoDB', redis: 'Redis', mssql: 'SQL Server' };
function runMessage(r) {
  const e = r.summary?.errors?.[0];
  if (!e) return 'The run failed';
  const db = /^database ([a-z0-9-]+): /.exec(e);
  if (db) return `The “${db[1]}” database was not dumped`;
  if (/does not exist on the host/.test(e)) return 'A folder in this schedule is missing on the host';
  if (/repository/.test(e)) return 'The repository could not be reached';
  if (/nothing to back up/.test(e)) return 'This schedule has nothing to back up on this host';
  if (/file backup failed/.test(e)) return 'The file backup failed';
  return e.length > 90 ? e.slice(0, 88) + '…' : e;
}
// What to do about it: the action that fixes the cause, in a sentence.
function hintFor(errors, h) {
  const text = errors.join('\n');
  const db = /database ([a-z0-9-]+): /.exec(text)?.[1];
  const v = db && h.dumps.find((d) => d.name === db)?.var;
  const where = v ? `${v} in the agent’s environment` : 'the database’s variable in the agent’s environment';
  if (/password authentication failed|Access denied|Authentication failed|auth.*fail/i.test(text)) {
    return `The backup user’s password no longer matches the database. Update ${where}, then retry.`;
  }
  if (/Connection refused|could not translate|does not resolve|timed? ?out|No route to host|Can't connect/i.test(text)) {
    return `The backup could not reach the database. Check that it is running and that ${where} points at it, then retry.`;
  }
  if (/does not exist on the host/.test(text)) return 'A folder this schedule backs up is gone. Edit the schedule, or put the folder back, then retry.';
  if (/repository/.test(text)) return 'Check RESTIC_REPOSITORY and the storage credentials in the agent’s environment, then retry.';
  return 'The backup logs have the whole story. Fix the cause, then retry.';
}

// ── The model ──────────────────────────────────────────────────────────────
function buildModel(o, NOW) {
  const ago = (iso) => (iso ? (NOW - Date.parse(iso)) / H : null);
  const clients = { ...o.clients };
  for (const r of o.hosts) clients[r.client] = clients[r.client] || r.client;
  // A host name can repeat across clients; the screen then adds the client.
  const count = {};
  for (const r of o.hosts) count[r.host] = (count[r.host] || 0) + 1;
  let poll = 30;

  const list = o.hosts.map((r) => {
    const inv = r.inventory || {};
    const host = count[r.host] > 1 ? `${r.host} (${r.client})` : r.host;
    poll = Math.max(poll, inv.poll_seconds || 30);
    const h = {
      client: r.client, clientName: clients[r.client], host, name: r.host,
      agentSeen: Math.max(0, Math.round((NOW - Date.parse(r.last_seen)) / 1000)),
      inventoryAt: r.inventory_at,
      sizeGB: inv.repository_size_bytes != null ? inv.repository_size_bytes / 2 ** 30 : null,
      repo: inv.repository || null,
      check: inv.check ? { ok: inv.check.ok, hoursAgo: ago(inv.check.at), message: inv.check.message || '' }
        : { ok: true, hoursAgo: null, message: '' },
      volumes: (inv.volumes || []).map((v) => ({ name: v.name, sizeGB: v.size_bytes != null ? v.size_bytes / 2 ** 30 : null,
        container: v.containers?.length ? v.containers.join(', ') : 'no container' })),
      dirs: dirsCache.get(`${r.client}/${r.host}`) || [],
      failure: null, failingDump: null, job: null,
    };
    // Ten polls missed, and at least ten minutes: the agent is away.
    h.agentSilent = h.agentSeen > Math.max(600, (inv.poll_seconds || 30) * 10);

    // Runs, newest first, each with the snapshots it made.
    const mine = (x) => x.client === r.client && x.host === r.host;
    h.runs = o.runs.filter(mine).map((x) => {
      const started = Date.parse(x.started_at); const finished = Date.parse(x.finished_at);
      return { key: x.id, hoursAgo: (NOW - finished) / H, started, finished, ok: x.ok, schedule: x.schedule,
        duration: x.summary?.duration_seconds ?? Math.round((finished - started) / 1000),
        errors: x.summary?.errors || [], dumps: x.summary?.dumps || {},
        message: x.ok ? null : runMessage(x), parts: [] };
    });
    const loose = [];
    for (const n of o.snapshots.filter(mine)) {
      const t = Date.parse(n.time);
      const p = part(n, t, inv);
      const run = h.runs.find((x) => x.schedule === (n.schedule || 'manual') && t >= x.started - 120e3 && t <= x.finished + 120e3);
      if (run) run.parts.push(p); else loose.push([n.schedule || 'manual', p]);
    }
    // Snapshots older than the run history still restore: grouped by
    // schedule into the moments they were made, half an hour apart at most.
    loose.sort((a, b) => b[1].time - a[1].time);
    const groups = [];
    for (const [sched, p] of loose) {
      const g = groups.find((x) => x.schedule === sched && x.first - p.time < 30 * 60e3);
      if (g) g.parts.push(p); else groups.push({ schedule: sched, first: p.time, parts: [p] });
    }
    for (const g of groups) {
      h.runs.push({ key: g.parts[0].id, hoursAgo: (NOW - g.first) / H, ok: true, schedule: g.schedule, duration: null,
        errors: [], dumps: {}, message: null, parts: g.parts, synthetic: true });
    }
    h.runs.sort((a, b) => a.hoursAgo - b.hoursAgo);
    for (const x of h.runs) { if (x.parts.length && !x.synthetic) x.key = x.parts[0].id; }

    // Databases the agent may dump, and whether the last dump of each worked.
    h.dumps = (inv.databases || []).map((d) => {
      const last = h.runs.find((x) => !x.synthetic && d.name in x.dumps);
      return { name: d.name, engine: ENGINES[d.engine] || d.engine || 'database', var: d.var, problem: d.problem || null,
        ok: last ? last.dumps[d.name] : !d.problem };
    });
    h.failingDump = h.dumps.find((d) => !d.ok)?.name || null;

    // Schedules, with when they run next and how often.
    h.schedules = o.schedules.filter(mine).map((s) => {
      const nx = cronNext(s.cron, NOW, 3);
      const every = nx.length >= 3 ? (nx[2] - nx[0]) / 2 / H : 24;
      const src = s.sources || {};
      const sources = src.machine ? [{ kind: 'whole' }] : [];
      if (src.paths?.length) sources.push({ kind: 'paths', items: src.paths });
      if (src.volumes?.length) sources.push(src.volumes[0] === '*' ? { kind: 'volumes' } : { kind: 'volumes', items: src.volumes });
      if (src.databases?.length) sources.push({ kind: 'db', items: src.databases });
      const sc = { id: s.id, name: s.name, cron: s.cron, human: humanCron(s.cron), every, keep: s.keep, enabled: s.enabled, sources,
        next: h.agentSilent || !s.enabled || !nx.length ? null : (nx[0] - NOW) / H, failure: null };
      const last = h.runs.find((x) => x.schedule === s.name && !x.synthetic);
      if (last && !last.ok) {
        sc.failure = { title: last.message, log: last.errors.join('\n'), hint: hintFor(last.errors, h) };
      }
      return sc;
    });

    // What is wrong with the host as a whole.
    if (h.agentSilent) {
      h.failure = { title: `The agent has not reported for ${dur(h.agentSeen / 3600)}`,
        log: `Last contact ${new Date(Date.parse(r.last_seen)).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
        hint: 'No backups run while the agent is away, and queued jobs wait for it. Check that the server is up and its backup container is running.' };
    } else if (!h.check.ok) {
      h.failure = { title: 'The repository failed its integrity check', log: h.check.message,
        hint: 'Backups still run, but snapshots that use the damaged data may not restore. Run the check again to confirm, then repair the repository (restic repair) before you rely on it.' };
    } else if (!h.schedules.length) {
      h.failure = { title: 'Nothing is backed up yet', log: '', hint: 'This host has no schedule. Add one to start backing it up.' };
    }
    return h;
  });

  // Jobs: the one in progress per host, and what finished lately.
  const byKey = new Map(list.map((h) => [`${h.client}/${h.name}`, h]));
  const schedId = (h, name) => h?.schedules.find((s) => s.name === name)?.id || null;
  const label = (j) => j.payload.label || (j.type === 'check' ? 'Integrity check'
    : j.type === 'restore' ? `Restore of ${j.payload.kind === 'database' ? `database “${j.payload.database}”` : 'files'}`
    : j.payload.schedule ? `Back up now: ${j.payload.schedule}` : 'Back up now');
  const history = [];
  for (const j of o.jobs) {
    const h = byKey.get(`${j.client}/${j.host}`);
    const sched = schedId(h, j.payload.schedule || j.payload.for);
    if (j.state === 'pending' || j.state === 'running') {
      if (!h) continue;
      const since = Date.parse(j.state === 'running' ? j.claimed_at : j.created_at);
      const job = { id: j.id, type: j.type, state: j.state, secondsAgo: Math.max(0, Math.round((NOW - since) / 1000)), what: label(j), sched };
      // Running beats queued; among queued, the oldest goes first.
      if (!h.job || (job.state === 'running' && h.job.state !== 'running') || (job.state === h.job.state && job.secondsAgo > h.job.secondsAgo)) h.job = job;
    } else {
      history.push({ host: h?.host || j.host, client: j.client, sched, type: j.type, state: j.state,
        secondsAgo: Math.max(0, Math.round((NOW - Date.parse(j.finished_at)) / 1000)), what: label(j),
        message: (j.message || '').split('\n').filter(Boolean).pop() || (j.state === 'done' ? 'Finished' : 'Failed') });
    }
  }
  history.sort((a, b) => a.secondsAgo - b.secondsAgo);

  return { NOW, MAX_AGE: o.max_age_hours, WINDOW, POLL: poll, clients, hosts: list, history: history.slice(0, 15) };
}

// A snapshot as a part of a recovery point.
function part(n, time, inv) {
  const db = n.tags.includes('db');
  const name = db ? n.tags.find((t) => t !== 'db' && !String(t).startsWith('sched:')) : null;
  const paths = n.paths.map((p) => p.replace(/^\/rootfs/, '') || '/');
  const whole = paths.includes('/');
  const engine = db ? (ENGINES[(inv.databases || []).find((d) => d.name === name)?.engine] || 'database') : null;
  return {
    id: n.snapshot_id, time, kind: db ? 'db' : 'files',
    label: db ? name : whole ? 'Whole machine' : 'Files', engine,
    paths: paths.map((p) => p === '/var/lib/docker/volumes' ? 'every Docker volume'
      : p.startsWith('/var/lib/docker/volumes/') ? `volume ${p.split('/')[5]}` : p),
    sizeMB: n.size_bytes != null ? Math.round(n.size_bytes / 2 ** 20) : null,
  };
}

// Grafana Explore on this host's backup logs (or all its logs, for an agent
// that went silent). Opens in Grafana itself, outside the iframe.
function logsUrl(h, all = false) {
  const expr = `{client="${h.client}", instance="${h.name}"${all ? '' : `, container="${BACKUP_CONTAINER}"`}}`;
  const panes = { a: { datasource: 'loki', queries: [{ refId: 'A', expr, datasource: { type: 'loki', uid: 'loki' } }],
    range: { from: 'now-2d', to: 'now' } } };
  return `/explore?orgId=1&schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}
