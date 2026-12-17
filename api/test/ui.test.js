import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { build } from '../src/server.js';
import { buildUi } from '../src/ui.js';

const TOKEN = 'test-admin-token';
const admin = { 'x-api-key': TOKEN };
const agent = { 'x-client-id': 'acme' };

// Grafana, as far as the screen is concerned: who a session cookie belongs to.
const SESSIONS = {
  'grafana_session=boss': { login: 'boss', isGrafanaAdmin: true },
  'grafana_session=viewer': { login: 'jane', isGrafanaAdmin: false },
};
const grafana = async (url, { headers }) => {
  assert.equal(url, 'http://grafana:3000/api/user');
  const u = SESSIONS[headers.cookie];
  return u ? { ok: true, json: async () => u } : { ok: false, status: 401, json: async () => ({}) };
};

function setup({ fetchImpl = grafana, dbPath = ':memory:' } = {}) {
  const api = build({ dbPath, adminToken: TOKEN, clients: { acme: 'Acme B.V.' } });
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-ui-'));
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<!DOCTYPE html><title>Backups</title>');
  fs.writeFileSync(path.join(uiDir, 'app.js'), 'console.log(1)');
  const ui = buildUi({ api, adminToken: TOKEN, grafanaUrl: 'http://grafana:3000', fetchImpl, uiDir });
  return { api, ui, close: async () => { await ui.close(); await api.close(); fs.rmSync(uiDir, { recursive: true }); } };
}
const as = (who, extra = {}) => ({ cookie: `grafana_session=${who}`, ...extra });

test('the screen is only for a signed-in Grafana server admin', async () => {
  const { ui, close } = setup();
  assert.equal((await ui.inject({ url: '/backups/' })).statusCode, 401, 'no session');
  assert.equal((await ui.inject({ url: '/backups/', headers: as('nobody') })).statusCode, 401, 'a session Grafana does not know');
  assert.equal((await ui.inject({ url: '/backups/', headers: as('viewer') })).statusCode, 403, 'signed in, but not an admin');
  assert.equal((await ui.inject({ url: '/backups/api/overview', headers: as('viewer') })).statusCode, 403);

  const page = await ui.inject({ url: '/backups/', headers: as('boss') });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /<title>Backups/);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'self'/, 'only Grafana, on this domain, may frame it');
  assert.equal((await ui.inject({ url: '/backups/app.js', headers: as('boss') })).headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal((await ui.inject({ url: '/backups/server.js', headers: as('boss') })).statusCode, 404);
  const bare = await ui.inject({ url: '/backups?client=acme', headers: as('boss') });
  assert.equal(bare.headers.location, '/backups/?client=acme');
  await close();
});

test('when Grafana does not answer, the screen says so instead of refusing', async () => {
  const { ui, close } = setup({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal((await ui.inject({ url: '/backups/', headers: as('boss') })).statusCode, 503);
  await close();
});

test('the screen reaches only its own routes of the API, and never the agent side', async () => {
  const { ui, close } = setup();
  const h = as('boss');
  assert.equal((await ui.inject({ url: '/backups/api/overview', headers: h })).statusCode, 200);
  assert.equal((await ui.inject({ url: '/backups/api/runs', headers: h })).statusCode, 404, 'not on the list');
  assert.equal((await ui.inject({ url: '/backups/api/../agent/job?host=x', headers: { ...h, ...agent } })).statusCode, 404);
  assert.equal((await ui.inject({ url: '/agent/job?host=x', headers: { ...h, ...agent } })).statusCode, 404);
  assert.equal((await ui.inject({ url: '/api/overview', headers: { ...h, ...admin } })).statusCode, 404);
  await close();
});

test('a change needs the screen\'s own header, and is audited under the Grafana login', async () => {
  const dbPath = path.join(os.tmpdir(), `em-ui-${Date.now()}.db`);
  const { ui, close } = setup({ dbPath });
  const job = { client: 'acme', host: 'web-01', type: 'backup', schedule: 'nightly' };
  const forged = await ui.inject({ method: 'POST', url: '/backups/api/jobs', headers: as('boss'), payload: job });
  assert.equal(forged.statusCode, 403, 'a form on another site cannot send X-Requested-With');

  const res = await ui.inject({ method: 'POST', url: '/backups/api/jobs',
    headers: as('boss', { 'x-requested-with': 'backup-control' }), payload: job });
  assert.equal(res.statusCode, 201);
  await close();
  const db = new Database(dbPath, { readonly: true });
  assert.deepEqual(db.prepare('SELECT actor, action FROM audit').all(), [{ actor: 'boss', action: 'job.backup' }]);
  db.close();
  fs.rmSync(dbPath, { force: true });
});

test('the agent reports its machine, and the overview carries it without the folder scan', async () => {
  const { api, close } = setup();
  const report = await api.inject({ method: 'POST', url: '/agent/inventory?host=web-01', headers: agent, payload: {
    databases: [{ name: 'app', engine: 'postgres', var: 'DB_APP' }, { name: 'Bad Name', engine: 'x' }],
    volumes: [{ name: 'app_data', size_bytes: 1024, containers: ['app'] }],
    dirs: [{ path: '/etc', size_bytes: 10 }, { path: '/srv/../etc' }, { path: 'relative' }],
    repository: 's3:example/web-01', repository_size_bytes: 5e9, max_age_hours: 26,
    check: { ok: true, at: '2026-12-17T03:10:00Z' },
  } });
  assert.equal(report.statusCode, 201);

  const o = (await api.inject({ url: '/api/overview?client=acme', headers: admin })).json();
  assert.deepEqual(o.clients, { acme: 'Acme B.V.' });
  assert.equal(o.hosts.length, 1);
  const inv = o.hosts[0].inventory;
  assert.deepEqual(inv.databases.map((d) => d.name), ['app'], 'a name that is not a database name is dropped');
  assert.equal(inv.volumes[0].containers[0], 'app');
  assert.equal(inv.check.ok, true);
  assert.equal(inv.dirs, undefined, 'the folder scan is fetched with the editor only');

  const scan = (await api.inject({ url: '/api/inventory?client=acme&host=web-01', headers: admin })).json();
  assert.deepEqual(scan.dirs.map((d) => d.path), ['/etc'], 'only absolute paths without ..');
  await close();
});

test('the overview has the schedules, recent runs, snapshots and jobs of one client', async () => {
  const { api, close } = setup();
  await api.inject({ method: 'POST', url: '/api/schedules', headers: admin,
    payload: { client: 'acme', host: 'web-01', name: 'nightly', cron: '0 3 * * *', sources: { paths: ['/etc'] } } });
  const now = new Date().toISOString();
  await api.inject({ method: 'POST', url: '/agent/runs?host=web-01', headers: agent,
    payload: { schedule: 'nightly', started_at: now, finished_at: now, ok: false,
      summary: { errors: ['database app: the dump failed'], dumps: { app: false } } } });
  await api.inject({ method: 'POST', url: '/agent/runs?host=web-01', headers: agent,
    payload: { schedule: 'nightly', started_at: '2020-01-01T03:00:00Z', finished_at: '2020-01-01T03:04:00Z', ok: true } });
  await api.inject({ method: 'POST', url: '/api/jobs', headers: { ...admin, 'x-actor': 'boss' },
    payload: { client: 'acme', host: 'web-01', type: 'check', label: 'Integrity check' } });
  await api.inject({ method: 'POST', url: '/api/jobs', headers: admin,
    payload: { client: 'globex', host: 'db-01', type: 'backup' } });

  const o = (await api.inject({ url: '/api/overview?client=acme', headers: admin })).json();
  assert.equal(o.schedules.length, 1);
  assert.equal(o.runs.length, 1, 'only the last eight days');
  assert.deepEqual(o.runs[0].summary.dumps, { app: false });
  assert.equal(o.jobs.length, 1, 'only this client\'s jobs');
  assert.equal(o.jobs[0].type, 'check');
  assert.equal(o.jobs[0].payload.label, 'Integrity check');
  assert.equal(typeof o.max_age_hours, 'number');
  await close();
});

test('a job of an unknown type is refused', async () => {
  const { api, close } = setup();
  const res = await api.inject({ method: 'POST', url: '/api/jobs', headers: admin,
    payload: { client: 'acme', host: 'web-01', type: 'wipe' } });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /backup, restore or check/);
  await close();
});

test('a schedule can take every Docker volume, also ones created later', async () => {
  const { api, close } = setup();
  const res = await api.inject({ method: 'POST', url: '/api/schedules', headers: admin,
    payload: { client: 'acme', host: 'web-01', name: 'volumes', cron: '0 3 * * *', sources: { volumes: ['app_data', '*'] } } });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.json().sources.volumes, ['*'], 'every volume includes the named ones');
  assert.equal(res.json().backs_up, 'every Docker volume');
  const bad = await api.inject({ method: 'POST', url: '/api/schedules', headers: admin,
    payload: { client: 'acme', host: 'web-01', name: 'other', cron: '0 3 * * *', sources: { volumes: ['app*'] } } });
  assert.equal(bad.statusCode, 400);
  await close();
});
