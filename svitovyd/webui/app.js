// svitovyd UI — vanilla JS, no build step. Strings of the interface come from t() (i18n.js);
// paths, identifiers and map contents are data and are never translated.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const errHtml = e => `<span class="err">${esc(e.message)}</span>`;
const base = f => f.split('/').pop();
const kchips = ks => (ks || []).map(k => `<span class="kchip ${esc(k)}">${esc(k)}</span>`).join('');
// a file name that opens the file's card on the map page; the full path is the tooltip
const fileLink = f => `<a class="ent" title="${esc(f)}" onclick="openFile(${esc(JSON.stringify(f))})">${esc(base(f))}</a>`;
const fileLinkFull = f => `<a class="ent" onclick="openFile(${esc(JSON.stringify(f))})">${esc(f)}</a>`;

// ── tabs ─────────────────────────────────────────────
let currentTab = 'map';
function showTab(name) {
  currentTab = name;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  const u = new URL(location.href);
  u.searchParams.set('tab', name);
  history.replaceState(null, '', u);
  if (name === 'maps') loadMaps();
}
document.querySelectorAll('.tab').forEach(b => b.onclick = () => showTab(b.dataset.tab));

// ── theme & language ─────────────────────────────────
const THEMES = ['svitovyd', 'ocean', 'dark', 'light', 'soft', 'summer', 'beach', 'mono-dark', 'mono-light'];
const themeTitle = n => n === 'svitovyd' ? t('theme_auto') : n.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
function setTheme(name) {
  const link = $('theme-link');
  if (name === 'svitovyd') { link.disabled = true; link.removeAttribute('href'); document.documentElement.removeAttribute('data-theme'); }
  else { link.href = `/ui/themes/${name}.css`; link.disabled = false; document.documentElement.setAttribute('data-theme', name); }
  try { localStorage.setItem('svitovyd-theme', name === 'svitovyd' ? '' : name); } catch {}
  $('theme').value = name;
}
function fillThemes() {
  let cur = '';
  try { cur = localStorage.getItem('svitovyd-theme') || ''; } catch {}
  $('theme').innerHTML = THEMES.map(n => `<option value="${n}">${esc(themeTitle(n))}</option>`).join('');
  $('theme').value = THEMES.includes(cur) ? cur : 'svitovyd';
}
fillThemes();
$('theme').onchange = () => setTheme($('theme').value);
$('lang').innerHTML = LANGS.map(([c, label]) => `<option value="${c}">${esc(label)}</option>`).join('');
$('lang').value = LANG;
$('lang').onchange = () => setLang($('lang').value);

// ── link kinds (shared by every page) ────────────────
function kinds() {
  return [...document.querySelectorAll('#kindbar input')].filter(i => i.checked).map(i => i.value);
}
function paintKinds() {
  document.querySelectorAll('#kindbar label').forEach(l => l.classList.toggle('on', l.querySelector('input').checked));
}
document.querySelectorAll('#kindbar input').forEach(i => i.onchange = () => {
  if (!kinds().length) i.checked = true;                       // at least one kind
  paintKinds();
  try { localStorage.setItem('svitovyd-kinds', kinds().join(',')); } catch {}
  onKindsChange();
});
(() => {
  let saved = '';
  try { saved = localStorage.getItem('svitovyd-kinds') || ''; } catch {}
  if (saved) document.querySelectorAll('#kindbar input').forEach(i => { i.checked = saved.split(',').includes(i.value); });
  paintKinds();
})();
function onKindsChange() {
  if (typeof runMap === 'function' && mapIsDrawn()) runMap();
  if (lastPaths && $('p-out').innerHTML) runPaths();
  if (lastTop && $('k-top-out').innerHTML) runTop();
  if (lastSym && $('h-out').innerHTML) runSym();
}

// ── maps ─────────────────────────────────────────────
let maps = [];
let startDir = '';
const mapPath = () => $('map-select').value;

async function loadMaps() {
  const data = await api('/api/maps');
  maps = data.maps;
  startDir = data.start || '';
  renderMaps();
}

function renderMaps() {
  const sel = $('map-select');
  let keep = sel.value;
  if (!keep) { try { keep = localStorage.getItem('svitovyd-map') || ''; } catch {} }
  sel.innerHTML = `<option value="">${esc(t('select_map'))}</option>` +
    maps.map(m => `<option value="${esc(m.map)}">${esc(m.name)}${m.file !== 'map.txt' ? ' · ' + esc(m.file) : ''}</option>`).join('');
  sel.value = maps.some(m => m.map === keep) ? keep : '';
  $('maps-list').innerHTML = maps.length ? maps.map(m => `<div class="card${m.map === mapPath() ? ' current' : ''}">
      <h3>${esc(m.name)} <button class="small" onclick="selectMap(${esc(JSON.stringify(m.map))}); showTab('map')">${esc(t('open'))}</button></h3>
      <div class="dim">${esc(m.map)}</div>
      <div class="dim">${esc(t('map_card', { root: m.root || '?', mb: (m.size / 1048576).toFixed(1), d: new Date(m.mtime * 1000).toLocaleString() }))}</div>
      <div class="row"><a class="small ent" href="/api/download?map=${encodeURIComponent(m.map)}">${esc(t('download_map'))}</a>
        ${m.keywords ? `<a class="small ent" href="/api/download?what=keywords&map=${encodeURIComponent(m.map)}">${esc(t('download_kw'))}</a>` : ''}</div>
    </div>`).join('') : `<p class="dim">${t('no_maps', { dir: esc(startDir) })}</p>`;
  renderScope();
}

let mapStats = null;
async function renderScope() {
  const m = maps.find(x => x.map === mapPath());
  if (!m) {
    $('scope').innerHTML = esc(startDir ? t('scope_choose_start', { dir: startDir }) : t('scope_choose'));
    return;
  }
  $('scope').innerHTML = t('scope_on', { name: esc(m.name), root: esc(m.root || m.map) });
  try {
    const p = mapPath();
    const st = await api('/api/stats', { map: p });
    if (p !== mapPath()) return;
    mapStats = st;
    $('scope').innerHTML = t('scope_on', { name: esc(m.name), root: esc(m.root || m.map) }) + ' · ' +
      esc(t('scope_stats', { f: st.files.toLocaleString(), d: st.defines.toLocaleString(), l: st.links.toLocaleString() }));
    document.querySelectorAll('#kindbar label').forEach(l => {
      l.title = t('kind_count', { n: (st.kinds[l.dataset.k] || 0).toLocaleString() });
    });
  } catch (e) { $('scope').innerHTML += ' ' + errHtml(e); }
}

function clearViews() {
  ['f-out', 'p-out', 'k-out', 'k-top-out', 'h-out', 'i-out'].forEach(id => { $(id).innerHTML = ''; });
  ['f-status', 'p-status', 'k-status', 'k-top-status', 'h-status', 'i-status'].forEach(id => { $(id).textContent = ''; });
  lastPaths = lastTop = lastSym = lastFind = lastExtract = lastIdiff = null;
  if (typeof resetMap === 'function') resetMap();
}

function selectMap(p) {
  if ($('map-select').value !== p) $('map-select').value = p;
  try { localStorage.setItem('svitovyd-map', p); } catch {}
  const u = new URL(location.href);
  if (p) u.searchParams.set('map', p); else u.searchParams.delete('map');
  history.replaceState(null, '', u);
  clearViews();
  renderMaps();
  if (p && currentTab === 'map') runMap('');
}
$('map-select').onchange = () => selectMap(mapPath());
$('refresh').onclick = () => loadMaps();

$('o-go').onclick = async () => {
  try {
    const m = await api('/api/maps/open', { map: $('o-path').value.trim() });
    await loadMaps();
    selectMap(m.map);
    showTab('map');
  } catch (e) { $('job-log').hidden = false; $('job-log').textContent = e.message; }
};
$('b-go').onclick = async () => {
  const log = $('job-log');
  log.hidden = false;
  try {
    const { job } = await api('/api/index', { folder: $('b-folder').value.trim(), depth: +$('b-depth').value });
    while (true) {
      const j = await api('/api/jobs/' + job);
      log.textContent = j.log.join('\n') + (j.error ? '\n' + j.error : '');
      if (j.status !== 'running') {
        if (j.status === 'done') { await loadMaps(); selectMap(j.map); showTab('map'); }
        return;
      }
      await new Promise(r => setTimeout(r, 1000));
    }
  } catch (e) { log.textContent = e.message; }
};

function needMap(statusId) {
  if (mapPath()) return true;
  $(statusId).textContent = t('choose_map_first');
  return false;
}

// ── find ─────────────────────────────────────────────
let lastFind = null;
async function runFind() {
  if (!needMap('f-status')) return;
  const p = mapPath(), q = $('f-query').value.trim();
  if (!q) return;
  $('f-status').textContent = t('looking');
  try {
    const t0 = performance.now();
    const res = await api('/api/find', { map: p, query: q });
    if (p !== mapPath()) return;
    lastFind = { res, ms: Math.round(performance.now() - t0) };
    drawFind();
  } catch (e) { $('f-status').innerHTML = errHtml(e); }
}
function drawFind() {
  const { res, ms } = lastFind;
  $('f-status').textContent = t('find_status', { n: res.total, ms }) + (res.truncated ? ' · ' + t('first_n', { n: res.hits.length }) : '');
  $('f-out').innerHTML = res.hits.length ? res.hits.map(h => `<div class="block">
      <div>${fileLinkFull(h.file)}</div>
      ${h.defines.length ? `<div class="defs">${esc(t('defines'))}: ${h.defines.map(esc).join(', ')}</div>` : ''}
      ${h.links.map(l => `<div class="lnk">→ ${fileLink(l.file)} <span class="dim">${esc(l.refs)}</span></div>`).join('')}
      ${h.other.map(o => `<div class="lnk dim">${esc(o)}</div>`).join('')}
    </div>`).join('') : `<p class="dim">${esc(t('nothing_found'))}</p>`;
}
$('f-go').onclick = runFind;
$('f-query').addEventListener('keydown', e => { if (e.key === 'Enter') runFind(); });

// ── task: a task text -> files (keyword extract over the map) ──
let lastTask = null;
async function runTask() {
  if (!needMap('s-status')) return;
  const p = mapPath(), text = $('s-text').value.trim();
  if (!text) return;
  $('s-status').textContent = t('looking');
  try {
    const t0 = performance.now();
    const res = await api('/api/search', { map: p, text, top: +$('s-top').value || 20 });
    if (p !== mapPath()) return;
    lastTask = { res, ms: Math.round(performance.now() - t0) };
    drawTask();
  } catch (e) { $('s-status').innerHTML = errHtml(e); }
}
function drawTask() {
  const { res, ms } = lastTask;
  $('s-status').textContent = t('task_status', { n: res.files.length, w: res.words.length, ms });
  if (!res.files.length) { $('s-out').innerHTML = `<p class="dim">${esc(t('task_none'))}</p>`; return; }
  const top = res.files[0].score || 1;
  const words = `<div class="words"><span class="dim">${esc(t('task_words'))}:</span> ${res.words.map(w =>
    `<code title="${esc(t('task_word_title', { i: w.identifiers, f: w.files }))}">${esc(w.word)}</code>`).join(' ')}</div>`;
  const rows = res.files.map((f, i) => `<tr><td>${i + 1}</td>
      <td style="text-align:left">${fileLinkFull(f.file)}</td>
      <td style="white-space:nowrap"><span class="sbar"><span style="width:${Math.round(100 * f.score / top)}%"></span></span> ${f.score.toFixed(2)}</td>
      <td style="text-align:left">${f.names.map(n => `<a class="ent" onclick="pathsFor(${esc(JSON.stringify(n))}, 'trace')">${esc(n)}</a>`).join(', ')}</td></tr>`).join('');
  $('s-out').innerHTML = `${words}
    <div class="row"><button class="small" id="s-show">${esc(t('show_on_map', { n: res.files.length }))}</button></div>
    <table class="h"><tr><th>#</th><th style="text-align:left">${esc(t('th_file'))}</th><th>${esc(t('th_score'))}</th><th style="text-align:left">${esc(t('th_identifiers'))}</th></tr>${rows}</table>`;
  $('s-show').onclick = () => showOnMap(res.files.map(f => f.file));
}
$('s-go').onclick = runTask;
$('s-text').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runTask(); });

// ── paths: trace / deps ──────────────────────────────
let lastPaths = null;
async function runPaths() {
  if (!needMap('p-status')) return;
  const p = mapPath(), ident = $('p-ident').value.trim();
  if (!ident) return;
  $('p-status').textContent = t('looking');
  try {
    const t0 = performance.now();
    const res = await api('/api/walk', { map: p, identifier: ident, direction: $('p-dir').value,
      depth: +$('p-depth').value || 4, kinds: kinds() });
    if (p !== mapPath()) return;
    lastPaths = { res, ms: Math.round(performance.now() - t0) };
    drawPaths();
  } catch (e) { $('p-status').innerHTML = errHtml(e); $('p-out').innerHTML = ''; }
}
function drawPaths() {
  const { res, ms } = lastPaths;
  const arrow = res.direction === 'trace' ? '←' : '→';
  $('p-status').textContent = t('paths_status', { n: res.steps.length, ms }) + (res.truncated ? ' · ' + t('truncated') : '');
  const head = `<div class="block"><b>${esc(res.identifier)}</b>${res.line ? ` <span class="dim">${esc(t('line_n', { n: res.line }))}</span>` : ''}
      — ${fileLinkFull(res.start)}
      ${res.also_defined_in.length ? `<div class="defs">${esc(t('also_defined'))}: ${res.also_defined_in.map(fileLink).join(', ')}</div>` : ''}
      <div class="row"><button class="small" id="p-show">${esc(t('show_on_map', { n: res.steps.length + 1 }))}</button></div></div>`;
  const byDepth = {};
  res.steps.forEach(s => (byDepth[s.depth] = byDepth[s.depth] || []).push(s));
  const tree = Object.keys(byDepth).map(d => `<h3>${esc(t(res.direction === 'trace' ? 'trace_level' : 'deps_level', { d }))}
      <span class="dim">(${byDepth[d].length})</span></h3><ul class="tree">${byDepth[d].map(s =>
      `<li style="padding-left:${(s.depth - 1) * 14}px">${arrow} ${fileLink(s.file)} ${kchips(s.kinds)}
        <span class="kinds">${esc(s.names.join(', '))} · ${esc(t('via'))} ${esc(base(s.from))}</span></li>`).join('')}</ul>`).join('');
  $('p-out').innerHTML = head + (tree || `<p class="dim">${esc(t(res.direction === 'trace' ? 'trace_none' : 'deps_none'))}</p>`);
  $('p-show').onclick = () => showOnMap([res.start, ...res.steps.map(s => s.file)]);
}
$('p-go').onclick = runPaths;
$('p-ident').addEventListener('keydown', e => { if (e.key === 'Enter') runPaths(); });
function pathsFor(file, direction) {
  $('p-ident').value = file;
  $('p-dir').value = direction;
  showTab('paths');
  runPaths();
}

// ── keywords ─────────────────────────────────────────
let lastExtract = null, lastTop = null;
async function runExtract() {
  if (!needMap('k-status')) return;
  const p = mapPath(), text = $('k-text').value.trim();
  if (!text) return;
  $('k-status').textContent = t('looking');
  try {
    const res = await api('/api/extract', { map: p, text, mode: $('k-mode').value });
    if (p !== mapPath()) return;
    lastExtract = { res };
    drawExtract();
  } catch (e) { $('k-status').innerHTML = errHtml(e); }
}
function drawExtract() {
  const { res } = lastExtract;
  $('k-status').textContent = t('kw_found', { n: res.items.length });
  $('k-out').innerHTML = res.items.length ? `<table class="h"><tr><th>${esc(t('th_identifier'))}</th><th>${esc(t('th_mentions'))}</th><th>${esc(t('th_files'))}</th></tr>${res.items.map(i =>
    `<tr><td><a class="ent" onclick="pathsFor(${esc(JSON.stringify(i.name))}, 'trace')">${esc(i.name)}</a></td><td>${i.count ?? ''}</td>
      <td style="text-align:left">${i.files.map(fileLink).join(', ')}</td></tr>`).join('')}</table>`
    : `<p class="dim">${esc(t('nothing_found'))}</p>`;
}
$('k-go').onclick = runExtract;
$('k-index').onclick = async () => {
  if (!needMap('k-status')) return;
  $('k-status').textContent = t('building');
  try {
    const r = await api('/api/keyword_index', { map: mapPath() });
    $('k-status').textContent = t('kw_index_done', { n: r.count.toLocaleString() });
  } catch (e) { $('k-status').innerHTML = errHtml(e); }
};
async function runTop() {
  if (!needMap('k-top-status')) return;
  const p = mapPath();
  $('k-top-status').textContent = t('computing');
  try {
    const res = await api('/api/keywords', { map: p, k: +$('k-k').value || 50, kinds: kinds() });
    if (p !== mapPath()) return;
    lastTop = { res };
    drawTop();
  } catch (e) { $('k-top-status').innerHTML = errHtml(e); }
}
function drawTop() {
  const { res } = lastTop;
  $('k-top-status').textContent = t('kw_total', { n: res.total_defined.toLocaleString() });
  $('k-top-out').innerHTML = `<table class="h"><tr><th>#</th><th>${esc(t('th_identifier'))}</th><th>${esc(t('th_files_using'))}</th><th>${esc(t('th_defined_in'))}</th></tr>${res.items.map((i, n) =>
    `<tr><td>${n + 1}</td><td><a class="ent" onclick="pathsFor(${esc(JSON.stringify(i.name))}, 'trace')">${esc(i.name)}</a></td><td>${i.files}</td>
      <td style="text-align:left">${i.defined_in.map(fileLink).join(', ')}</td></tr>`).join('')}</table>`;
}
$('k-top').onclick = runTop;

// ── health: sym + idiff ──────────────────────────────
let lastSym = null, lastIdiff = null;
async function runSym() {
  if (!needMap('h-status')) return;
  const p = mapPath();
  $('h-status').textContent = t('computing');
  try {
    const res = await api('/api/sym', { map: p, k: +$('h-k').value || 10, kinds: kinds() });
    if (p !== mapPath()) return;
    lastSym = { res };
    drawSym();
  } catch (e) { $('h-status').innerHTML = errHtml(e); }
}
const pct = x => `${(100 * x).toFixed(1)}%`;
function drawSym() {
  const { res } = lastSym;
  $('h-status').textContent = '';
  $('h-out').innerHTML = `<div class="block mapcard">
      <span class="stat"><span class="big">${pct(res.asymmetry)}</span>${esc(t('asymmetry'))}</span>
      <span class="stat"><span class="big">${res.cohesion.toFixed(2)}</span>${esc(t('cohesion_k', { k: res.k }))}</span>
      <span class="stat"><span class="big">${res.orphans.toLocaleString()}</span>${esc(t('orphans_of', { n: res.defined.toLocaleString() }))}</span></div>
    <h2>${esc(t('hotspots'))}</h2>
    <table class="h"><tr><th>${esc(t('th_identifier'))}</th><th>${esc(t('th_files_using'))}</th><th>${esc(t('th_same_folder'))}</th></tr>${res.hotspots.map(h =>
      `<tr><td><a class="ent" onclick="pathsFor(${esc(JSON.stringify(h.name))}, 'trace')">${esc(h.name)}</a></td><td>${h.callers}</td><td>${pct(h.intra)}</td></tr>`).join('')}</table>
    <h2>${esc(t('orphan_list', { n: res.orphan_list.length, of: res.orphans.toLocaleString() }))}</h2>
    <table class="h">${res.orphan_list.map(o => `<tr><td>${esc(o.name)}</td><td style="text-align:left">${fileLink(o.file)}</td></tr>`).join('')}</table>`;
}
$('h-go').onclick = runSym;
async function runIdiff() {
  if (!needMap('i-status')) return;
  const p = mapPath();
  $('i-status').textContent = t('computing');
  try {
    const res = await api('/api/idiff', { map: p, prev: $('i-prev').value.trim() });
    if (p !== mapPath()) return;
    lastIdiff = { res };
    drawIdiff();
  } catch (e) { $('i-status').innerHTML = errHtml(e); }
}
function drawIdiff() {
  const { res } = lastIdiff;
  $('i-status').textContent = '';
  const list = (rows, sign) => rows.map(o => `<tr><td>${sign} ${esc(o.name)}</td><td style="text-align:left">${fileLink(o.file)}</td></tr>`).join('');
  $('i-out').innerHTML = `<div class="block mapcard">
      <span class="stat"><span class="big">${res.drift > 0 ? '+' : ''}${res.drift}</span>${esc(t('orphan_drift'))} — <b>${esc(t('drift_' + res.label))}</b></span>
      <span class="stat"><span class="big">${res.before}</span>${esc(t('before'))}</span>
      <span class="stat"><span class="big">${res.after}</span>${esc(t('after'))}</span></div>
    ${res.new_orphans.length ? `<h2>${esc(t('new_orphans', { n: res.new_orphans.length }))}</h2><table class="h">${list(res.new_orphans, '+')}</table>` : ''}
    ${res.healed.length ? `<h2>${esc(t('healed', { n: res.healed.length }))}</h2><table class="h">${list(res.healed, '−')}</table>` : ''}
    ${res.ghosts.length ? `<h2>${esc(t('ghosts', { n: res.ghosts.length }))}</h2>${res.ghosts.map(g =>
      `<div class="block"><b>${esc(g.file)}</b><div class="defs">${esc(t('still_called'))}: ${esc(g.names.join(', '))}</div></div>`).join('')}` : ''}`;
}
$('i-go').onclick = runIdiff;

// a new language: redraw what JS drew, from the answers in hand (no new requests)
langHooks.push(() => {
  fillThemes();
  renderMaps();
  if (lastTask && $('s-out').innerHTML) drawTask();
  if (lastFind && $('f-out').innerHTML) drawFind();
  if (lastPaths && $('p-out').innerHTML) drawPaths();
  if (lastExtract && $('k-out').innerHTML) drawExtract();
  if (lastTop && $('k-top-out').innerHTML) drawTop();
  if (lastSym && $('h-out').innerHTML) drawSym();
  if (lastIdiff && $('i-out').innerHTML) drawIdiff();
});

// ?map=…&tab=…&prefix=…&q=… open straight to a view (shareable links)
loadMaps().then(() => {
  const u = new URLSearchParams(location.search);
  if (u.get('map') && maps.some(m => m.map === u.get('map'))) $('map-select').value = u.get('map');
  renderScope();
  const tab = u.get('tab') || 'map';
  showTab(tab);
  if (!mapPath()) return;
  if (tab === 'map') runMap(u.get('prefix') || '', u.get('edge') || '', u.get('file') || '');
  if (tab === 'task' && u.get('q')) { $('s-text').value = u.get('q'); runTask(); }
  if (tab === 'find' && u.get('q')) { $('f-query').value = u.get('q'); runFind(); }
  if (tab === 'paths' && u.get('id')) { $('p-ident').value = u.get('id'); if (u.get('dir')) $('p-dir').value = u.get('dir'); runPaths(); }
  if (tab === 'health') runSym();
  if (tab === 'keywords') runTop();
}).catch(e => { $('scope').innerHTML = errHtml(e); });
