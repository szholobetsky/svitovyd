// svitovyd UI — the project map: one layer of folders and files at a time, a force layout in plain SVG.
// Nodes = folders (circles, sized by files) and files (squares); edges = file links between them.
(() => {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const W = 1000, H = 640;
  let state = null;                       // {res, nodes, edges, byId, band, AH, edge, file, pinned}
  let prefix = '';
  let highlight = [];                     // files to mark (a trace/deps result)

  window.mapIsDrawn = () => !!state;
  window.resetMap = () => {
    state = null; prefix = ''; highlight = [];
    ['m-chart', 'm-crumbs', 'm-legend', 'm-tables'].forEach(id => { $(id).innerHTML = ''; });
    $('m-status').textContent = '';
    $('m-clear-hl').hidden = true;
    hint();
  };

  // "src/main/js/apps" -> "apps"; when two nodes share the last name one more folder is kept
  const short = n => n.short || n.label;
  function shortNames(nodes) {
    const tail = (n, k) => n.label.split('/').slice(-k).join('/');
    for (const n of nodes) n.short = n.own ? t('own_files') : tail(n, 1);
    for (let k = 2; k <= 4; k++) {
      const count = new Map();
      nodes.forEach(n => count.set(n.short, (count.get(n.short) || 0) + 1));
      const dup = nodes.filter(n => !n.own && count.get(n.short) > 1);
      if (!dup.length) break;
      dup.forEach(n => { n.short = tail(n, k); });
    }
  }
  // cohesion: one hue, light -> dark; a file is neutral (its links are all "out")
  const fill = n => n.file ? 'color-mix(in oklab, var(--accent) 55%, var(--panel))'
    : n.cohesion == null ? 'var(--dim)'
    : `color-mix(in oklab, var(--z-evolution) ${Math.round(18 + 82 * n.cohesion)}%, var(--panel))`;

  // ── layout: Fruchterman–Reingold with gravity and collision, deterministic start ──
  function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }

  function layout(nodes, edges) {
    const linked = new Set(edges.flatMap(e => [e.source, e.target]));
    const net = nodes.filter(d => linked.has(d.id)), lone = nodes.filter(d => !linked.has(d.id));
    const band = lone.length ? 34 + 34 * Math.ceil(lone.length / 22) : 0;
    const AH = H - band, n = net.length;
    const k = Math.sqrt((W * AH) / Math.max(n, 1)) * 0.75;
    net.forEach(d => {
      const a = (hash(d.id) % 6283) / 1000, r = 60 + (hash(d.id + '#') % 220);
      d.x = W / 2 + r * Math.cos(a); d.y = AH / 2 + r * Math.sin(a) * 0.7;
    });
    const idx = new Map(net.map((d, i) => [d.id, i]));
    const E = edges.map(e => [idx.get(e.source), idx.get(e.target)]);
    let temp = W / 10;
    for (let it = 0; it < 500; it++) {
      const dx = new Float64Array(n), dy = new Float64Array(n);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        let x = net[i].x - net[j].x, y = net[i].y - net[j].y;
        const d = Math.hypot(x, y) || 0.01;
        let f = (k * k) / d;
        const min = net[i].r + net[j].r + 18;
        if (d < min) f += (min - d) * 6;
        x /= d; y /= d;
        dx[i] += x * f; dy[i] += y * f; dx[j] -= x * f; dy[j] -= y * f;
      }
      for (const [a, b] of E) {
        let x = net[a].x - net[b].x, y = net[a].y - net[b].y;
        const d = Math.hypot(x, y) || 0.01, f = (d * d) / k * 0.35;
        x /= d; y /= d;
        dx[a] -= x * f; dy[a] -= y * f; dx[b] += x * f; dy[b] += y * f;
      }
      for (let i = 0; i < n; i++) {
        dx[i] += (W / 2 - net[i].x) * 0.06;
        dy[i] += (AH / 2 - net[i].y) * 0.09;
        const d = Math.hypot(dx[i], dy[i]) || 1, s = Math.min(d, temp) / d;
        net[i].x += dx[i] * s; net[i].y += dy[i] * s;
      }
      temp = Math.max(0.5, temp * 0.985);
    }
    if (n) {
      const xs = net.map(d => d.x), ys = net.map(d => d.y);
      const pad = 50, padX = 110, x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const s = Math.min((W - 2 * padX) / Math.max(x1 - x0, 1), (AH - 2 * pad) / Math.max(y1 - y0, 1), 1.4);
      net.forEach(d => { d.x = W / 2 + (d.x - (x0 + x1) / 2) * s; d.y = AH / 2 + (d.y - (y0 + y1) / 2) * s; });
    }
    lone.sort((a, b) => (b.files - a.files) || (b.defines - a.defines)).forEach((d, i) => {
      const per = 22, row = Math.floor(i / per), col = i % per;
      d.x = 40 + col * ((W - 80) / (per - 1)); d.y = AH + 30 + row * 34;
      d.r = Math.min(d.r, 10);
    });
    return { band, AH };
  }

  function pickLabels(nodes) {
    const boxes = [];
    for (const n of [...nodes].sort((a, b) => (b.hl - a.hl) || (b.files - a.files) || (b.defines - a.defines))) {
      const w = short(n).length * 6.4 + 6, x = n.x - w / 2, y = n.y + n.r + 3;
      const hit = boxes.some(b => x < b.x + b.w && b.x < x + w && y < b.y + 14 && b.y < y + 14) ||
        nodes.some(m => m !== n && Math.hypot(m.x - n.x, m.y - (y + 7)) < m.r + 4);
      n.lab.classList.toggle('minor', hit);
      if (!hit) boxes.push({ x, y, w });
    }
  }

  function el(name, attrs, parent) {
    const e = document.createElementNS(SVGNS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }

  function render() {
    const { res, nodes, edges } = state;
    const box = $('m-chart');
    box.innerHTML = '';
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', class: 'map-svg',
      'aria-label': t('map_aria', { p: prefix || t('map_top'), n: nodes.length, e: edges.length }) }, box);
    const vp = el('g', {}, svg);
    const gE = el('g', {}, vp), gN = el('g', {}, vp), gL = el('g', { class: 'labels' }, vp);
    const maxE = Math.max(1, ...edges.map(e => e.weight));
    const byId = new Map(nodes.map(n => [n.id, n]));
    edges.forEach(e => {
      e.a = byId.get(e.source); e.b = byId.get(e.target);
      e.el = el('line', { class: 'edge', 'stroke-width': (1 + 5 * Math.sqrt(e.weight / maxE)).toFixed(2) }, gE);
    });
    edges.forEach(e => { e.hit = el('line', { class: 'edge-hit' }, gE); });
    nodes.forEach(n => {
      n.g = el('g', { class: 'node' + (n.drill ? ' drill' : '') + (n.file ? ' file' : '') + (n.hl ? ' hl' : ''), tabindex: 0 }, gN);
      if (n.file) {
        el('rect', { x: -n.r, y: -n.r, width: 2 * n.r, height: 2 * n.r, rx: 3, fill: fill(n), class: 'dot' }, n.g);
      } else {
        if (n.drill) el('circle', { r: n.r + 4, class: 'ring' }, n.g);
        el('circle', { r: n.r, fill: fill(n), class: 'dot' }, n.g);
      }
      if (n.hl) { const b = el('text', { class: 'badge-hl', 'text-anchor': 'middle', y: 4 }, n.g); b.textContent = n.hl; }
      n.lab = el('text', { class: 'lab', 'text-anchor': 'middle' }, gL);
      n.lab.textContent = short(n);
    });
    const place = () => {
      edges.forEach(e => {
        for (const l of [e.el, e.hit]) {
          l.setAttribute('x1', e.a.x); l.setAttribute('y1', e.a.y); l.setAttribute('x2', e.b.x); l.setAttribute('y2', e.b.y);
        }
      });
      nodes.forEach(n => {
        n.g.setAttribute('transform', `translate(${n.x},${n.y})`);
        n.lab.setAttribute('x', n.x); n.lab.setAttribute('y', n.y + n.r + 13);
      });
    };
    place();
    pickLabels(nodes);
    if (state.band) {
      const bt = el('text', { x: 40, y: state.AH + 8, class: 'band' }, gE);
      bt.textContent = t('no_link_band');
      el('line', { x1: 20, x2: W - 20, y1: state.AH - 4, y2: state.AH - 4, class: 'band-line' }, gE);
    }

    const nbr = new Map(nodes.map(n => [n.id, new Set()]));
    edges.forEach(e => { nbr.get(e.source).add(e.target); nbr.get(e.target).add(e.source); });
    const tip = document.createElement('div');
    tip.className = 'tip'; tip.hidden = true; box.appendChild(tip);
    const focus = n => {
      svg.classList.toggle('focus', !!n);
      nodes.forEach(m => { const on = n && (m === n || nbr.get(n.id).has(m.id)); m.g.classList.toggle('on', !!on); m.lab.classList.toggle('on', !!on); });
      edges.forEach(e => e.el.classList.toggle('on', !!n && (e.a === n || e.b === n)));
    };
    const focusEdge = e => {
      svg.classList.toggle('focus', !!e);
      nodes.forEach(m => { const on = e && (m === e.a || m === e.b); m.g.classList.toggle('on', !!on); m.lab.classList.toggle('on', !!on); });
      edges.forEach(x => x.el.classList.toggle('on', x === e));
    };
    const showTip = (ev, html, wmax) => {
      const bb = box.getBoundingClientRect();
      tip.innerHTML = html;
      tip.style.left = `${Math.min(ev.clientX - bb.left + 14, bb.width - wmax)}px`;
      tip.style.top = `${ev.clientY - bb.top + 14}px`;
      tip.hidden = false;
    };

    let view = { x: 0, y: 0, w: W, h: H };
    const setView = () => svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
    const toSvg = (cx, cy) => {
      const bb = svg.getBoundingClientRect();
      return [view.x + (cx - bb.left) / bb.width * view.w, view.y + (cy - bb.top) / bb.height * view.h];
    };
    svg.addEventListener('wheel', ev => {
      ev.preventDefault();
      const [px, py] = toSvg(ev.clientX, ev.clientY), f = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
      const w = Math.min(W * 3, Math.max(W / 8, view.w * f)), h = w * H / W;
      view = { x: px - (px - view.x) * w / view.w, y: py - (py - view.y) * h / view.h, w, h };
      setView();
    }, { passive: false });
    let drag = null;
    svg.addEventListener('pointerdown', ev => {
      const g = ev.target.closest('.node');
      const n = g && nodes.find(m => m.g === g);
      const h = !n && ev.target.closest('.edge-hit');
      const e = h && edges.find(x => x.hit === h);
      drag = { n, e, sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y, moved: false };
      svg.setPointerCapture(ev.pointerId);
    });
    svg.addEventListener('pointermove', ev => {
      if (!drag) return;
      const bb = svg.getBoundingClientRect();
      if (Math.abs(ev.clientX - drag.sx) + Math.abs(ev.clientY - drag.sy) > 3) drag.moved = true;
      if (!drag.moved) return;
      if (drag.n) { const [x, y] = toSvg(ev.clientX, ev.clientY); drag.n.x = x; drag.n.y = y; place(); }
      else {
        tip.hidden = true;
        view.x = drag.vx - (ev.clientX - drag.sx) / bb.width * view.w;
        view.y = drag.vy - (ev.clientY - drag.sy) / bb.height * view.h;
        setView();
      }
    });
    svg.addEventListener('pointerup', () => {
      const d = drag; drag = null;
      if (d && d.n && d.moved) pickLabels(nodes);
      if (d && d.n && !d.moved) {
        if (d.n.file) showFile(d.n.id);
        else if (d.n.drill) runMap(d.n.id);
        else { state.pinned = true; side(d.n, nbr); }
      } else if (d && d.e && !d.moved) showEdge(d.e);
      else if (d && !d.moved) { state.pinned = false; hint(); }
    });

    edges.forEach(e => {
      e.hit.addEventListener('mouseenter', () => { if (!drag) focusEdge(e); });
      e.hit.addEventListener('mousemove', ev => { if (!drag) showTip(ev, edgeTip(e), 270); });
      e.hit.addEventListener('mouseleave', () => { tip.hidden = true; focusEdge(null); });
    });
    nodes.forEach(n => {
      n.g.addEventListener('mouseenter', () => { if (drag) return; focus(n); if (!state.pinned) side(n, nbr); });
      n.g.addEventListener('mousemove', ev => showTip(ev, nodeTip(n), 240));
      n.g.addEventListener('mouseleave', () => { tip.hidden = true; focus(null); });
      n.g.addEventListener('keydown', ev => { if (ev.key === 'Enter') { if (n.file) showFile(n.id); else if (n.drill) runMap(n.id); } });
    });
  }

  function nodeTip(n) {
    return `<b>${esc(n.id)}</b><div>` + (n.file ? esc(t('n_defines', { n: n.defines }))
        : esc(t('n_files_defines', { f: n.files.toLocaleString(), d: n.defines.toLocaleString() }))) + '</div>' +
      (n.cohesion != null && !n.file ? `<div>${esc(t('cohesion_x', { x: pct(n.cohesion) }))} <span class="dim">${esc(t('links_in_out', { i: n.links_in, o: n.links_out }))}</span></div>` : '') +
      (n.file ? `<div>${esc(t('links_out_n', { n: n.links_out }))}</div>` : '') +
      (n.hl ? `<div><b>${esc(t('hl_n', { n: n.hl }))}</b></div>` : '') +
      `<div class="dim">${esc(t(n.file ? 'click_file' : n.drill ? 'click_open_map' : 'click_details'))}</div>`;
  }

  function edgeTip(e) {
    const A = esc(short(e.a)), B = esc(short(e.b));
    return `<b>${A} ↔ ${B}</b>
      <div>${t('et_way', { a: A, b: B, n: e.ab })}</div><div>${t('et_way', { a: B, b: A, n: e.ba })}</div>
      <div class="dim">${esc(t('et_names', { n: e.names }))} · ${esc(t('click_details'))}</div>`;
  }

  function side(n, nbr) {
    const { edges } = state;
    const links = edges.filter(e => e.source === n.id || e.target === n.id)
      .map(e => ({ other: e.source === n.id ? e.target : e.source, out: e.source === n.id ? e.ab : e.ba,
                   inn: e.source === n.id ? e.ba : e.ab, ...e })).sort((a, b) => b.weight - a.weight);
    $('m-side').innerHTML = `<h3>${esc(short(n))}</h3><div class="dim mono">${esc(n.id)}</div>
      <div class="kpis"><span><b>${n.files.toLocaleString()}</b> ${esc(t('u_files'))}</span><span><b>${n.defines.toLocaleString()}</b> ${esc(t('u_defines'))}</span>
        ${n.cohesion != null ? `<span>${esc(t('k_cohesion'))} <b>${pct(n.cohesion)}</b></span>` : ''}</div>
      <div class="row">${n.drill ? `<button class="small" data-open="${esc(n.id)}">${esc(t('open_its_map'))}</button>` : ''}</div>
      <h3>${esc(t('links_n', { n: links.length }))}</h3>
      ${links.length ? `<table class="h"><tr><th>${esc(t('th_with'))}</th><th title="${esc(t('th_out_title'))}">→</th><th title="${esc(t('th_in_title'))}">←</th></tr>${links.map(l =>
        `<tr><td><a class="ent" data-edge="${esc(l.source)}|${esc(l.target)}">${esc(state.byId.get(l.other) ? short(state.byId.get(l.other)) : l.other)}</a></td>
         <td>${l.out}</td><td>${l.inn}</td></tr>`).join('')}</table>` : `<p class="dim">${esc(t('no_link'))}</p>`}`;
    $('m-side').querySelectorAll('[data-open]').forEach(b => b.onclick = () => runMap(b.dataset.open));
    $('m-side').querySelectorAll('[data-edge]').forEach(a => a.onclick = () => {
      const [x, y] = a.dataset.edge.split('|');
      const e = state.edges.find(z => z.source === x && z.target === y);
      if (e) showEdge(e);
    });
  }

  function hint() {
    if (state) { state.edge = null; state.file = null; }
    $('m-side').innerHTML = `<p class="dim">${esc(t('m_hint'))}</p>`;
  }

  // ── a link in detail ──
  async function showEdge(e) {
    const p = mapPath();
    state.pinned = true;
    $('m-side').innerHTML = `<h3>${esc(short(e.a))} ↔ ${esc(short(e.b))}</h3><p class="dim">${esc(t('reading'))}</p>`;
    try {
      const d = await api('/api/edge', { map: p, prefix: state.res.prefix, a: e.source, b: e.target, kinds: kinds() });
      if (p !== mapPath() || !state.pinned) return;
      state.edge = { d, e }; state.file = null;
      drawEdge();
    } catch (err) { $('m-side').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  }

  function drawEdge() {
    const { d, e } = state.edge;
    const A = short(e.a), B = short(e.b);
    const way = (w, x, y) => `<h4>${esc(t('e_uses', { a: x, b: y }))} <span class="dim">(${w.links})</span></h4>
      <div>${Object.entries(w.kinds).map(([k, n]) => `<span class="kchip ${esc(k)}">${esc(k)} ${n}</span>`).join('')}</div>
      ${w.names.length ? `<div class="terms">${w.names.map(n => `<span class="chip" title="${esc(t('e_name_tip', { f: n.files, where: n.defined_in.join(', ') }))}" onclick="pathsFor(${esc(JSON.stringify(n.name))}, 'trace')">${esc(n.name)} <span class="dim">${n.files}</span></span>`).join('')}</div>` : `<p class="dim">${esc(t('none'))}</p>`}
      ${w.pairs.length ? `<table class="h pairs">${w.pairs.map(q => `<tr><td>${fileLink(q.from)}</td><td>→</td><td>${fileLink(q.to)}</td><td>${q.names}</td></tr>`).join('')}</table>` : ''}`;
    $('m-side').innerHTML = `<h3>${esc(A)} ↔ ${esc(B)}</h3><div class="dim mono">${esc(d.a)}<br>${esc(d.b)}</div>
      <div class="kpis"><span><b>${d.ab.links + d.ba.links}</b> ${esc(t('u_file_links'))}</span><span>${esc(t('e_sizes', { a: d.a_files, b: d.b_files }))}</span></div>
      ${way(d.ab, A, B)}${way(d.ba, B, A)}
      <p class="dim">${esc(t('e_note'))}</p>
      <div class="row"><button class="small" id="m-unpin">${esc(t('back'))}</button></div>`;
    $('m-unpin').onclick = () => { state.pinned = false; hint(); };
  }

  // ── one file ──
  async function showFile(f) {
    const p = mapPath();
    if (!state) return;
    state.pinned = true;
    $('m-side').innerHTML = `<h3>${esc(f.split('/').pop())}</h3><p class="dim">${esc(t('reading'))}</p>`;
    try {
      const d = await api('/api/file', { map: p, file: f, kinds: kinds() });
      if (p !== mapPath() || !state.pinned) return;
      state.file = d; state.edge = null;
      drawFile();
    } catch (err) { $('m-side').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  }
  window.showFile = showFile;

  function drawFile() {
    const d = state.file;
    const rows = list => `<ul class="tree">${list.map(r => `<li>${fileLink(r.file)} ${kchips(r.kinds)} <span class="kinds">${esc(r.names.join(', '))}</span></li>`).join('')}</ul>`;
    $('m-side').innerHTML = `<h3>${esc(d.file.split('/').pop())}</h3><div class="dim mono">${esc(d.file)}</div>
      <div class="row"><button class="small" onclick="pathsFor(${esc(JSON.stringify(d.file))}, 'trace')">${esc(t('btn_trace'))}</button>
        <button class="small" onclick="pathsFor(${esc(JSON.stringify(d.file))}, 'deps')">${esc(t('btn_deps'))}</button></div>
      <h4>${esc(t('f_defines', { n: d.defines.length }))}</h4>
      ${d.defines.length ? `<div class="terms">${d.defines.slice(0, 80).map(x => `<span class="chip" title="${esc(t('line_n', { n: x.line }))}" onclick="pathsFor(${esc(JSON.stringify(x.name))}, 'trace')">${esc(x.name)} <span class="dim">${x.line}</span></span>`).join('')}</div>` : `<p class="dim">${esc(t('none'))}</p>`}
      <h4>${esc(t('f_uses', { n: d.uses_total }))}</h4>${d.uses.length ? rows(d.uses) : `<p class="dim">${esc(t('none'))}</p>`}
      <h4>${esc(t('f_used_by', { n: d.used_by_total }))}</h4>${d.used_by.length ? rows(d.used_by) : `<p class="dim">${esc(t('none'))}</p>`}
      <div class="row"><button class="small" id="m-unpin">${esc(t('back'))}</button></div>`;
    $('m-unpin').onclick = () => { state.pinned = false; hint(); };
  }

  // a file named anywhere in the UI: open the map at its folder and show its card
  window.openFile = f => {
    showTab('map');
    const parent = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
    runMap(parent, '', f);
  };

  window.showOnMap = files => {
    highlight = files;
    showTab('map');
    runMap('');
  };

  function crumbs(res) {
    const m = maps.find(x => x.map === mapPath());
    const parts = [`<a class="ent" data-p="">${esc(m ? m.name : '/')}</a>`];
    res.crumbs.forEach(c => parts.push(`<a class="ent" data-p="${esc(c)}">${esc(c.split('/').pop())}</a>`));
    $('m-crumbs').innerHTML = parts.join(' <span class="dim">›</span> ');
    $('m-crumbs').querySelectorAll('a').forEach(a => a.onclick = () => runMap(a.dataset.p));
  }

  function legend(res) {
    const ring = `<span><svg width="18" height="18"><circle cx="9" cy="9" r="5" fill="var(--dim)"/><circle cx="9" cy="9" r="8" class="ring"/></svg>${esc(t('lg_folder'))}</span>`;
    const sq = `<span><svg width="14" height="14"><rect x="2" y="2" width="10" height="10" rx="2" fill="color-mix(in oklab, var(--accent) 55%, var(--panel))"/></svg>${esc(t('lg_file'))}</span>`;
    const coh = `<span><span class="sw" style="background:color-mix(in oklab, var(--z-evolution) 18%, var(--panel))"></span>…<span class="sw" style="background:var(--z-evolution)"></span>${esc(t('lg_cohesion'))}</span>`;
    const line = `<span><svg width="26" height="10"><line x1="0" y1="5" x2="26" y2="5" class="edge" stroke-width="3"/></svg>${esc(t('lg_link', { k: res.kinds.join(', ') }))}</span>`;
    const hl = res.highlighted ? `<span><svg width="18" height="18"><circle cx="9" cy="9" r="6" fill="var(--dim)" stroke="var(--z-stagnation)" stroke-width="3"/></svg>${esc(t('lg_hl'))}</span>` : '';
    $('m-legend').innerHTML = coh + line + ring + sq + hl + `<span>${esc(t('lg_size'))}</span>`;
  }

  function tables(res) {
    $('m-tables').innerHTML = `<details><summary class="dim">${esc(t('tbl_summary', { n: res.nodes.length, e: res.edges.length }))}</summary>
      <table class="h"><tr><th>${esc(t('th_node'))}</th><th>${esc(t('u_files'))}</th><th>${esc(t('u_defines'))}</th><th>${esc(t('k_cohesion'))}</th></tr>
      ${[...res.nodes].sort((a, b) => b.files - a.files).map(n => `<tr><td>${esc(n.id)}</td><td>${n.files}</td><td>${n.defines}</td>
        <td>${n.cohesion == null ? '' : pct(n.cohesion)}</td></tr>`).join('')}</table>
      <table class="h"><tr><th>A</th><th>B</th><th>A → B</th><th>B → A</th><th>${esc(t('th_names'))}</th></tr>
      ${[...res.edges].sort((a, b) => b.weight - a.weight).map(e => `<tr><td>${esc(e.source)}</td><td>${esc(e.target)}</td>
        <td>${e.ab}</td><td>${e.ba}</td><td>${e.names}</td></tr>`).join('')}</table></details>`;
  }

  function status() {
    const r = state.res;
    $('m-status').textContent = t('map_status', { ms: state.ms, f: r.files.toLocaleString(), n: r.nodes.length, e: r.edges.length }) +
      (r.highlighted ? ' · ' + t('hl_status', { n: r.highlighted }) : '');
  }

  async function runMap(pre, edge, file) {
    if (!mapPath()) { $('m-status').textContent = t('choose_map_first'); return; }
    const p = mapPath();
    $('m-status').textContent = t('computing');
    try {
      const t0 = performance.now();
      const res = await api('/api/layer', { map: p, prefix: pre ?? prefix, kinds: kinds(),
        min_links: +$('m-min').value || 1, per_node: +$('m-per').value || 6, highlight });
      if (p !== mapPath()) return;
      prefix = res.prefix;
      const u = new URL(location.href);
      u.searchParams.set('tab', 'map');
      if (prefix) u.searchParams.set('prefix', prefix); else u.searchParams.delete('prefix');
      history.replaceState(null, '', u);
      crumbs(res); legend(res); tables(res);
      $('m-clear-hl').hidden = !highlight.length;
      if (!res.nodes.length) { $('m-chart').innerHTML = `<p class="dim">${esc(t('map_empty'))}</p>`; state = null; return; }
      const maxF = Math.max(1, ...res.nodes.filter(n => !n.file).map(n => n.files));
      const maxD = Math.max(1, ...res.nodes.filter(n => n.file).map(n => n.defines));
      const nodes = res.nodes.map(n => ({ ...n, r: n.file ? 5 + 9 * Math.sqrt(n.defines / maxD) : 6 + 25 * Math.sqrt(n.files / maxF) }));
      const edges = res.edges.map(e => ({ ...e }));
      shortNames(nodes);
      const { band, AH } = layout(nodes, edges);
      state = { res, nodes, edges, band, AH, byId: new Map(nodes.map(n => [n.id, n])), ms: Math.round(performance.now() - t0) };
      render();
      status();
      hint();
      const ed = edge && state.edges.find(z => [z.source + '|' + z.target, z.target + '|' + z.source].includes(edge));
      if (ed) showEdge(ed);
      if (file) showFile(file);
    } catch (e) {
      if (p === mapPath()) $('m-status').innerHTML = errHtml(e);
    }
  }
  window.runMap = runMap;

  // a new language: redraw from what is in hand — layout and positions stay
  langHooks.push(() => {
    if (!state) { hint(); return; }
    shortNames(state.nodes);
    legend(state.res); tables(state.res); render(); status();
    if (state.edge) drawEdge(); else if (state.file) drawFile(); else hint();
  });

  $('m-go').onclick = () => runMap();
  $('m-clear-hl').onclick = () => { highlight = []; runMap(); };
})();
