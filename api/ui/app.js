// ─────────────────────────────────────────────────────────────────────────────
// The backup control screen. Its data comes from model.js; this draws it and
// turns clicks into calls to the API.
// ─────────────────────────────────────────────────────────────────────────────
'use strict';
const $ = (id) => document.getElementById(id);
const icon = (n, cls = '') => `<svg class="i ${cls}"><use href="#i-${n}"/></svg>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ── Time ──
const dur = (h) => {
  if (h == null) return 'never';
  const m = Math.round(h * 60);
  if (m < 60) return `${Math.max(m, 1)} min`;
  if (h < 48) { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return mm && hh < 10 ? `${hh} h ${mm} min` : `${Math.round(h)} h`; }
  const d = Math.floor(h / 24); return `${d} d ${Math.round(h - d * 24)} h`;
};
const secs = (s) => s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : dur(s / 3600);
const clock = (hoursAgo) => new Date(D.NOW - hoursAgo * 3600e3).toISOString().slice(11, 16);
const dayKey = (hoursAgo) => new Date(D.NOW - hoursAgo * 3600e3).toISOString().slice(0, 10);
const dayLabel = (key) => {
  const today = new Date(D.NOW).toISOString().slice(0, 10);
  const y = new Date(D.NOW - 864e5).toISOString().slice(0, 10);
  if (key === today) return 'Today';
  if (key === y) return 'Yesterday';
  if (key === new Date(D.NOW + 864e5).toISOString().slice(0, 10)) return 'Tomorrow';
  return new Date(key + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};

// ── Status ──
const ST = {
  silent:  { tone: 'crit', icon: 'unplug',   label: 'Agent silent', rank: 0 },
  damaged: { tone: 'crit', icon: 'shield',   label: 'Repository damaged', rank: 1 },
  old:     { tone: 'crit', icon: 'octagon',  label: 'Backup too old', rank: 2 },
  failed:  { tone: 'warn', icon: 'triangle', label: 'Last run failed', rank: 3 },
  running: { tone: 'info', icon: 'loader',   label: 'Backing up', rank: 4 },
  pending: { tone: 'info', icon: 'clock',    label: 'Queued', rank: 5 },
  ok:      { tone: 'ok',   icon: 'check',    label: 'Safe', rank: 6 },
};
function recompute(h) {
  const good = h.runs.find((r) => r.ok);
  h.lastGood = good ? good.hoursAgo : null;
  h.tooOld = h.lastGood === null || h.lastGood > D.MAX_AGE;
  h.lastRun = h.runs[0] || null;
  const busy = h.job && (h.job.state === 'pending' || h.job.state === 'running');
  h.status = h.agentSilent ? 'silent' : !h.check.ok ? 'damaged' : h.tooOld ? 'old'
    : h.lastRun && !h.lastRun.ok ? 'failed' : busy ? h.job.state : 'ok';
}
function why(h) {
  const j = h.job;
  switch (h.status) {
    case 'silent': case 'damaged': return h.failure.title;
    case 'old': return h.failure?.title || (h.lastGood == null ? 'No good backup yet' : `No good backup for ${dur(h.lastGood)}`);
    case 'failed': return h.lastRun.message || 'The last run failed';
    case 'running': return `Backing up now · started ${secs(j.secondsAgo)} ago`;
    case 'pending': return `Queued ${secs(j.secondsAgo)} ago · waiting for the agent to pick it up`;
    default: {
      const next = h.schedules.filter((s) => s.next != null).sort((a, b) => a.next - b.next)[0];
      return next ? `Next: ${next.name} in ${dur(next.next)}` : 'No schedule enabled';
    }
  }
}
const gapTone = (h) => h.lastGood == null || h.lastGood > D.MAX_AGE ? 'crit' : h.lastGood > D.MAX_AGE * 0.8 ? 'warn' : 'ok';

// ── State ──
// Nothing is selected until the visitor picks a host. The sidebar then gains
// a Detail tab; without a host, Runs, Restore and Schedules cover every host.
// A recovery point is remembered by its key, never its place in the list:
// new backups arrive while the screen is open, and must not move a selection
// onto another version.
const state = { sel: null, sched: null, open: null, anim: false, tab: 'runs', point: null, parts: new Set(), kind: 'all', swap: false };
const sorted = () => [...hosts].sort((a, b) => ST[a.status].rank - ST[b.status].rank || (b.lastGood ?? 1e9) - (a.lastGood ?? 1e9) || a.host.localeCompare(b.host));
const cur = () => hosts.find((h) => h.host === state.sel) || null;
const curSched = () => cur()?.schedules.find((x) => x.id === state.sched) || null;
const isProblem = (h) => ['crit', 'warn'].includes(ST[h.status].tone);
const busyJob = (h) => h.job && ['pending', 'running'].includes(h.job.state) ? h.job : null;
const fmtGB = (gb) => gb == null ? '' : gb >= 100 ? `${Math.round(gb)} GB` : gb >= 1 ? `${gb.toFixed(1)} GB` : gb >= 0.01 ? `${Math.round(gb * 1024)} MB` : '< 10 MB';
const envOf = (db) => 'DB_' + db.toUpperCase().replace(/\W/g, '_');

// ── Header ──
function renderTop() {
  $('scopeName').textContent = scopeClient ? D.clients[scopeClient] || scopeClient : 'All clients';
  const nClients = new Set(hosts.map((h) => h.client)).size;
  $('scopeSub').textContent = `${hosts.length} ${hosts.length === 1 ? 'host' : 'hosts'} with backups${scopeClient ? '' : ` · ${nClients} ${nClients === 1 ? 'client' : 'clients'}`}`;
  const risk = hosts.filter((h) => ST[h.status].tone === 'crit').length;
  const warn = hosts.filter((h) => ST[h.status].tone === 'warn').length;
  const busy = hosts.filter(busyJob).length;
  const v = $('verdict');
  const tone = risk ? 'crit' : warn ? 'warn' : 'ok';
  v.className = 'verdict ' + tone;
  const head = risk ? `${risk} ${risk === 1 ? 'host is' : 'hosts are'} at risk`
    : warn ? `${warn} ${warn === 1 ? 'host needs' : 'hosts need'} a look`
    : !hosts.length ? 'No hosts yet' : hosts.length === 1 ? 'The host is safely backed up' : hosts.length === 2 ? 'Both hosts are safely backed up' : `All ${hosts.length} hosts are safely backed up`;
  const rest = risk && warn ? `${warn} with a failed run` : '';
  v.innerHTML = `${icon(tone === 'ok' ? 'shield-ok' : tone === 'crit' ? 'octagon' : 'triangle')}<strong>${head}</strong>${rest ? `<span class="rest">${rest}</span>` : ''}`;
  renderFresh();
  $('actCount').textContent = busy;
  $('actCount').hidden = !busy;
}

// ── List ──
// A problem is listed where it lives. A silent agent or a damaged repository
// is the host's; a failing dump or a missed run belongs to one schedule and is
// listed as that schedule, with that schedule's own runs. Everything else is
// one quiet line per host.
const limitFor = (s) => Math.max(D.MAX_AGE, s.every * 1.1);
const toneOf = (lastGood, limit) => lastGood == null || lastGood > limit ? 'crit' : lastGood > limit * 0.8 ? 'warn' : 'ok';
function issues(h) {
  const hostLevel = () => [{ key: h.host, h, runs: h.runs, lastGood: h.lastGood, limit: D.MAX_AGE,
    tone: ST[h.status].tone, icon: ST[h.status].icon, label: ST[h.status].label, why: why(h) }];
  if (h.status === 'silent' || h.status === 'damaged') return hostLevel();
  const list = h.schedules.filter((s) => s.enabled).map((s) => {
    const runs = h.runs.filter((r) => r.schedule === s.name);
    const good = runs.find((r) => r.ok);
    const lastGood = good ? good.hoursAgo : null;
    const limit = limitFor(s);
    const tooOld = runs.length > 0 && (lastGood == null || lastGood > limit);
    const failed = !!runs[0] && !runs[0].ok;
    return (tooOld || failed) && { key: `${h.host}/${s.id}`, h, s, runs, lastGood, limit,
      tone: tooOld ? 'crit' : 'warn', icon: tooOld ? 'octagon' : 'triangle', label: tooOld ? 'Backup too old' : 'Last run failed',
      why: failed && runs[0].message ? runs[0].message : lastGood == null ? 'No good backup yet' : `No good backup for ${dur(lastGood)}` };
  }).filter(Boolean);
  return list.length ? list : isProblem(h) ? hostLevel() : [];
}
const keyFor = (host) => { const h = hosts.find((x) => x.host === host); return (h && issues(h)[0]?.key) || host; };
function timeline(all, lastGood, limit) {
  const runs = all.filter((r) => r.hoursAgo <= D.WINDOW); // the last seven days only
  const x = (t) => (1 - t / D.WINDOW) * 100;
  const good = runs.filter((r) => r.ok).map((r) => r.hoursAgo).sort((a, b) => a - b);
  const segs = [];
  for (const t of good) {
    const last = segs[segs.length - 1];
    if (last && t - last[1] < 2) last[1] = t; else segs.push([t, t]);
  }
  const pts = segs.map(([a, b]) => a === b
    ? `<i class="pt" style="left:${x(a).toFixed(2)}%"></i>`
    : `<i class="band" style="left:${x(b).toFixed(2)}%;width:${((b - a) / D.WINDOW * 100).toFixed(2)}%"></i>`).join('')
    + runs.filter((r) => !r.ok).map((r) => `<i class="pt fail" style="left:${x(r.hoursAgo).toFixed(2)}%"></i>`).join('');
  const g = lastGood == null ? 100 : Math.min(100, (lastGood / D.WINDOW) * 100);
  return `<span class="tl" aria-hidden="true"><span class="limit" style="left:${x(limit)}%"></span>${pts}<span class="gap ${toneOf(lastGood, limit)}" style="width:${g}%"></span></span>`;
}
const jobChip = (h) => { const j = busyJob(h); return j ? ` <span class="chip info">${icon(j.state === 'running' ? 'loader' : 'clock', j.state === 'running' ? 'spin' : '')}${j.state === 'running' ? 'Running' : 'Queued'}</span>` : ''; };
function attnRow(it) {
  const { h, s } = it; const open = state.open === it.key; const tone = toneOf(it.lastGood, it.limit);
  return `<li class="${open ? 'open' : ''}"><button class="row loud" data-key="${it.key}" data-host="${h.host}" aria-expanded="${open}" aria-pressed="${open && !state.sched}"
      aria-label="${h.host}${s ? ', schedule ' + s.name : ''}, ${it.label}">
    <span class="st ${it.tone}" title="${it.label}">${icon(it.icon)}</span>
    <span class="who"><span class="name"><b>${h.host}</b>${s ? `<span class="sep">›</span><b>${s.name}</b>` : ''}${scopeClient ? '' : `<span class="client">${esc(h.clientName)}</span>`}</span>
      <span class="why ${it.tone}">${esc(it.why)}</span></span>
    ${timeline(it.runs, it.lastGood, it.limit)}
    <span class="age ${tone !== 'ok' ? tone : ''}">${h.job?.state === 'running' ? `<span class="busy" title="Backing up now">${icon('loader', 'spin')}</span>` : ''}<b>${dur(it.lastGood)}</b>${it.lastGood == null ? '' : '<small>ago</small>'}${icon('chev', 'chev')}</span>
  </button>${open ? expandPanel(h, s?.id) : ''}</li>`;
}
const nextText = (h) => { const n = h.schedules.filter((x) => x.next != null).sort((a, b) => a.next - b.next)[0]; return n ? `Next: ${n.name} in ${dur(n.next)}` : 'No schedule active'; };
function row(h) {
  const st = ST[h.status]; const open = state.open === h.host;
  return `<li class="${open ? 'open' : ''}"><button class="row calm" data-key="${h.host}" data-host="${h.host}" aria-expanded="${open}" aria-pressed="${open && !state.sched}"
      aria-label="${h.host}, ${st.label}, last good backup ${dur(h.lastGood)} ago">
    <span class="who"><span class="name"><b>${h.host}</b>${scopeClient ? '' : `<span class="client">${esc(h.clientName)}</span>`}</span>
      <span class="why">${esc(nextText(h))}</span></span>
    <span class="age">${h.job?.state === 'running' ? `<span class="busy" title="Backing up now">${icon('loader', 'spin')}</span>` : ''}<b>${dur(h.lastGood)}</b>${h.lastGood == null ? '' : '<small>ago</small>'}${icon('chev', 'chev')}</span>
  </button>${open ? expandPanel(h) : ''}</li>`;
}
// The open row: every schedule of the host with what it backs up, how its
// last run went, and two ways back: the latest version in one click, or the
// clipboard to choose another.
const runningIn = (h, s) => h.job?.state === 'running' && (h.job.sched ? h.job.sched === s.id : s.enabled);
const busyIcon = `<span class="busy" title="Backing up now">${icon('loader', 'spin')}</span>`;
const schedPoints = (h, s) => h.runs.filter((r) => r.schedule === s.name && r.parts.length).slice(0, s.keep);
const when = (ha) => `${dayLabel(dayKey(ha))} ${clock(ha)}`;
function expandPanel(h) {
  const rows = h.schedules.map((s) => {
    const pts = schedPoints(h, s);
    const last = h.runs.find((r) => r.schedule === s.name);
    const good = h.runs.find((r) => r.schedule === s.name && r.ok);
    return `<tr class="${s.enabled ? '' : 'off'}" data-sched="${s.id}" data-on="${h.host}" tabindex="0" aria-selected="${state.sched === s.id}">
      <td><b>${s.name}</b>${s.enabled ? '' : ' <span class="chip">Paused</span>'}</td>
      <td>${s.human}</td>
      <td><div class="src">${s.sources.map(srcChip).join('')}</div></td>
      <td>${!last ? '<span class="dim">not yet</span>'
        : last.ok ? when(last.hoursAgo)
        : `<span class="res crit" title="${esc(last.message || 'Failed')}">${icon('triangle')}${when(last.hoursAgo)}</span>`}</td>
      <td class="num">${pts.length} / ${s.keep}</td>
      <td class="age ${good && toneOf(good.hoursAgo, limitFor(s)) === 'crit' ? 'crit' : ''}">${runningIn(h, s) ? busyIcon : ''}${good ? `<b>${dur(good.hoursAgo)}</b><small>ago</small>` : '<span class="dim">never</span>'}</td>
    </tr>`;
  }).join('');
  return `<div class="expand ${state.anim ? 'anim' : ''}">${rows ? `<table class="stable">
      <thead><tr><th>Schedule</th><th>When (UTC)</th><th>Backs up</th><th>Last run</th><th class="num">Kept</th><th class="num">Last good</th></tr></thead>
      <tbody>${rows}</tbody></table>` : '<p class="dim none">No schedules yet.</p>'}
    <div class="new"><button class="btn sm quiet" data-act="new-schedule">${icon('plus')}New schedule for ${h.host}</button></div></div>`;
}

function renderList() {
  const rank = { crit: 0, warn: 1 };
  const items = hosts.flatMap(issues).sort((a, b) => rank[a.tone] - rank[b.tone] || (b.lastGood ?? 1e9) - (a.lastGood ?? 1e9));
  const flagged = new Set(items.map((i) => i.h.host));
  const calm = sorted().filter((h) => !flagged.has(h.host));
  const axis = `<div class="cols"><span></span><span></span><span class="axis"><span>7 days ago</span><span class="lim" style="left:${(1 - Math.min(D.MAX_AGE, D.WINDOW) / D.WINDOW) * 100}%">${D.MAX_AGE} h limit</span><span>now</span></span><span class="r">Last good backup</span></div>`;
  if (!hosts.length) {
    $('list').innerHTML = `<div class="empty-state"><b>No agent has reported yet${scopeClient ? ' for this client' : ''}.</b>
      <p>A host appears here once its backup container polls this server: install the agent with the backup profile, and give it INGEST_URL and its credentials.</p></div>`;
    return;
  }
  $('list').innerHTML = (items.length ? `
    <section class="group"><h2>Needs attention</h2>${axis}
      <ul class="rows">${items.map(attnRow).join('')}</ul>
      <p class="legend"><span><i class="k pt"></i>Recovery point</span><span><i class="k fail"></i>Failed run</span><span><i class="k gap crit"></i>No good backup, past the limit</span></p>
    </section>` : '')
    + (calm.length ? `<section class="group">${items.length ? '<h2>Backed up</h2>' : ''}
      <ul class="rows calm-list">${calm.map(row).join('')}</ul></section>` : '');
  state.anim = false;
}

// ── Sidebar ──
const srcChip = (x) => x.kind === 'paths' ? x.items.map((p) => `<span class="chip">${icon('folder')}<span class="mono">${esc(p)}</span></span>`).join('')
  : x.kind === 'volumes' ? `<span class="chip">${icon('box')}${x.items ? x.items.length + ' Docker volumes' : 'All Docker volumes'}</span>`
  : x.kind === 'whole' ? `<span class="chip">${icon('drive')}Whole machine</span>`
  : x.items.map((d) => `<span class="chip">${icon('db')}${esc(d)}</span>`).join('');
const partChip = (p) => p.kind === 'db' ? `<span class="chip">${icon('db')}${esc(p.label)}</span>` : `<span class="chip">${icon(p.label === 'Whole machine' ? 'drive' : 'folder')}${p.label}</span>`;

function renderSide() {
  const h = cur(); const sc = curSched();
  // Nothing in focus: runs. A host: its detail and runs. A schedule: its
  // detail, runs and versions to restore.
  const tabs = !h ? [['runs', 'Runs']] : sc ? [['detail', 'Detail'], ['runs', 'Runs'], ['restore', 'Restore']] : [['detail', 'Detail'], ['runs', 'Runs']];
  if (!tabs.some(([id]) => id === state.tab)) state.tab = tabs[0][0];
  const st = h && ST[h.status];
  $('side').innerHTML = `
    <header class="side-head">
      ${h ? `<span class="st ${st.tone}">${icon(st.icon, h.status === 'running' ? 'spin' : '')}</span>
        <div class="grow"><b>${sc ? `<button class="link crumb" data-act="host-focus" title="Back to ${h.host}">${h.host}</button><span class="sep">›</span>${sc.name}` : h.host}</b><span>${esc(h.clientName)}</span></div>
        <button class="btn icon" data-act="deselect" aria-label="Close ${h.host}" title="Show all hosts (Esc)">${icon('x')}</button>`
      : `<div class="grow"><b>${scopeClient ? esc(D.clients[scopeClient]) : 'All hosts'}</b><span>Pick a host or schedule on the left</span></div>`}
    </header>
    <nav class="tabs" role="tablist">${tabs.map(([id, label]) =>
      `<button class="tab" role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}</button>`).join('')}</nav>
    <div class="pane" role="tabpanel">${({ detail: paneDetail, runs: paneRuns, restore: paneRestore })[state.tab](h)}</div>`;
}

const jobText = (h) => { const j = h.job; return j.state === 'running' ? `running for ${secs(j.secondsAgo)}`
  : h.agentSilent ? 'waits until the agent reports again' : `queued ${secs(j.secondsAgo)} ago · the agent checks every ${D.POLL} s`; };
const jobBar = (h) => { const j = busyJob(h); return j ? `<div class="jobbar">${icon(j.state === 'running' ? 'loader' : 'clock', j.state === 'running' ? 'spin' : '')}
      <span><b>${esc(j.what)}</b> <span class="s" data-jobtext="${h.host}">${jobText(h)}</span></span>
      <span class="steps" aria-label="${j.state}"><i class="on"></i><i class="${j.state === 'running' ? 'on' : ''}"></i><i></i></span></div>` : ''; };

// A schedule in focus: what it does, how it is doing, and its own controls.
function paneSchedDetail(h, sc) {
  const it = issues(h).find((i) => i.s?.id === sc.id);
  const runs = h.runs.filter((r) => r.schedule === sc.name);
  const good = runs.find((r) => r.ok);
  const pts = schedPoints(h, sc);
  const logs = `<a class="btn sm" href="${esc(logsUrl(h))}" target="_top">${icon('ext')}Backup logs</a>`;
  const f = sc.failure;
  const problem = it ? `<section class="problem ${it.tone}"><h3>${icon(it.icon)}${esc(it.why)}</h3>
      ${f ? `<p>${esc(f.hint)}</p>${f.log ? `<pre>${esc(f.log)}</pre>` : ''}` : ''}
      <div class="acts"><button class="btn sm primary" data-act="backup" ${busyJob(h) ? 'disabled' : ''}>${icon('play')}Retry ${esc(sc.name)}</button>${logs}</div></section>` : '';
  const calm = !it ? `<div class="ok-line">${icon('shield-ok')}<span><b>${good ? `Last good version ${dur(good.hoursAgo)} ago.` : 'No versions yet.'}</b> ${sc.next != null ? `Next run in ${dur(sc.next)}.` : sc.enabled ? '' : 'Paused.'}</span></div>` : '';
  return `${jobBar(h)}${problem}${calm}
    <dl class="facts">
      <div><dt>When</dt><dd>${sc.human} UTC <span class="mono dim">${sc.cron}</span></dd></div>
      <div><dt>Next run</dt><dd>${!sc.enabled ? 'paused' : sc.next == null ? 'waits for the agent' : `in ${dur(sc.next)}`}</dd></div>
      <div><dt>Last run</dt><dd class="${runs[0] && !runs[0].ok ? 'bad' : ''}">${runs[0] ? `${when(runs[0].hoursAgo)}${runs[0].ok ? '' : ' · failed'}` : 'not yet'}</dd></div>
      <div><dt>Versions kept</dt><dd>${pts.length} of ${sc.keep}</dd></div>
      <div class="wide"><dt>Backs up</dt><dd class="src">${sc.sources.map(srcChip).join('')}</dd></div>
    </dl>
    <div class="sched-acts">
      ${it || h.agentSilent ? '' : `<button class="btn" data-act="backup" ${busyJob(h) ? 'disabled' : ''}>${icon('play')}Back up now</button>`}
      <button class="btn" data-edit="${sc.id}" data-on="${h.host}">${icon('pencil')}Edit</button>
      <span class="grow"></span>
      <label class="switch-l">${sc.enabled ? 'Active' : 'Paused'}<button class="switch" role="switch" aria-checked="${sc.enabled}" aria-label="${sc.enabled ? 'Pause' : 'Resume'} ${sc.name}" data-toggle="${sc.id}" data-on="${h.host}"></button></label>
    </div>`;
}

function paneDetail(h) {
  if (curSched()) return paneSchedDetail(h, curSched());
  const s = ST[h.status];
  // Each problem offers the action that actually fixes it.
  const logs = `<a class="btn sm" href="${esc(logsUrl(h, h.status === 'silent'))}" target="_top">${icon('ext')}${h.status === 'silent' ? 'Agent logs' : 'Backup logs'}</a>`;
  const fix = {
    silent: logs,
    damaged: `<button class="btn sm primary" data-act="check" ${busyJob(h) ? 'disabled' : ''}>${icon('shield-ok')}Run integrity check</button>${logs}`,
    old: h.schedules.length ? `<button class="btn sm primary" data-act="backup" ${busyJob(h) ? 'disabled' : ''}>${icon('play')}Retry backup</button>${logs}`
      : `<button class="btn sm primary" data-act="new-schedule">${icon('plus')}New schedule</button>`,
    failed: `<button class="btn sm primary" data-act="backup" ${busyJob(h) ? 'disabled' : ''}>${icon('play')}Retry backup</button>${logs}`,
  };
  const problem = fix[h.status] && (h.failure || h.lastRun) ? `
    <section class="problem ${s.tone}">
      <h3>${icon(s.icon)}${esc(h.failure?.title || h.lastRun.message)}</h3>
      ${h.failure ? `<p>${esc(h.failure.hint)}</p>${h.failure.log ? `<pre>${esc(h.failure.log)}</pre>` : ''}` : ''}
      <div class="acts">${fix[h.status]}</div>
    </section>` : '';
  const j = busyJob(h);
  const jobbar = jobBar(h);
  const next = h.schedules.filter((x) => x.next != null).sort((a, b) => a.next - b.next)[0];
  const calm = !problem ? `<div class="ok-line">${icon('shield-ok')}<span><b>${h.lastGood == null ? 'No backup yet.' : `Backed up ${dur(h.lastGood)} ago.`}</b> ${next ? `Next: ${next.name} in ${dur(next.next)}.` : ''}</span></div>` : '';
  return `${jobbar}${problem}${calm}
    <dl class="facts">
      <div><dt>Agent</dt><dd class="${h.agentSilent ? 'bad' : ''}">${h.agentSilent ? `silent for ${secs(h.agentSeen)}` : `seen ${secs(h.agentSeen)} ago`}</dd></div>
      <div><dt>Last good backup</dt><dd class="${h.tooOld ? 'bad' : ''}">${h.lastGood == null ? 'never' : `${dur(h.lastGood)} ago`}</dd></div>
      <div><dt>Integrity check</dt><dd class="${h.check.ok ? '' : 'bad'}">${h.check.hoursAgo == null ? 'not run yet' : `${h.check.ok ? 'passed' : 'failed'} ${dur(h.check.hoursAgo)} ago`}</dd></div>
      <div><dt>Stored</dt><dd>${h.sizeGB == null ? '<span class="dim">not reported yet</span>' : fmtGB(h.sizeGB)}</dd></div>
      <div class="wide"><dt>Repository</dt><dd class="mono" title="${esc(h.repo || '')}">${h.repo ? esc(h.repo) : '<span class="dim">not reported yet</span>'}</dd></div>
    </dl>
    <div class="sched-acts">${problem || h.agentSilent || !h.schedules.some((x) => x.enabled) ? '' : `<button class="btn" data-act="backup" ${j ? 'disabled' : ''}>${icon('play')}Back up now</button>`}
      ${h.status === 'damaged' || h.agentSilent ? '' : `<button class="btn" data-act="check" ${j ? 'disabled' : ''}>${icon('shield-ok')}Check integrity</button>`}</div>`;
}

// Runs. For one host: its history. For all hosts: the last 24 hours, with a
// frequent schedule's successful runs folded into one line.
function paneRuns(h) {
  const took = (d) => d == null ? '<span class="dim">—</span>' : d < 120 ? d + ' s' : Math.round(d / 60) + ' min';
  const res = (r) => r.ok ? `<span class="res ok">${icon('check')}OK</span>` : `<span class="res crit">${icon('triangle')}Failed</span>`;
  if (h && curSched()) {
    return `<table class="runs"><thead><tr><th>When</th><th>Took</th><th>Result</th></tr></thead><tbody>
      ${h.runs.filter((r) => r.schedule === curSched().name && !r.synthetic).slice(0, 40).map((r) => `<tr><td>${when(r.hoursAgo)}</td><td>${took(r.duration)}</td>
        <td>${res(r)}${r.ok ? '' : `<div class="msg">${esc(r.message)}</div>`}</td></tr>`).join('')}
    </tbody></table>`;
  }
  if (h) {
    return `<table class="runs"><thead><tr><th>When</th><th>Schedule</th><th>Took</th><th>Result</th></tr></thead><tbody>
      ${h.runs.filter((r) => !r.synthetic).slice(0, 40).map((r) => `<tr><td>${dayLabel(dayKey(r.hoursAgo))} ${clock(r.hoursAgo)}</td><td>${r.schedule}</td><td>${took(r.duration)}</td>
        <td>${res(r)}${r.ok ? '' : `<div class="msg">${esc(r.message)}</div>`}</td></tr>`).join('')}
    </tbody></table>`;
  }
  const items = [];
  for (const x of hosts) {
    const recent = x.runs.filter((r) => r.hoursAgo <= 24 && !r.synthetic);
    const groups = new Map();
    for (const r of recent) {
      const k = r.schedule + (r.ok ? ':ok' : ':' + r.hoursAgo);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    for (const list of groups.values()) items.push({ h: x, runs: list, latest: list[0].hoursAgo });
  }
  items.sort((a, b) => a.latest - b.latest);
  if (!items.length) return '<p class="lead">No runs in the last 24 hours.</p>';
  return `<p class="lead">Every run in the last 24 hours, newest first.</p>
    <table class="runs"><thead><tr><th>When</th><th>Host</th><th>Result</th></tr></thead><tbody>
    ${items.map(({ h: x, runs }) => {
      const r = runs[0];
      const many = runs.length > 1;
      return `<tr><td>${clock(r.hoursAgo)}</td>
        <td><button class="link" data-host="${x.host}">${x.host}</button> <span class="dim">${r.schedule}${many ? ` · ${runs.length} runs since ${dayLabel(dayKey(runs[runs.length - 1].hoursAgo)).toLowerCase()} ${clock(runs[runs.length - 1].hoursAgo)}` : ''}</span></td>
        <td>${res(r)}${r.ok ? '' : `<div class="msg">${esc(r.message)}</div>`}</td></tr>`;
    }).join('')}</tbody></table>`;
}

const kindOf = (p) => p.kind === 'db' ? 'db:' + p.label : 'files';
const points = (h) => curSched() ? schedPoints(h, curSched()) : h.runs.filter((r) => r.parts.length);
function paneRestore(h) {
  if (!h) {
    return `<p class="lead">Choose the host to restore from.</p>
      <ul class="pick-host">${[...hosts].sort((a, b) => a.host.localeCompare(b.host)).map((x) => {
        const p = points(x);
        return `<li><button data-host="${x.host}" data-keep-tab>
          <span><b>${x.host}</b>${scopeClient ? '' : ` <span class="dim">${esc(x.clientName)}</span>`}</span>
          <span class="dim">${p.length ? `latest ${dayLabel(dayKey(p[0].hoursAgo)).toLowerCase()} ${clock(p[0].hoursAgo)} · ${p.length} points` : 'nothing to restore yet'}</span>
          ${icon('chev', 'go')}</button></li>`;
      }).join('')}</ul>`;
  }
  const pts = points(h);
  if (!pts.length) return `<p class="lead">No recovery points yet. The first backup creates one.</p>`;
  const kinds = [...new Set(pts.flatMap((r) => r.parts.map(kindOf)))];
  if (!kinds.includes(state.kind)) state.kind = 'all';
  const filter = kinds.length > 1 ? `<div class="filter" role="group" aria-label="Show recovery points for">
      ${[['all', 'Everything']].concat(kinds.map((k) => [k, k === 'files' ? 'Files' : k.slice(3)])).map(([k, label]) =>
        `<button class="btn sm" data-kind="${k}" aria-pressed="${state.kind === k}">${k.startsWith('db:') ? icon('db') : k === 'files' ? icon('folder') : ''}${esc(label)}</button>`).join('')}
    </div>` : '';
  const byDay = new Map();
  pts.forEach((r, i) => {
    if (state.kind !== 'all' && !r.parts.some((p) => kindOf(p) === state.kind)) return;
    const k = dayKey(r.hoursAgo); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push([r, i]);
  });
  const lead = `<p class="lead">Pick a moment to go back to. Unless you choose to swap it in, a restore is written beside the live data, so nothing on ${esc(h.host)} is overwritten.</p>`;
  const flat = [...byDay.values()].every((l) => l.length <= 2);
  if (flat) return `${lead}${filter}<ul class="points">${[...byDay].flatMap(([k, l]) => l.map(([r, i]) => pointRow(h, r, i, dayLabel(k)))).join('')}</ul>`;
  const selPt = pts.find((r) => r.key === state.point);
  const selDay = selPt ? dayKey(selPt.hoursAgo) : null;
  let first = true;
  const days = [...byDay].map(([k, list]) => {
    const open = first || k === selDay; first = false;
    const n = `<span class="n">${list.length} ${list.length === 1 ? 'point' : 'points'}</span>`;
    if (list.length > 6) {
      const sel = list.find(([r]) => r.key === state.point);
      const what = [...new Set(list.flatMap(([r]) => r.parts.map((p) => p.label)))].join(', ');
      return `<details class="day" ${open ? 'open' : ''}><summary>${icon('chev')}${dayLabel(k)} ${n}<span class="what-in">· ${esc(what)}</span></summary>
        <div class="times">${list.map(([r]) => `<button data-point="${r.key}" aria-pressed="${r.key === state.point}">${clock(r.hoursAgo)}</button>`).join('')}</div>
        ${sel ? `<div class="restore solo">${restoreForm(h, sel[0])}</div>` : ''}</details>`;
    }
    return `<details class="day" ${open ? 'open' : ''}><summary>${icon('chev')}${dayLabel(k)} ${n}</summary>
      <ul class="points">${list.map(([r, i]) => pointRow(h, r, i)).join('')}</ul></details>`;
  }).join('');
  return `${lead}${filter}${days}`;
}
function pointRow(h, r, i, day) {
  const open = state.point === r.key;
  const missing = h.failingDump && !r.ok ? `<span class="chip crit">${icon('db')}${h.failingDump} missing</span>` : '';
  const size = r.parts.reduce((a, p) => a + (p.sizeMB || 0), 0);
  return `<li><button class="point" data-point="${r.key}" aria-expanded="${open}">
      <time>${day ? `<span class="d">${day}</span>` : ''}${clock(r.hoursAgo)}</time><span class="parts">${r.parts.map(partChip).join('')}${missing}</span>
      <span class="size">${!size ? '' : size >= 1024 ? (size / 1024).toFixed(1) + ' GB' : size + ' MB'}</span></button>
    ${open ? `<div class="restore">${restoreForm(h, r)}</div>` : ''}</li>`;
}
// What a restore does, honestly: by default it is written beside the live
// data and changes nothing; "swap it in" puts it in place and keeps what was
// there as _old. MongoDB always restores into the live database, so it is
// always swapped, the live one copied aside first. Redis is left as a file.
const mustSwap = (p) => p.kind === 'db' && p.engine === 'MongoDB';
function restoreForm(h, r) {
  const at = `${dayLabel(dayKey(r.hoursAgo)).toLowerCase()} ${clock(r.hoursAgo)}`;
  const where = (p) => {
    if (p.kind === 'db' && p.engine === 'Redis') return 'as a file in <code>/var/tmp</code>, to load by hand';
    if (p.kind === 'db') return state.swap || mustSwap(p)
      ? `into the live database; the current one is kept as <code>${esc(p.label)}_old_…</code>`
      : `as a new database <code>…_restored_…</code> beside the live one`;
    return state.swap ? `in place; what is there now is kept as <code>…_old_…</code>` : 'beside the live copy, in a <code>.em-restore-…</code> folder';
  };
  const n = state.parts.size;
  return `<h4>What to restore from ${at}</h4>
      <div class="pick">${r.parts.map((p) => `<label><input type="checkbox" data-part="${p.id}" ${state.parts.has(p.id) ? 'checked' : ''}>
        <span><span class="what">${p.kind === 'db' ? `Database ${esc(p.label)}` : p.label}${p.kind === 'db' ? ` <span class="dim">${esc(p.engine)}</span>` : ''}</span>
        <span class="where">${p.kind === 'files' ? esc(p.paths.join(', ')) + ' — ' : ''}restored ${where(p)}</span></span></label>`).join('')}</div>
      <div class="seg swap" role="radiogroup" aria-label="Where to restore">
        <button type="button" role="radio" aria-checked="${!state.swap}" data-swap="0">Beside the live data</button>
        <button type="button" role="radio" aria-checked="${state.swap}" data-swap="1">Swap it in</button></div>
      <p class="safe-note">${icon('shield-ok')}<span>${state.swap
        ? 'Restored beside the live data first, then swapped in. If anything fails, the live data stays as it was.'
        : `The live data on ${esc(h.host)} stays as it is. Compare, then swap it in yourself.`}</span></p>
      <button class="btn primary" data-act="restore" ${n ? '' : 'disabled'}>${icon('restore')}Queue restore${n ? ` of ${n} ${n === 1 ? 'item' : 'items'}` : ''}</button>`;
}

// ── Schedule editor ──
// A dialog, because it is a form that needs the visitor's whole attention and
// must not be lost by clicking elsewhere. Everything it offers comes from what
// the host's agent reported: its folders, its Docker volumes, its databases.
const DAYS = [['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['0', 'Sun']];
let m = null; // the schedule being edited
// What to back up is a list of cards, one per folder, volume or database.
let uid = 0;
function addItem(kind, value = '') { const it = { id: 'c' + (++uid), kind, value }; m.items.push(it); return it; }
const itemsOf = (k) => m.items.filter((i) => i.kind === k);
const allVolumes = () => itemsOf('volume').some((i) => i.value === '*');

function openEditor(host, sched) {
  const h = host ? hosts.find((x) => x.host === host) : null;
  if (h) loadDirs(h);
  m = { mode: sched ? 'edit' : 'new', host: h?.host || '', id: sched?.id, name: sched?.name || '', keep: sched?.keep || 7,
    freq: 'day', minute: 15, time: '03:00', dom: 1, days: new Set(['0']), cron: sched?.cron || '0 3 * * *',
    what: 'pick', items: [], query: '', sug: 0, confirmDelete: false, tried: false };
  if (sched) {
    const [mi, hr, dm, , dw] = sched.cron.split(' ');
    if (hr === '*' && /^\d+$/.test(mi)) { m.freq = 'hour'; m.minute = +mi; }
    else if (/^\d+$/.test(mi) && /^\d+$/.test(hr)) {
      m.time = `${hr.padStart(2, '0')}:${mi.padStart(2, '0')}`;
      if (/^\d+$/.test(dm) && +dm <= 28 && dw === '*') { m.freq = 'month'; m.dom = +dm; }
      else if (dm !== '*') m.freq = 'custom';
      else if (dw === '*') m.freq = 'day'; else { m.freq = 'week'; m.days = new Set(dw.split(',')); }
    } else m.freq = 'custom';
    for (const x of sched.sources) {
      if (x.kind === 'whole') m.what = 'whole';
      if (x.kind === 'paths') x.items.forEach((p) => addItem('folder', p));
      if (x.kind === 'volumes') (x.items || ['*']).forEach((v) => addItem('volume', v));
      if (x.kind === 'db') x.items.forEach((d) => addItem('db', d));
    }
  } else if (h) {
    h.dumps.forEach((d) => addItem('db', d.name)); // a new schedule dumps every database unless told otherwise
    m.name = h.schedules.some((s) => s.name === 'nightly') ? '' : 'nightly';
  }
  renderEditor();
  $('dlg').showModal();
  setTimeout(() => (m.host ? $('f-name') : $('f-host'))?.focus(), 0);
}
const edHost = () => hosts.find((x) => x.host === m.host) || null;
function cronOf() {
  const [hh, mm] = m.time.split(':').map(Number);
  if (m.freq === 'hour') return `${m.minute} * * * *`;
  if (m.freq === 'day') return `${mm} ${hh} * * *`;
  if (m.freq === 'week') return `${mm} ${hh} * * ${[...m.days].sort().join(',') || '0'}`;
  if (m.freq === 'month') return `${mm} ${hh} ${m.dom} * *`;
  return m.cron.trim();
}
function humanOf() {
  if (m.freq === 'hour') return `Every hour at :${String(m.minute).padStart(2, '0')}`;
  if (m.freq === 'day') return `Every day at ${m.time}`;
  if (m.freq === 'week') {
    const ds = DAYS.filter(([v]) => m.days.has(v)).map(([, l]) => l);
    return ds.length === 7 ? `Every day at ${m.time}` : `${ds.length ? ds.join(', ') : 'Sundays'} at ${m.time}`;
  }
  if (m.freq === 'month') return `Monthly on the ${ordinal(m.dom)} at ${m.time}`;
  return 'Custom';
}
const ordinal = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
const cronValid = (c) => /^(\S+\s+){4}\S+$/.test(c) && c.split(/\s+/).every((p) => /^[\d*,\/-]+$/.test(p));
function nextRuns(n = 3) {
  if (m.freq === 'custom') return [];
  const out = []; const [hh, mm] = m.time.split(':').map(Number);
  for (let t = Math.ceil(D.NOW / 60000) * 60000; out.length < n && t < D.NOW + (m.freq === 'month' ? 100 : 15) * 864e5; t += 60000) {
    const d = new Date(t);
    if (m.freq === 'hour' ? d.getUTCMinutes() === m.minute
      : d.getUTCHours() === hh && d.getUTCMinutes() === mm && (m.freq === 'day' || (m.freq === 'month' ? d.getUTCDate() === m.dom : m.days.has(String(d.getUTCDay()))))) out.push(t);
  }
  return out.map((t) => { const ha = (D.NOW - t) / 3600e3; return `${dayLabel(dayKey(ha)).replace(/^(Today|Tomorrow)/, (w) => w.toLowerCase())} ${clock(ha)}`; });
}
function everyHours() { return m.freq === 'hour' ? 1 : m.freq === 'day' ? 24 : m.freq === 'week' ? 168 / Math.max(1, m.days.size) : m.freq === 'month' ? 730 : 24; }
function coverage() {
  const hrs = m.keep * everyHours();
  return hrs < 48 ? `${Math.round(hrs)} hours` : hrs < 24 * 60 ? `${Math.round(hrs / 24)} days` : hrs < 24 * 120 ? `${Math.round(hrs / 24 / 7)} weeks` : hrs < 24 * 730 ? `${Math.round(hrs / 730)} months` : `${+(hrs / 8760).toFixed(1)} years`;
}
function sizeEstimate(h) {
  if (!h) return 0;
  // Only what the agent measured: folders and volumes. Unknown is not zero.
  if (m.what === 'whole') return null;
  const paths = itemsOf('folder').reduce((a, i) => a + (h.dirs.find((d) => d.path === i.value)?.sizeGB || 0), 0);
  const vols = h.volumes.filter((v) => allVolumes() || itemsOf('volume').some((i) => i.value === v.name)).reduce((a, v) => a + (v.sizeGB || 0), 0);
  return paths + vols || null;
}
function problems() {
  const h = edHost(); const p = {};
  if (!h) p.host = 'Choose the host this schedule backs up.';
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(m.name)) p.name = 'Use lowercase letters, digits and dashes, like nightly or shop-db.';
  else if (h && h.schedules.some((s) => s.name === m.name && s.id !== m.id)) p.name = `${h.host} already has a schedule called ${m.name}.`;
  if (m.freq === 'week' && !m.days.size) p.when = 'Pick at least one day.';
  if (m.freq === 'custom' && !cronValid(m.cron)) p.when = 'A cron line has five fields: minute, hour, day of month, month and day of week.';
  if (h && m.what === 'pick' && !m.items.some((i) => i.value)) p.what = 'Add at least one folder, volume or database.';
  else if (h && m.what === 'pick' && m.items.some((i) => !i.value)) p.what = 'Finish the empty card, or remove it.';
  return p;
}
function suggestions(h) {
  if (!h) return [];
  const q = m.query.trim();
  if (!q) return [];
  const pool = h.dirs.filter((d) => !itemsOf('folder').some((i) => i.value === d.path));
  const starts = pool.filter((d) => d.path.startsWith(q.startsWith('/') ? q : '/' + q));
  const has = pool.filter((d) => !starts.includes(d) && d.path.includes(q));
  return starts.concat(has).slice(0, 7);
}
function renderSuggest() {
  const h = edHost(); const list = suggestions(h); const box = $('f-sug');
  if (!box) return;
  const q = m.query.trim();
  const custom = q.startsWith('/') && !list.some((d) => d.path === q) && !itemsOf('folder').some((i) => i.value === q);
  m.sug = Math.min(m.sug, Math.max(0, list.length - 1 + (custom ? 1 : 0)));
  box.hidden = !list.length && !custom;
  box.innerHTML = list.map((d, i) => `<li role="option" id="sug-${i}" data-sug="${esc(d.path)}" aria-selected="${i === m.sug}">
      ${icon('folder')}<span class="mono">${hilite(d.path, q)}</span><span class="dim">${fmtGB(d.sizeGB)}</span></li>`).join('')
    + (custom ? `<li role="option" id="sug-${list.length}" data-sug="${esc(q)}" aria-selected="${m.sug === list.length}">
      ${icon('plus')}<span>Add <span class="mono">${esc(q)}</span></span><span class="dim">not in the last scan</span></li>` : '');
  $('f-path').setAttribute('aria-activedescendant', box.hidden ? '' : `sug-${m.sug}`);
}
function hilite(path, q) {
  const i = path.indexOf(q);
  return i < 0 ? esc(path) : esc(path.slice(0, i)) + `<mark>${esc(q)}</mark>` + esc(path.slice(i + q.length));
}
function renderPreview() {
  const el = $('f-preview'); if (!el) return;
  const c = cronOf(); const nx = nextRuns();
  el.innerHTML = m.freq === 'custom'
    ? (cronValid(c) ? `<span class="mono">${esc(c)}</span> · times are UTC` : '<span class="bad">Not a valid cron line yet</span>')
    : `<b>${humanOf()} UTC</b> <span class="mono dim">${esc(c)}</span><br><span class="dim">Next: ${nx.join(', ')}</span>`;
}
function renderEditorFoot() {
  const h = edHost(); const p = problems(); const n = Object.keys(p).length;
  const size = h && sizeEstimate(h);
  if ($('f-foot-info')) $('f-foot-info').innerHTML = size ? `${icon('drive')}At least ${fmtGB(size)} of folders and volumes, before deduplication` : '';
  $('f-save').toggleAttribute('aria-disabled', !!n);
}
function sourceCards(h) {
  const rm = (it, label) => `<button type="button" class="btn icon sm" data-rm="${it.id}" aria-label="Remove ${esc(label)}">${icon('x')}</button>`;
  const card = (it, ic, label, body) => `<div class="card ${it.value ? '' : 'empty'}"><div class="card-h">${icon(ic)}<span>${label}</span>${rm(it, label)}</div>${body}</div>`;
  const cards = m.items.map((it) => {
    if (it.kind === 'folder') {
      if (it.value) {
        const d = h.dirs.find((x) => x.path === it.value);
        return card(it, 'folder', 'Folder', `<div class="card-v mono">${esc(it.value)}</div>
          <div class="card-m">${d ? fmtGB(d.sizeGB) : 'not in the last scan; checked when the backup runs'}</div>`);
      }
      return card(it, 'folder', 'Folder', `<div class="combo">
          <input id="f-path" class="mono" role="combobox" aria-expanded="false" aria-controls="f-sug" aria-autocomplete="list"
            placeholder="Type a folder, like /etc or srv" autocomplete="off" spellcheck="false" value="${esc(m.query)}">
          <ul class="sug" id="f-sug" role="listbox" hidden></ul></div>
        <div class="card-m">${h.dirs.length ? `From ${esc(h.host)}’s last scan${h.inventoryAt ? `, ${dur((Date.now() - Date.parse(h.inventoryAt)) / 3600e3)} ago` : ''}` : 'No folder scan from this host yet; type a full path'}</div>`);
    }
    if (it.kind === 'volume') {
      const taken = itemsOf('volume').filter((x) => x !== it).map((x) => x.value);
      const opts = (taken.some(Boolean) ? [] : [['*', 'All volumes, also new ones']])
        .concat(h.volumes.filter((v) => !taken.includes(v.name)).map((v) => [v.name, v.name]));
      const v = h.volumes.find((x) => x.name === it.value);
      const total = h.volumes.reduce((a, x) => a + (x.sizeGB || 0), 0);
      const meta = it.value === '*' ? `${h.volumes.length} now${total ? ` · ${fmtGB(total)}` : ''} · volumes created later are included`
        : v ? `used by ${esc(v.container)}${v.sizeGB != null ? ` · ${fmtGB(v.sizeGB)}` : ''}` : `${h.volumes.length} found on ${esc(h.host)}`;
      return card(it, 'box', 'Docker volume', `<select id="sel-${it.id}" data-item="${it.id}" class="${it.value && it.value !== '*' ? 'mono' : ''}">
          ${it.value ? '' : '<option value="">Choose a volume…</option>'}
          ${opts.map(([val, label]) => `<option value="${val}" ${val === it.value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
        <div class="card-m">${meta}</div>`);
    }
    const taken = itemsOf('db').filter((x) => x !== it).map((x) => x.value);
    const d = h.dumps.find((x) => x.name === it.value);
    return card(it, 'db', 'Database', `<select id="sel-${it.id}" data-item="${it.id}">
        ${it.value ? '' : '<option value="">Choose a database…</option>'}
        ${h.dumps.filter((x) => !taken.includes(x.name)).map((x) => `<option value="${x.name}" ${x.name === it.value ? 'selected' : ''}>${x.name}</option>`).join('')}</select>
      <div class="card-m">${d ? `${esc(d.engine)} · <span class="mono">${esc(d.var || envOf(d.name))}</span>${d.problem ? ` · <span class="bad">${esc(d.problem)}</span>` : d.ok ? '' : ' · <span class="bad">last dump failed</span>'}` : 'a consistent dump, streamed to the repository'}</div>`);
  }).join('');
  // The add card offers only what this host has: no volumes, no "+ Volume";
  // no databases configured, no "+ Database".
  const volFull = allVolumes() || itemsOf('volume').length >= h.volumes.length;
  const dbFull = itemsOf('db').length >= h.dumps.length;
  const add = `<div class="card add"><span class="card-m">Add to this schedule</span><div class="add-btns">
      <button type="button" class="btn sm" data-add="folder" id="add-folder">${icon('plus')}Folder</button>
      ${h.volumes.length ? `<button type="button" class="btn sm" data-add="volume" id="add-volume" ${volFull ? 'disabled title="Every volume is already in this schedule"' : ''}>${icon('plus')}Volume</button>` : ''}
      ${h.dumps.length ? `<button type="button" class="btn sm" data-add="db" id="add-db" ${dbFull ? 'disabled title="Every database is already in this schedule"' : ''}>${icon('plus')}Database</button>` : ''}
    </div></div>`;
  return `<div class="cards">${cards}${add}</div>`;
}
function renderEditor() {
  const h = edHost(); const p = m.tried ? problems() : {};
  const err = (k) => p[k] ? `<p class="err" id="err-${k}">${icon('triangle')}${p[k]}</p>` : '';
  const seg = (name, val, opts) => `<div class="seg" role="radiogroup">${opts.map(([v, label]) =>
    `<button type="button" role="radio" aria-checked="${val === v}" data-set="${name}" data-val="${v}" id="seg-${name}-${v}">${label}</button>`).join('')}</div>`;
  const totalVol = h ? h.volumes.reduce((a, v) => a + v.sizeGB, 0) : 0;
  $('dlg').innerHTML = `<form method="dialog" class="ed" novalidate>
    <header class="ed-head">
      <div><h2>${m.mode === 'edit' ? `Edit ${esc(m.name || 'schedule')}` : 'New schedule'}</h2>
        <p>${h ? `On <b>${h.host}</b> · ${esc(h.clientName)}. The agent applies changes within ${D.POLL} s.` : 'A schedule tells one host’s agent what to back up, and when.'}</p></div>
      <button type="button" class="btn icon" data-ed="close" aria-label="Close">${icon('x')}</button>
    </header>
    <div class="ed-body">
      ${m.mode === 'new' && !state.sel ? `<div class="field"><label for="f-host">Host</label>
        <select id="f-host" data-field="host"><option value="">Choose a host…</option>${[...hosts].sort((a, b) => a.host.localeCompare(b.host)).map((x) =>
          `<option value="${x.host}" ${x.host === m.host ? 'selected' : ''}>${x.host}${scopeClient ? '' : ` — ${esc(x.clientName)}`}</option>`).join('')}</select>${err('host')}</div>` : ''}
      <div class="field"><label for="f-name">Name</label>
        <input id="f-name" data-field="name" value="${esc(m.name)}" placeholder="nightly" autocomplete="off" spellcheck="false" ${m.mode === 'edit' ? 'readonly' : ''} ${p.name ? 'aria-invalid="true" aria-describedby="err-name"' : ''}>
        ${err('name') || (m.mode === 'edit' ? '<p class="hint">On every snapshot it made, so it stays: the name ties those snapshots to this schedule.</p>' : '<p class="hint">Shown in runs and on the snapshots it makes. It cannot change later.</p>')}</div>

      <fieldset class="field"><legend>When</legend>
        ${seg('freq', m.freq, [['hour', 'Every hour'], ['day', 'Every day'], ['week', 'Weekly'], ['month', 'Monthly'], ['custom', 'Custom']])}
        <div class="when-row">
          ${m.freq === 'hour' ? `<label>at minute <input id="f-minute" data-field="minute" type="number" min="0" max="59" value="${m.minute}" class="num"></label>` : ''}
          ${m.freq === 'month' ? `<label>on day <span class="stepper"><button type="button" data-dom="-1" aria-label="Day before">−</button><input id="f-dom" data-field="dom" type="number" min="1" max="28" value="${m.dom}" class="num"><button type="button" data-dom="1" aria-label="Day after">+</button></span></label>` : ''}
          ${m.freq === 'day' || m.freq === 'week' || m.freq === 'month' ? `<label>at <input id="f-time" data-field="time" type="time" value="${m.time}"> UTC</label>` : ''}
          ${m.freq === 'custom' ? `<label class="grow">cron <input id="f-cron" data-field="cron" class="mono grow" value="${esc(m.cron)}" spellcheck="false"></label>` : ''}
        </div>
        ${m.freq === 'week' ? `<div class="days" role="group" aria-label="Days">${DAYS.map(([v, l]) => `<button type="button" aria-pressed="${m.days.has(v)}" data-day="${v}" id="day-${v}">${l}</button>`).join('')}</div>` : ''}
        ${m.freq === 'month' ? '<p class="hint">Days 1 to 28 only, so it runs in every month, February too.</p>' : ''}
        <p class="preview" id="f-preview" aria-live="polite"></p>${err('when')}
      </fieldset>

      <fieldset class="field" ${h ? '' : 'disabled'}><legend>What to back up</legend>
        ${h ? '' : '<p class="hint">Choose a host first: the folders, volumes and databases come from its agent.</p>'}
        ${seg('what', m.what, [['pick', 'Specific items'], ['whole', 'Whole machine']])}
        ${m.what === 'whole' ? `<p class="hint block">Everything under <span class="mono">/</span> except <span class="mono">/proc</span>, <span class="mono">/sys</span>, <span class="mono">/dev</span> and Docker’s image layers${h?.dumps.length ? ', plus a dump of every database' : ''}.</p>` : h ? `
        ${sourceCards(h)}` : ''}
        ${err('what')}
      </fieldset>

      <div class="field"><label for="f-keep">Keep</label>
        <div class="keep"><div class="stepper"><button type="button" data-keep="-1" aria-label="Keep one fewer">−</button>
          <input id="f-keep" data-field="keep" type="number" min="1" max="999" value="${m.keep}" class="num">
          <button type="button" data-keep="1" aria-label="Keep one more">+</button></div>
          <span>backups <span class="dim" id="f-cover">· about ${coverage()} back</span></span></div>
      </div>
    </div>
    <footer class="ed-foot">
      ${m.mode === 'edit' ? (m.confirmDelete
        ? `<span class="confirm">Delete ${esc(m.name)}? Its backups stay until their retention ends. <button type="button" class="btn sm danger" data-ed="delete-yes">Delete</button> <button type="button" class="btn sm quiet" data-ed="delete-no">Keep it</button></span>`
        : `<button type="button" class="btn quiet danger-text" data-ed="delete">Delete schedule</button><span class="foot-info" id="f-foot-info"></span>`) : `<span class="foot-info" id="f-foot-info"></span>`}
      <span class="grow"></span>
      ${m.confirmDelete ? '' : `<button type="button" class="btn" data-ed="close">Cancel</button>
      <button type="button" class="btn primary" id="f-save" data-ed="save">${m.mode === 'edit' ? 'Save changes' : 'Create schedule'}</button>`}
    </footer></form>`;
  renderPreview(); renderSuggest();
  if ($('f-save')) renderEditorFoot();
}
function rerenderEditor() {
  const id = document.activeElement?.id;
  renderEditor();
  if (id && $(id)) $(id).focus();
}
function addPath(p) {
  p = p.trim().replace(/\/+$/, '') || '/';
  if (!p.startsWith('/')) p = '/' + p;
  const it = m.items.find((i) => i.kind === 'folder' && !i.value);
  if (itemsOf('folder').some((i) => i.value === p)) m.items = m.items.filter((i) => i !== it);
  else if (it) it.value = p;
  m.query = ''; m.sug = 0; rerenderEditor(); $('add-folder')?.focus();
}
async function saveEditor() {
  m.tried = true;
  if (Object.keys(problems()).length) { rerenderEditor(); $('dlg').querySelector('[aria-invalid="true"], .err')?.scrollIntoView({ block: 'nearest' }); return; }
  const h = edHost(); const ed = m;
  const sources = ed.what === 'whole' ? { machine: true } : {
    machine: false,
    paths: itemsOf('folder').map((i) => i.value),
    volumes: allVolumes() ? ['*'] : itemsOf('volume').map((i) => i.value),
    databases: itemsOf('db').map((i) => i.value),
  };
  const body = { cron: cronOf(), keep: ed.keep, sources };
  const save = $('f-save'); save.disabled = true;
  try {
    if (ed.mode === 'edit') await call('PATCH', `schedules/${ed.id}`, body);
    else await call('POST', 'schedules', { client: h.client, host: h.name, name: ed.name, ...body });
  } catch (e) {
    save.disabled = false;
    toast(`${icon('triangle')} Not saved: ${esc(e.message)}`); return;
  }
  $('dlg').close();
  toast(`${icon('check')} ${ed.mode === 'edit' ? 'Saved' : 'Created'} ${esc(ed.name)} on ${esc(h.host)}. ${h.agentSilent ? 'It applies when the agent reports again.' : `The agent applies it within ${D.POLL} s.`}`);
  await load(true);
}

// ── Activity ──
// Each entry is a way in: it opens the schedule it ran for, or the host for
// work that covered the whole host, with its detail in the sidebar.
const liveText = (h) => h.job.state === 'running' ? `Running for ${secs(h.job.secondsAgo)}` : `Queued ${secs(h.job.secondsAgo)} ago · waiting for the agent`;
function renderPop() {
  const live = hosts.filter(busyJob);
  const done = D.history.filter((j) => !scopeClient || j.client === scopeClient);
  const go = (host, sched) => `data-goto="${host}" data-goto-sched="${sched || ''}"`;
  $('pop').innerHTML = `<h4>In progress</h4>${live.length ? live.map((h) => `<button class="job" ${go(h.host, h.job.sched)}>
      <span class="st info">${icon(h.job.state === 'running' ? 'loader' : 'clock', h.job.state === 'running' ? 'spin' : '')}</span>
      <span><span class="t">${h.host} · ${esc(h.job.what)}</span><span class="s" data-poptext="${h.host}">${liveText(h)}</span></span></button>`).join('')
    : '<div class="job"><span></span><span class="s">Nothing running.</span></div>'}
    <h4>Finished</h4>${done.map((j) => `<button class="job" ${go(j.host, j.sched)}><span class="st ${j.state === 'done' ? 'ok' : 'crit'}">${icon(j.state === 'done' ? 'check' : 'triangle')}</span>
      <span><span class="t">${j.host} · ${esc(j.what)}</span><span class="s">${esc(j.message)} · ${secs(j.secondsAgo)} ago</span></span></button>`).join('')}`;
}

function render() { hosts.forEach(recompute); renderTop(); renderList(); renderSide(); renderPop(); }
let toastT;
function toast(msg) { const t = $('toast'); t.innerHTML = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3600); }

// ── Changes, sent to the API ──
// Each queues work for an agent or changes a schedule, then reloads, so the
// screen shows what the server now holds rather than what it hoped for.
async function send(what, fn, done) {
  try { await fn(); if (done) toast(done); } catch (e) { toast(`${icon('triangle')} ${what} failed: ${esc(e.message)}`); }
  await load(true);
}
const job = (h, type, extra) => call('POST', 'jobs', { client: h.client, host: h.name, type, ...extra });
function backUp(h, sc) {
  const list = sc ? [sc] : h.schedules.filter((s) => s.enabled);
  return send('Queueing the backup', () => Promise.all(list.map((s) => job(h, 'backup', { schedule: s.name, label: `Back up now: ${s.name}` }))),
    `${icon('clock')} Backup of ${esc(h.host)} queued. ${h.agentSilent ? 'It waits until the agent reports again.' : `The agent picks it up within ${D.POLL} s.`}`);
}

setInterval(() => {
  renderFresh();
  const live = hosts.filter((h) => h.job);
  if (!live.length) return;
  for (const h of live) {
    h.job.secondsAgo += 1;
    document.querySelectorAll(`[data-why="${h.host}"]`).forEach((el) => { el.textContent = why(h); });
    document.querySelectorAll(`[data-jobtext="${h.host}"]`).forEach((el) => { el.textContent = jobText(h); });
    document.querySelectorAll(`[data-poptext="${h.host}"]`).forEach((el) => { el.textContent = liveText(h); });
  }
}, 1000);

// ── Events ──
function select(host, keepTab, key) {
  const was = state.open;
  state.sel = host; state.open = host ? key || keyFor(host) : null;
  state.sched = state.open && state.open.includes('/') ? state.open.split('/')[1] : null;
  state.anim = state.open !== was && !!state.open;
  state.point = null; state.parts.clear(); state.kind = 'all';
  if (!host) { if (state.tab === 'detail') state.tab = 'runs'; }
  else if (!keepTab) state.tab = 'detail';
  renderList(); renderSide();
}
// Focus a schedule of the open host, or go back to the host itself.
function focusSched(host, sid) {
  state.sel = host; state.sched = sid; state.point = null; state.parts.clear(); state.kind = 'all';
  if (!sid && state.tab === 'restore') state.tab = 'detail';
  renderList(); renderSide();
}
document.addEventListener('click', (e) => {
  // Schedule editor
  if (e.target.closest('#dlg')) {
    const t = e.target.closest('[data-ed],[data-set],[data-day],[data-add],[data-rm],[data-sug],[data-keep],[data-dom]');
    if (!t) return;
    if (t.dataset.ed === 'close') { $('dlg').close(); return; }
    if (t.dataset.ed === 'save') { e.preventDefault(); saveEditor(); return; }
    if (t.dataset.ed === 'delete') { m.confirmDelete = true; rerenderEditor(); return; }
    if (t.dataset.ed === 'delete-no') { m.confirmDelete = false; rerenderEditor(); return; }
    if (t.dataset.ed === 'delete-yes') {
      const h = edHost(); const { id, name } = m; $('dlg').close();
      if (state.sched === id) state.sched = null;
      send('Deleting the schedule', () => call('DELETE', `schedules/${id}`), `${icon('check')} Deleted ${esc(name)} on ${esc(h.host)}.`); return;
    }
    if (t.dataset.set) { m[t.dataset.set] = t.dataset.val; rerenderEditor(); $('f-cover') && ($('f-cover').textContent = `· about ${coverage()} back`); return; }
    if (t.dataset.day) { m.days.has(t.dataset.day) ? m.days.delete(t.dataset.day) : m.days.add(t.dataset.day); rerenderEditor(); return; }
    if (t.dataset.add) {
      const open = m.items.find((i) => i.kind === t.dataset.add && !i.value);
      const it = open || addItem(t.dataset.add);
      m.query = ''; rerenderEditor();
      (it.kind === 'folder' ? $('f-path') : $('sel-' + it.id))?.focus();
      return;
    }
    if (t.dataset.rm) { m.items = m.items.filter((i) => i.id !== t.dataset.rm); m.query = ''; rerenderEditor(); $('add-folder')?.focus(); return; }
    if (t.dataset.sug) { addPath(t.dataset.sug); return; }
    if (t.dataset.dom) { m.dom = Math.max(1, Math.min(28, m.dom + +t.dataset.dom)); $('f-dom').value = m.dom; renderPreview(); return; }
    if (t.dataset.keep) { m.keep = Math.max(1, Math.min(999, m.keep + +t.dataset.keep)); $('f-keep').value = m.keep; $('f-cover').textContent = `· about ${coverage()} back`; return; }
    return;
  }
  const t = e.target.closest('[data-goto],[data-host],[data-sched],[data-tab],[data-point],[data-kind],[data-act],[data-toggle],[data-edit],[data-swap],#actBtn');
  if (!t) { if (!e.target.closest('#pop')) $('pop').classList.remove('open'); return; }
  if (t.dataset.goto !== undefined) {
    const host = t.dataset.goto, sid = t.dataset.gotoSched || null;
    $('pop').classList.remove('open'); $('actBtn').setAttribute('aria-expanded', false);
    const own = `${host}/${sid}`;
    select(host, false, sid && issues(hosts.find((x) => x.host === host)).some((x) => x.key === own) ? own : keyFor(host));
    if (state.sched !== sid) focusSched(host, sid);
    state.tab = 'detail'; renderSide();
    document.querySelector(`.row[data-key="${state.open}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  if (t.id === 'actBtn') { const o = $('pop').classList.toggle('open'); t.setAttribute('aria-expanded', o); return; }
  if (t.dataset.host) {
    const keep = t.dataset.keepTab !== undefined;
    // A row opens under itself; clicking it again closes it.
    if (t.dataset.key) { select(state.open === t.dataset.key ? null : t.dataset.host, false, t.dataset.key); return; }
    select(state.sel === t.dataset.host && !keep ? null : t.dataset.host, keep); return;
  }
  if (t.dataset.sched) { focusSched(t.dataset.on, state.sched === t.dataset.sched ? null : t.dataset.sched); return; }
  if (t.dataset.tab) { state.tab = t.dataset.tab; renderSide(); return; }
  if (t.dataset.point) {
    const key = t.dataset.point; const h = cur();
    state.point = state.point === key ? null : key;
    const r = points(h).find((x) => x.key === state.point);
    state.parts = new Set(r ? r.parts.filter((p) => state.kind === 'all' || kindOf(p) === state.kind).map((p) => p.id) : []);
    renderSide(); return;
  }
  if (t.dataset.swap) { state.swap = t.dataset.swap === '1'; renderSide(); return; }
  if (t.dataset.kind) { state.kind = t.dataset.kind; state.point = null; state.parts.clear(); renderSide(); return; }
  if (t.dataset.edit) { const h = hosts.find((x) => x.host === t.dataset.on); openEditor(h.host, h.schedules.find((s) => s.id === t.dataset.edit)); return; }
  if (t.dataset.toggle) {
    const h = hosts.find((x) => x.host === t.dataset.on); const s = h.schedules.find((x) => x.id === t.dataset.toggle);
    const on = !s.enabled;
    send(on ? 'Resuming' : 'Pausing', () => call('PATCH', `schedules/${s.id}`, { enabled: on }),
      `${icon('check')} ${esc(s.name)} ${on ? 'resumed' : 'paused'} on ${esc(h.host)}`); return;
  }
  const h = cur();
  if (t.dataset.act === 'deselect') { select(null); return; }
  if (t.dataset.act === 'host-focus') { focusSched(state.sel, null); return; }
  if (t.dataset.act === 'new-schedule') { openEditor(state.sel); return; }
  if (t.dataset.act === 'check') {
    send('Queueing the check', () => job(h, 'check', { label: 'Integrity check', for: curSched()?.name }),
      `${icon('clock')} Integrity check of ${esc(h.host)}’s repository queued.`); return;
  }
  if (t.dataset.act === 'backup') { e.preventDefault(); backUp(h, curSched()); return; }
  if (t.dataset.act === 'restore') {
    const r = points(h).find((x) => x.key === state.point); if (!r) return;
    const at = `${dayLabel(dayKey(r.hoursAgo)).toLowerCase()} ${clock(r.hoursAgo)}`;
    const picked = r.parts.filter((p) => state.parts.has(p.id));
    const swap = state.swap;
    state.point = null; state.parts.clear(); renderSide();
    send('Queueing the restore', () => Promise.all(picked.map((p) => job(h, 'restore', {
      snapshot_id: p.id, kind: p.kind === 'db' ? 'database' : 'files', ...(p.kind === 'db' ? { database: p.label } : {}),
      switch: swap || mustSwap(p), for: curSched()?.name || (r.schedule !== 'manual' ? r.schedule : undefined),
      label: `Restore of ${p.kind === 'db' ? `database “${p.label}”` : p.label.toLowerCase()} from ${at}`,
    }))), `${icon('restore')} Restore queued on ${esc(h.host)}. Follow it under Activity.`);
  }
});
document.addEventListener('change', (e) => {
  const d = e.target.dataset;
  if (d.part) { e.target.checked ? state.parts.add(d.part) : state.parts.delete(d.part); renderSide(); return; }
  if (!m) return;
  if (d.item) { m.items.find((i) => i.id === d.item).value = e.target.value; rerenderEditor(); return; }
  if (d.field === 'host') { m.host = e.target.value; m.items = []; edHost()?.dumps.forEach((x) => addItem('db', x.name)); rerenderEditor(); }
});
document.addEventListener('input', (e) => {
  if (!m || !e.target.closest('#dlg')) return;
  const f = e.target.dataset.field;
  if (e.target.id === 'f-path') { m.query = e.target.value; m.sug = 0; renderSuggest(); $('f-path').setAttribute('aria-expanded', !$('f-sug').hidden); return; }
  if (f === 'name') m.name = e.target.value.trim();
  if (f === 'minute') m.minute = Math.max(0, Math.min(59, +e.target.value || 0));
  if (f === 'time') m.time = e.target.value || '03:00';
  if (f === 'dom') m.dom = Math.max(1, Math.min(28, Math.round(+e.target.value) || 1));
  if (f === 'keep' || f === 'dom' || f === 'time' || f === 'minute') $('f-cover') && ($('f-cover').textContent = `· about ${coverage()} back`);
  if (f === 'cron') m.cron = e.target.value;
  if (f === 'keep') { m.keep = Math.max(1, +e.target.value || 1); $('f-cover').textContent = `· about ${coverage()} back`; }
  renderPreview(); renderEditorFoot();
});
document.addEventListener('keydown', (e) => {
  if (e.target.id === 'f-path') {
    const opts = [...document.querySelectorAll('#f-sug [data-sug]')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (!opts.length) return;
      m.sug = (m.sug + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length; renderSuggest(); return;
    }
    if (e.key === 'Enter' || e.key === 'Tab' && m.query.trim()) {
      e.preventDefault();
      const pick = opts[m.sug]?.dataset.sug || m.query.trim();
      if (pick) addPath(pick); return;
    }
    if (e.key === 'Escape' && m.query) { e.preventDefault(); m.query = ''; e.target.value = ''; renderSuggest(); return; }
    return;
  }
  if (e.target.closest('#dlg')) return;
  if (e.key === 'Escape') { if ($('pop').classList.contains('open')) $('pop').classList.remove('open'); else if (state.sched) focusSched(state.sel, null); else if (state.sel) select(null); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-sched]')) { e.preventDefault(); e.target.click(); return; }
  if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !e.target.closest('.row')) return;
  e.preventDefault();
  const rows = [...document.querySelectorAll('.row')];
  const next = rows[rows.indexOf(e.target.closest('.row')) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (next) { select(next.dataset.host, false, next.dataset.key); document.querySelector(`.row[data-key="${next.dataset.key}"]`).focus(); }
});
$('dlg').addEventListener('close', () => { m = null; });

// ── Loading ──
// The overview every 10 s. The screen is redrawn when something changed, and
// otherwise once a minute so "ago" stays true; never while the visitor is
// working in a dialog, and with focus put back where it was.
let lastOk = null; let failing = null; let lastSig = ''; let lastRender = 0;
function renderFresh() {
  const el = $('fresh');
  if (!el || !lastOk) return;
  const t = new Date(lastOk).toISOString().slice(11, 16);
  el.classList.toggle('stale', !!failing);
  el.textContent = failing ? `Not updated since ${t} UTC · ${failing}` : `Updated ${t} UTC`;
}
const focusKey = (el) => {
  if (!el || el === document.body || el.closest('dialog')) return null;
  if (el.id) return '#' + CSS.escape(el.id);
  for (const k of ['key', 'sched', 'tab', 'point', 'act', 'toggle', 'edit', 'kind', 'goto', 'part', 'swap']) {
    if (el.dataset[k] !== undefined) return `[data-${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}="${CSS.escape(el.dataset[k])}"]`;
  }
  return null;
};
function rebuild(full) {
  D = buildModel(O, Date.now());
  hosts = D.hosts;
  // What was in focus may be gone: a deleted schedule, a problem resolved.
  if (state.sel && !cur()) Object.assign(state, { sel: null, open: null, sched: null, point: null });
  if (state.sched && !curSched()) state.sched = null;
  if (state.sel && state.open !== state.sel && !issues(cur()).some((x) => x.key === state.open)) state.open = keyFor(state.sel);
  if (state.point && cur() && !points(cur()).some((r) => r.key === state.point)) { state.point = null; state.parts.clear(); }
  if (!full && Date.now() - lastRender < 60e3) { renderTop(); return; }
  const key = focusKey(document.activeElement);
  render(); lastRender = Date.now();
  if (key) document.querySelector(key)?.focus({ preventScroll: true });
}
async function load(force = false) {
  try {
    const o = await call('GET', `overview${scopeClient ? `?client=${encodeURIComponent(scopeClient)}` : ''}`);
    const sig = JSON.stringify({ ...o, now: null });
    const changed = sig !== lastSig;
    lastSig = sig; O = o; lastOk = Date.now(); failing = null;
    rebuild(force || changed);
  } catch (e) {
    failing = /not signed in|admins/.test(e.message) ? e.message : 'retrying';
    renderFresh();
    if (!O) $('list').innerHTML = `<div class="empty-state"><b>Could not load the backups.</b><p>${esc(e.message)}. Retrying every 10 seconds.</p></div>`;
  }
}
// One host's folder scan, for the editor's suggestions; fetched when needed.
async function loadDirs(h) {
  const key = `${h.client}/${h.name}`;
  if (dirsCache.has(key)) return;
  try {
    const inv = await call('GET', `inventory?client=${encodeURIComponent(h.client)}&host=${encodeURIComponent(h.name)}`);
    dirsCache.set(key, (inv.dirs || []).map((d) => ({ path: d.path, sizeGB: d.size_bytes != null ? d.size_bytes / 2 ** 30 : null }))
      .sort((a, b) => a.path.localeCompare(b.path)));
    for (const x of hosts) if (`${x.client}/${x.name}` === key) x.dirs = dirsCache.get(key);
    if (m && edHost()?.host === h.host && !$('f-path')) rerenderEditor(); else if (m) renderSuggest();
  } catch { /* the editor still takes a typed path */ }
}

// Grafana's own theme, so the frame does not stand out: ?theme= wins, then
// the signed-in user's preference (this page is on Grafana's domain).
async function applyTheme() {
  let t = qs.get('theme');
  if (!t) {
    try { const r = await fetch('/api/user/preferences', { credentials: 'same-origin' }); if (r.ok) t = (await r.json()).theme; } catch { /* light */ }
  }
  if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  if (t === 'dark') document.documentElement.dataset.theme = 'dark';
}

// Deep links, for sharing a view: ?host=db-01&sched=nightly&tab=runs,
// &edit=<schedule name> or &new=1.
(async () => {
  $('list').innerHTML = '<p class="loading">Loading backups…</p>';
  applyTheme();
  await load(true);
  if (!O) { setInterval(load, 10e3); return; }
  if (hosts.some((h) => h.host === qs.get('host'))) { state.sel = qs.get('host'); state.open = keyFor(state.sel); state.sched = state.open.includes('/') ? state.open.split('/')[1] : null; state.tab = 'detail'; }
  if (cur() && qs.get('sched')) state.sched = cur().schedules.find((x) => x.name === qs.get('sched'))?.id || null;
  if (['detail', 'runs', 'restore'].includes(qs.get('tab'))) state.tab = qs.get('tab');
  render();
  if (qs.get('edit') && cur()) { const sc = cur().schedules.find((x) => x.name === qs.get('edit')); if (sc) openEditor(cur().host, sc); }
  if (qs.get('new')) openEditor(state.sel);
  setInterval(load, 10e3);
})();
