/* Application UI: routing, upload flow, dashboard, workspace panels. */
(function (g) {
  'use strict';
  const DT = g.DT;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const f2 = (n) => DT.fmt(n, 2);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const MODE_LABEL = { orbit: 'Aerial', top: 'Top-down', first: 'First-person', third: 'Third-person' };

  const S = {
    page: 'landing', project: null, draft: false, dirty: false, viewer: null, sel: null, isolated: null, hidden: new Set(),
    dash: { pid: null, q: '', cat: '' }, tabL: 'cats', tabR: 'inspect', listQ: '', listCat: '',
    up: { src: null, w: 0, h: 0, name: '', meta: null }, saveT: null, opts: { est: false, ceil: false, overlay: false },
  };
  DT.S = S;
  DT.debug = { open: (p, o) => openProject(p, o) };

  /* ---------- helpers ---------- */
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), ms || 2600);
  }
  function openModal(html, mount) {
    const r = $('#modalRoot'); r.innerHTML = '<div class="modal" role="dialog" aria-modal="true">' + html + '</div>'; r.hidden = false;
    if (mount) mount(r.firstChild);
  }
  function closeModal() { const r = $('#modalRoot'); r.hidden = true; r.innerHTML = ''; }
  function promptModal(title, label, value, cb, okText) {
    openModal('<h2>' + esc(title) + '</h2><label>' + esc(label) + '<input id="pmIn" type="text" value="' + esc(value) + '"></label><div class="foot"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>' + (okText || 'Save') + '</button></div>', (m) => {
      const inp = $('#pmIn', m); inp.focus(); inp.select();
      const ok = () => { const v = inp.value.trim(); if (v) { closeModal(); cb(v); } };
      $('[data-ok]', m).onclick = ok; $('[data-x]', m).onclick = closeModal;
      inp.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
    });
  }
  function confirmModal(title, text, cb, okText) {
    openModal('<h2>' + esc(title) + '</h2><p class="muted">' + esc(text) + '</p><div class="foot"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>' + (okText || 'Confirm') + '</button></div>', (m) => {
      $('[data-ok]', m).onclick = () => { closeModal(); cb(); }; $('[data-x]', m).onclick = closeModal;
    });
  }
  const catOf = (p, id) => p.cats.find((c) => c.id === id) || p.cats.find((c) => c.id === 'unclassified') || { name: id, color: '#888', single: id };
  const isReal = (o) => o.type === 'box' || o.type === 'zone';
  const envLabel = (e) => (DT.ENVS[e] || DT.ENVS.generic).label;
  const dimStr = (o) => f2(o.w) + ' × ' + f2(o.d) + ' × ' + f2(o.h) + ' m';
  function floorBox(p) {
    const { gw, gh, cellM } = p.grid; let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
    p.floor.forEach((r) => { x0 = Math.min(x0, r[0]); z0 = Math.min(z0, r[1]); x1 = Math.max(x1, r[2] + 1); z1 = Math.max(z1, r[3] + 1); });
    if (x0 > x1) { x0 = 0; z0 = 0; x1 = gw; z1 = gh; }
    return { x0: (x0 - gw / 2) * cellM, x1: (x1 - gw / 2) * cellM, z0: (z0 - gh / 2) * cellM, z1: (z1 - gh / 2) * cellM };
  }
  function floorArea(p) { const c2 = p.grid.cellM * p.grid.cellM; return p.floor.reduce((a, r) => a + (r[2] - r[0] + 1) * (r[3] - r[1] + 1), 0) * c2; }

  /* ---------- routing ---------- */
  const PAGES = ['landing', 'dashboard', 'upload', 'workspace'];
  function go(page) { if (g.location.hash !== '#' + page) g.history.pushState(null, '', '#' + page); show(page); }
  function show(page) {
    if (!PAGES.includes(page)) page = 'landing';
    if (page === 'workspace' && !S.project) { toast('Open or generate a project first.'); page = DT.store.all().length ? 'dashboard' : 'upload'; if (g.location.hash !== '#' + page) g.history.replaceState(null, '', '#' + page); }
    if (S.page === 'workspace' && page !== 'workspace') { flushSave(); if (S.viewer) S.viewer.stop(); }
    S.page = page;
    $$('.page').forEach((p) => p.classList.toggle('on', p.id === 'page-' + page));
    $$('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.go === page));
    $('#saveChip').hidden = page !== 'workspace';
    if (page === 'dashboard') renderDashboard();
    if (page === 'workspace') { ensureViewer(); if (S.viewer) { S.viewer.start(); requestAnimationFrame(() => S.viewer.resize()); } }
  }
  g.addEventListener('hashchange', () => show(g.location.hash.slice(1)));
  g.addEventListener('popstate', () => show(g.location.hash.slice(1)));
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) { e.preventDefault(); go(b.dataset.go); } });

  /* ---------- landing ---------- */
  function isoArt() {
    const s = 20, ox = 260, oy = 70;
    const P = (x, y, z) => [(ox + (x - y) * s * 0.866).toFixed(1), (oy + (x + y) * s * 0.5 - z * s).toFixed(1)];
    const poly = (pts, fill, op) => '<polygon points="' + pts.map((p) => p.join(',')).join(' ') + '" fill="' + fill + '"' + (op ? ' fill-opacity="' + op + '"' : '') + ' stroke="rgba(255,255,255,.16)"/>';
    const box = (x, y, w, d, h, c) => poly([P(x, y, h), P(x + w, y, h), P(x + w, y + d, h), P(x, y + d, h)], c)
      + poly([P(x, y + d, 0), P(x + w, y + d, 0), P(x + w, y + d, h), P(x, y + d, h)], c) + poly([P(x, y + d, 0), P(x + w, y + d, 0), P(x + w, y + d, h), P(x, y + d, h)], '#000', 0.28)
      + poly([P(x + w, y, 0), P(x + w, y + d, 0), P(x + w, y + d, h), P(x + w, y, h)], c) + poly([P(x + w, y, 0), P(x + w, y + d, 0), P(x + w, y + d, h), P(x + w, y, h)], '#000', 0.5);
    const items = [];
    const add = (x, y, w, d, h, c) => items.push({ k: x + y, svg: box(x, y, w, d, h, c) });
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) add(1 + c * 2.6, 1.6 + r * 1.6, 2.2, 1, 1.1, '#3b82f6');
    for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) add(9 + c * 0.9, 1.4 + r * 0.9, 0.7, 0.7, 0.7, '#22c55e');
    add(9, 4.6, 1.2, 1.2, 0.7, '#eab308'); add(10.6, 4.6, 1.2, 1.2, 0.7, '#eab308');
    add(1.2, 5.4, 2.2, 1.4, 1.5, '#f97316'); add(4, 5.4, 2.2, 1.4, 1.5, '#f97316');
    add(7, 5.6, 2, 1.8, 0.05, '#a855f7'); add(10, 0.3, 1.8, 0.9, 0.06, '#ef4444');
    items.sort((a, b) => a.k - b.k);
    return '<svg viewBox="0 0 520 330" role="img" aria-label="Isometric warehouse model"><defs><linearGradient id="fg" x1="0" x2="1"><stop offset="0" stop-color="#16233b"/><stop offset="1" stop-color="#1b2d4d"/></linearGradient></defs>'
      + poly([P(0, 0, 0), P(12.4, 0, 0), P(12.4, 8, 0), P(0, 8, 0)], 'url(#fg)')
      + box(0, 0, 12.4, 0.2, 1.7, '#475569') + box(0, 0, 0.2, 8, 1.7, '#475569')
      + '<g class="fl">' + items.map((i) => i.svg).join('') + '</g></svg>';
  }
  const FEATURES = [
    ['Image → 3D', 'Floor plans become extruded walls, rooms, doors and objects; photos become an honest, labelled estimate.'],
    ['Walk it, fly it', 'First-person, third-person, aerial and top-down cameras with real collision against walls and objects.'],
    ['Every object is selectable', 'Click for a unique ID, category, dimensions, position, section and source, then edit or verify them.'],
    ['Category colour coding', 'Consistent colours per category, a live legend, and show / hide / solo filters. Customise per environment.'],
    ['Sections & isolation', 'Cut away to one room or warehouse section, or isolate a single object on a turntable.'],
    ['Projects & inventory', 'Save projects and camera views, browse an object inventory, and see only statistics that were actually identified.'],
  ];

  /* ---------- upload ---------- */
  function initUpload() {
    $('#optEnv').innerHTML = '<option value="auto">Auto-detect from the image</option>' + Object.keys(DT.ENVS).map((k) => '<option value="' + k + '">' + esc(DT.ENVS[k].label) + '</option>').join('');
    const drop = $('#drop'), file = $('#file');
    file.addEventListener('change', () => file.files[0] && readFile(file.files[0]));
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) readFile(f); });
    $$('[data-sample]').forEach((b) => (b.onclick = () => useSample(b.dataset.sample)));
    $('#btnGenerate').onclick = generate;
    $('#optEnv').onchange = () => { const e = DT.ENVS[$('#optEnv').value]; $('#optWidth').placeholder = e ? 'optional (assumed ' + e.widthM + ')' : 'optional, but recommended'; $('#optHeight').placeholder = e ? 'default ' + e.wallH : 'default for the detected type'; };
    $('#optEnv').onchange();
    // analysis engine: Claude through the local server when it is running, otherwise the offline analyser
    const syncGen = () => {
      const claude = $('#optEngine').value === 'claude' && S.ai;
      $('#btnGenerate').disabled = !S.up.src && !(claude && $('#optDesc').value.trim());
      $('#engineHint').innerHTML = S.ai
        ? (claude ? 'Claude (' + esc(S.aiModel) + ') extracts walls, doors, windows, rooms and identified objects from any image, or designs a layout from your description. Input is sent to the Claude API through your TwinForge server and takes about a minute.'
          : 'The offline analyser runs in your browser with classical computer vision. It needs an image and recognises fewer object types.')
        : S.aiState === 'nocreds' ? 'The server is running, but Claude is not available: ' + esc(S.aiError || 'no credentials').replace(/`([^`]+)`/g, '<code>$1</code>') + ' Then reload this page. Using the offline analyser for now.'
          : 'Claude AI needs the TwinForge server: run <code>npm start</code> and open <code>http://localhost:3000</code>. Using the offline analyser for now.';
    };
    $('#optDesc').addEventListener('input', syncGen);
    $('#optEngine').onchange = syncGen;
    S.ai = false;
    DT.api.health().then((h) => {
      S.ai = !!(h && h.ai); S.aiModel = h && h.model; S.aiError = h && h.error; S.aiState = h ? (h.ai ? 'ok' : 'nocreds') : 'noserver';
      const sel = $('#optEngine');
      sel.options[0].disabled = !S.ai;
      if (!S.ai) sel.value = 'local';
      syncGen();
    });
  }
  function loadScript(src) { return new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = () => rej(new Error('could not load ' + src)); document.head.appendChild(sc); }); }
  async function readPdf(f) {
    try {
      toast('Reading the PDF…', 2500);
      if (!g.pdfjsLib) {
        await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js');
        await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js'); // runs in-page, no separate worker needed
      }
      const buf = await f.arrayBuffer();
      const doc = await g.pdfjsLib.getDocument({ data: buf, disableWorker: true }).promise;
      const page = await doc.getPage(1), vp0 = page.getViewport({ scale: 1 }), sc = Math.min(4, 2200 / Math.max(vp0.width, vp0.height)), vp = page.getViewport({ scale: sc });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: x, viewport: vp }).promise;
      setSource(c, c.width, c.height, f.name.replace(/\.[^.]+$/, ''), null);
      if (doc.numPages > 1) toast('The PDF has ' + doc.numPages + ' pages; page 1 was used.', 4500);
    } catch (err) { console.error(err); toast('That PDF could not be read (' + (err && err.message ? err.message : 'unknown error') + '). Try exporting it as a PNG or JPG.', 6000); }
  }
  function readFile(f) {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (f.type === 'application/pdf' || ext === 'pdf') return readPdf(f);
    if (/heic|heif/.test(f.type) || ext === 'heic' || ext === 'heif') { toast('HEIC photos from iPhones cannot be read by most browsers. Please share or export the photo as JPG and upload that.', 7000); return; }
    if (!/^image\//.test(f.type) && !/^(png|jpe?g|gif|webp|bmp|svg|avif|tiff?)$/.test(ext)) { toast('Please choose an image (PNG, JPG, WebP, SVG…) or a PDF.'); return; }
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        let w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) { w = 1200; h = 900; } // SVGs without a size
        setSource(img, w, h, f.name.replace(/\.[^.]+$/, ''), null);
      };
      img.onerror = () => toast(/tiff?$/.test(ext) ? 'TIFF images cannot be shown by most browsers. Please export it as PNG or JPG.' : 'That image could not be read. Try saving it as PNG or JPG.', 6000);
      img.src = fr.result;
    };
    fr.readAsDataURL(f);
  }
  function useSample(kind, thenGenerate) {
    const s = DT.samples.canvas(kind);
    setSource(s.canvas, s.meta.w, s.meta.h, s.meta.name, s.meta);
    if (thenGenerate) generate();
  }
  function setSource(src, w, h, name, meta) {
    S.up = { src, w, h, name, meta };
    const c = $('#prevCanvas'), k = Math.min(1, 640 / Math.max(w, h));
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(src, 0, 0, c.width, c.height);
    $('#dropEmpty').hidden = true; $('#dropFull').hidden = false; $('#prevName').textContent = name + ' · ' + w + '×' + h + ' px · click to replace';
    $('#btnGenerate').disabled = false;
    $('#optName').value = name;
    if (meta) { $('#optEnv').value = meta.env; $('#optWidth').value = meta.widthM; $('#optKind').value = 'auto'; $('#optHeight').value = ''; $('#optEnv').onchange(); S.fromSample = true; }
    else if (S.fromSample) { $('#optEnv').value = 'auto'; $('#optWidth').value = ''; $('#optHeight').value = ''; $('#optKind').value = 'auto'; $('#optEnv').onchange(); S.fromSample = false; } // settings of a sample must not carry over to your own image
  }
  function grab(maxSide) {
    const { src, w, h } = S.up, k = Math.min(1, maxSide / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(src, 0, 0, c.width, c.height);
    return { canvas: c, data: x.getImageData(0, 0, c.width, c.height) };
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Claude layout API: any image and/or a written description -> walls, openings, rooms, identified objects. */
  async function generateClaude(desc, opts, say) {
    const payload = { text: desc, env: opts.env !== 'auto' ? opts.env : undefined, widthM: opts.widthM || undefined, wallH: opts.wallH || undefined };
    if (opts.kind && opts.kind !== 'auto') payload.text = (desc ? desc + '\n' : '') + 'The uploaded image is a ' + (opts.kind === 'photo' ? 'photograph' : 'floor plan / layout drawing') + '.';
    if (S.up.src) { // send the image at exactly the size Claude processes, so its pixel coordinates map 1:1
      const rs = DT.layout.resizedSize(S.up.w, S.up.h), c = document.createElement('canvas'); c.width = rs[0]; c.height = rs[1];
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(S.up.src, 0, 0, c.width, c.height);
      let url = c.toDataURL('image/png');
      if (url.length > 6.5e6) url = c.toDataURL('image/jpeg', 0.9); // stay well under the API's per-image size limit
      payload.image = url;
    }
    const res = await DT.api.analyze(payload, say);
    const p = res.project;
    p.name = $('#optName').value.trim() || (res.layout && res.layout.title) || S.up.name || 'Untitled project';
    if (S.up.src && p.overlay) p.srcImage = grab(640).canvas.toDataURL('image/jpeg', 0.8); // plan coordinates match the image: allow the floor overlay
    if (res.meta) p.source.usage = { input: res.meta.usage && res.meta.usage.input_tokens, output: res.meta.usage && res.meta.usage.output_tokens, ms: res.meta.ms };
    return p;
  }
  async function generate() {
    const desc = ($('#optDesc').value || '').trim(), useClaude = $('#optEngine').value === 'claude' && S.ai;
    if (!S.up.src && !(useClaude && desc)) { toast(useClaude || !S.ai ? 'Upload an image' + (S.ai ? ' or describe the space' : '') + ' first.' : 'The offline analyser needs an image. Switch the engine to Claude AI to build from a description.'); return; }
    const stages = ['Reading pixels…', 'Classifying input (floor plan or photograph)…', 'Extracting walls, openings and rooms…', 'Segmenting colour-coded objects…', 'Building the 3D scene…'];
    const ov = document.createElement('div'); ov.id = 'overlay';
    ov.innerHTML = '<div class="card box"><h3>Generating 3D model</h3><div class="bar"><i></i></div><div class="muted" id="ovTxt"></div></div>'; document.body.appendChild(ov);
    const step = async (i) => { $('#ovTxt').textContent = stages[i]; $('.bar i', ov).style.width = ((i + 1) / stages.length * 100) + '%'; await wait(140); };
    const opts = { kind: $('#optKind').value, env: $('#optEnv').value, widthM: parseFloat($('#optWidth').value) || null, wallH: parseFloat($('#optHeight').value) || null };
    try {
      if (useClaude) {
        let pct = 4;
        const say = (m) => { const t = $('#ovTxt'); if (t) t.textContent = m; pct = Math.min(95, pct + (95 - pct) * 0.08); const b = $('.bar i', ov); if (b) b.style.width = pct + '%'; };
        say('Sending to Claude…');
        try {
          const p = await generateClaude(desc, opts, say);
          p.id = DT.store.newId(); p.created = Date.now();
          ov.remove();
          if (!p.report.walls && !p.report.objects) toast('Claude found no walls or objects in this input. Try a clearer image or add a description.', 6000);
          openProject(p, { draft: true });
          return;
        } catch (err) {
          console.error(err);
          if (!S.up.src) throw err;
          toast('Claude analysis failed (' + err.message + '). The offline analyser was used instead.', 8000);
        }
      }
      await step(0); const big = grab(800);
      await step(1);
      await step(2); await step(3);
      const res = DT.analysis.run(big.data, opts);
      await step(4);
      const p = res.project;
      p.id = DT.store.newId(); p.created = Date.now();
      p.name = $('#optName').value.trim() || S.up.name || 'Untitled project';
      const small = grab(640);
      if (p.kind === 'floorplan') p.srcImage = small.canvas.toDataURL('image/jpeg', 0.8); else { p.photo.url = small.canvas.toDataURL('image/jpeg', 0.75); p.srcImage = null; }
      if (p.kind === 'photo' && $('#optAI').checked) {
        try { await DT.ai.run(p, small.canvas, (m) => { const t = $('#ovTxt'); if (t) t.textContent = m; }); }
        catch (err) {
          console.error(err);
          p.assumptions.unshift('On-device AI could not run (' + (err && err.message ? err.message : 'unknown error') + '), so the heuristic estimate is shown instead. This needs internet access to jsdelivr.net and huggingface.co and does not work in a sandboxed preview.');
          toast('On-device AI could not load, so a basic estimate was used. See project info for details.', 6000);
        }
      }
      ov.remove();
      if (p.kind === 'floorplan' && p.report.walls === 0 && p.report.objects === 0) toast('Very few features were found. Try a clearer, higher-contrast plan or set the input type manually.', 5000);
      openProject(p, { draft: true });
    } catch (err) { ov.remove(); console.error(err); toast('Generation failed: ' + err.message, 5000); }
  }

  /* ---------- project open / save ---------- */
  function ensureViewer() {
    if (S.viewer) return;
    try {
      S.viewer = DT.createViewer($('#viewport'), { onSelect: onSelect, onHover: onHover, onMode: onMode, onDraw: onDraw });
    } catch (e) {
      console.error(e);
      $('#viewport').innerHTML = '<div class="empty" style="margin:80px auto;max-width:420px">WebGL is not available in this browser, so the 3D view cannot start.</div>';
    }
  }
  function openStored(id, extra) { const p = DT.store.get(id); if (!p) return; openProject(clone(p), Object.assign({ draft: false }, extra || {})); }
  function openProject(p, o) {
    o = o || {};
    S.project = p; S.draft = !!o.draft; S.dirty = false; S.sel = null; S.isolated = null; S.hidden = new Set(); S.tabR = 'inspect'; S.listQ = ''; S.listCat = '';
    S.opts = { est: false, ceil: false, overlay: false };
    go('workspace');
    if (!S.viewer) return;
    S.viewer.load(p);
    $('#hudTitle').textContent = p.name;
    renderAll(); updateChip();
    $$('#tbStyle button').forEach((b) => b.classList.toggle('on', b.dataset.style === 'real'));
    if (g.innerWidth < 900) { $('#leftPanel').classList.add('closed'); $('#rightPanel').classList.add('closed'); }
    if (o.select != null) setTimeout(() => { S.viewer.select(o.select); S.viewer.focusOn(o.select); }, 400);
    if (o.view) setTimeout(() => S.viewer.applyView(o.view), 300);
    if (o.draft) { S.viewer.setMode('orbit', { instant: true }); }
  }
  function capThumb() { try { const t = S.viewer.snapshot(320, 180); if (t) S.project.thumb = t; } catch (e) { /* ignore */ } }
  function saveNow(silent) {
    if (!S.project) return;
    capThumb();
    const r = DT.store.save(S.project);
    S.dirty = false;
    if (r === false) toast('Could not persist to browser storage (kept in memory for this session).', 4500);
    else if (r === 'trimmed') toast('Storage was full: source images were dropped from saved projects to make room.', 4500);
    else if (!silent) toast('Project saved.');
    updateChip();
  }
  function markDirty() {
    S.dirty = true; updateChip();
    if (S.draft) return;
    clearTimeout(S.saveT); S.saveT = setTimeout(() => saveNow(true), 900);
  }
  function flushSave() { if (S.project && S.dirty && !S.draft) { clearTimeout(S.saveT); saveNow(true); } }
  function updateChip() {
    const c = $('#saveChip'); if (!S.project) return;
    c.className = 'chip ' + (S.draft ? 'warn' : S.dirty ? '' : 'ok');
    c.textContent = S.draft ? 'Preview · not saved' : S.dirty ? 'Saving…' : DT.store.isPersistent() ? 'Saved' : 'Saved (this session)';
    renderBanner();
  }
  function renderBanner() {
    const b = $('#draftBanner');
    if (!S.project || !S.draft) { b.hidden = true; return; }
    const p = S.project, r = p.report, d = r.detected;
    let kindTxt = d.forced ? (p.kind === 'floorplan' ? 'Floor plan (you chose this)' : 'Photograph (you chose this)') : (p.kind === 'floorplan' ? 'Floor plan' : 'Photograph') + ' detected (' + Math.round(d.conf * 100) + '% confidence)';
    if (p.from3d) kindTxt = 'Angled 3D view detected (not a top-down plan), so a ' + (p.env === 'warehouse' || p.env === 'factory' ? 'steel-framed warehouse' : 'house') + ' was built from ' + (p.readFromPicture ? 'its outline and the walls, trusses and doors visible in it' : 'its overall shape');
    const found = p.kind === 'floorplan'
      ? r.walls + ' wall segments · ' + r.openings + ' openings · ' + r.rooms + ' sections · ' + r.objects + ' objects'
      : r.ai ? 'depth-based scene · ' + r.objects + ' objects detected by AI' : 'estimated room shell · no objects detected';
    b.hidden = false;
    b.innerHTML = '<div class="tx"><b>Preview.</b> ' + esc(kindTxt) + '. ' + (p.envAuto ? esc(envLabel(p.env)) + ' (auto-detected; change it on the upload page if wrong). ' : '') + esc(found) + '.<small>Heights and any hidden geometry are AI-estimated. Orbit around, then enter when it looks right.</small></div>'
      + '<button class="btn sm" id="bnInfo">See assumptions</button><button class="btn sm danger" id="bnBack">Adjust &amp; regenerate</button><button class="btn primary" id="bnEnter">Enter environment</button>';
    $('#bnInfo').onclick = showInfo;
    $('#bnBack').onclick = () => { S.draft = false; S.project = null; S.viewer.stop(); S.page = 'x'; go('upload'); };
    $('#bnEnter').onclick = () => { S.draft = false; saveNow(true); updateChip(); toast('Saved to My 3D Projects. Use W A S D to walk.'); S.viewer.setMode('first'); };
  }

  /* ---------- viewer callbacks ---------- */
  function onSelect(o) {
    S.sel = o ? o.id : null;
    if (o) { S.tabR = 'inspect'; $('#rightPanel').classList.remove('closed'); }
    renderRight();
  }
  function onHover(o, x, y) {
    const t = $('#hoverTip');
    if (!o) { t.hidden = true; return; }
    t.hidden = false; t.textContent = o.name + ' · ' + catOf(S.project, o.catId).name; t.style.left = x + 14 + 'px'; t.style.top = y + 14 + 'px';
  }
  const HINTS = {
    orbit: 'Drag to rotate · right-drag to pan · scroll to zoom · double-click the floor to walk there · click an object to inspect',
    top: 'Drag to pan · scroll to zoom · right-drag to rotate · click an object to inspect',
    first: 'W A S D or arrows to move · drag to look · scroll to zoom · Shift to run · Esc to deselect',
    third: 'W A S D or arrows to move · drag to orbit the camera · scroll for distance · Shift to run',
  };
  function onMode(m) {
    $$('#tbCam button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    const drawing = !!(S.viewer && S.viewer.state.drawing);
    $('#tbDraw').classList.toggle('on', drawing);
    $('#hudHint').textContent = drawing ? 'Drag on the floor to draw an object · right-drag to pan · Esc to stop' : S.isolated != null ? 'Isolated object view · drag to inspect from any angle' : HINTS[m];
    $('#dpad').hidden = !((m === 'first' || m === 'third') && g.matchMedia && g.matchMedia('(pointer:coarse)').matches);
    $('#tbSpin').classList.toggle('on', !!(S.viewer && S.viewer.state.spin));
    renderLeft();
  }

  /* ---------- panels ---------- */
  function renderAll() { renderLeft(); renderRight(); }
  function renderLeft() {
    if (!S.project) return;
    $$('#leftTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.tabL));
    ({ cats: renderCats, sections: renderSections, views: renderViews })[S.tabL]();
  }
  function counts(p) { const c = {}; p.objects.forEach((o) => (c[o.catId] = (c[o.catId] || 0) + 1)); return c; }
  function renderCats() {
    const p = S.project, ct = counts(p), body = $('#leftBody'), v = S.viewer;
    const walking = v && (v.state.mode === 'first' || v.state.mode === 'third');
    body.innerHTML = '<div class="leg-actions"><button class="btn sm" data-a="all">Show all</button><button class="btn sm" data-a="none">Hide all</button><button class="btn sm" data-a="add">+ Category</button></div>'
      + p.cats.map((c) => '<div class="leg-row' + (S.hidden.has(c.id) ? ' off' : '') + '" data-id="' + esc(c.id) + '">'
        + '<input type="checkbox" data-a="vis" ' + (S.hidden.has(c.id) ? '' : 'checked') + ' aria-label="Show ' + esc(c.name) + '">'
        + '<input type="color" data-a="color" value="' + c.color + '" aria-label="Colour for ' + esc(c.name) + '">'
        + '<span class="nm" title="' + esc(c.name) + '">' + esc(c.name) + '</span><span class="ct">' + (ct[c.id] || 0) + '</span>'
        + '<button class="mini" data-a="solo" title="Show only this category">only</button><button class="mini" data-a="edit" title="Edit category">✎</button></div>').join('')
      + '<div class="opt-box"><h4>Display</h4>'
      + '<label class="opt"><input type="checkbox" data-o="est" ' + (S.opts.est ? 'checked' : '') + '> Outline AI-estimated geometry <span class="badge est">amber</span></label>'
      + '<label class="opt"><input type="checkbox" data-o="ceil" ' + (S.opts.ceil ? 'checked' : '') + '> Show ceiling in overview</label>'
      + (p.srcImage ? '<label class="opt"><input type="checkbox" data-o="overlay" ' + (S.opts.overlay ? 'checked' : '') + '> Overlay original plan on floor</label>' : '')
      + '<div class="opt"><span>Cut height</span><input type="range" data-o="cut" min="0.4" max="' + p.wallH + '" step="0.1" value="' + (v && v.state.cut != null ? v.state.cut : p.wallH) + '" ' + (walking ? 'disabled' : '') + '><span class="mono" id="cutVal">' + (v && v.state.cut != null ? f2(v.state.cut) + ' m' : 'off') + '</span></div></div>';
  }
  function renderSections() {
    const p = S.project, body = $('#leftBody'), cur = S.viewer.state.section;
    const per = {}; p.objects.forEach((o) => { if (isReal(o)) per[o.section] = (per[o.section] || 0) + 1; });
    if (!p.rooms.length) { body.innerHTML = '<div class="ph">No separate sections were detected in this input.</div>'; return; }
    body.innerHTML = (cur ? '<button class="btn sm back-full" data-a="exit">← Exit section view</button>' : '<p class="muted" style="margin:0 0 10px">Pick a section to cut the model down to that room or warehouse area.</p>')
      + p.rooms.map((r) => '<div class="sec-row' + (cur === r.id ? ' on' : '') + '" data-id="' + r.id + '"><b>' + esc(r.name) + '</b><span class="muted">' + (per[r.name] || 0) + ' objects</span><span class="a">' + r.area + ' m²</span></div>').join('');
  }
  function renderViews() {
    const p = S.project, body = $('#leftBody');
    body.innerHTML = '<button class="btn sm back-full" data-a="save">★ Save current view</button>'
      + (p.views.length ? p.views.map((v) => '<div class="view-row" data-id="' + v.id + '"><b>' + esc(v.name) + '</b><span class="a">' + MODE_LABEL[v.mode] + '</span><button class="mini" data-a="del" title="Delete view">✕</button></div>').join('') : '<div class="ph">No saved views yet. Position the camera and save a view to return to it later.</div>');
  }
  $('#leftBody').addEventListener('click', (e) => {
    const p = S.project, v = S.viewer; if (!p) return;
    const t = e.target.closest('[data-a]'), row = e.target.closest('[data-id]'), id = row && row.dataset.id;
    if (S.tabL === 'sections') {
      if (t && t.dataset.a === 'exit') { v.setSection(null); renderSections(); return; }
      if (row) { v.setSection(v.state.section === id ? null : id); renderSections(); }
      return;
    }
    if (S.tabL === 'views') {
      if (t && t.dataset.a === 'save') return saveViewPrompt();
      if (t && t.dataset.a === 'del') { p.views = p.views.filter((x) => x.id !== id); markDirty(); renderViews(); return; }
      if (row) { const vw = p.views.find((x) => x.id === id); if (vw) { if (S.isolated != null) exitIsolate(true); v.applyView(vw); } }
      return;
    }
    if (!t) return;
    const a = t.dataset.a;
    if (a === 'all') { S.hidden = new Set(); v.setHidden(S.hidden); renderCats(); }
    else if (a === 'none') { S.hidden = new Set(p.cats.map((c) => c.id)); v.setHidden(S.hidden); renderCats(); }
    else if (a === 'solo') { S.hidden = new Set(p.cats.filter((c) => c.id !== id).map((c) => c.id)); v.setHidden(S.hidden); renderCats(); }
    else if (a === 'edit') editCat(id);
    else if (a === 'add') addCat();
  });
  $('#leftBody').addEventListener('change', (e) => {
    const p = S.project, v = S.viewer, t = e.target;
    if (t.dataset.a === 'vis') { const id = t.closest('[data-id]').dataset.id; if (t.checked) S.hidden.delete(id); else S.hidden.add(id); v.setHidden(S.hidden); renderCats(); }
    else if (t.dataset.o === 'est') { S.opts.est = t.checked; v.setEst(t.checked); }
    else if (t.dataset.o === 'ceil') { S.opts.ceil = t.checked; v.setCeiling(t.checked); }
    else if (t.dataset.o === 'overlay') { S.opts.overlay = t.checked; v.setOverlay(t.checked); }
    void p;
  });
  $('#leftBody').addEventListener('input', (e) => {
    const t = e.target, p = S.project, v = S.viewer;
    if (t.dataset.a === 'color') { const id = t.closest('[data-id]').dataset.id; catOf(p, id).color = t.value; v.refreshCategories(); markDirty(); }
    else if (t.dataset.o === 'cut') { const val = parseFloat(t.value); v.setCut(val >= p.wallH - 0.01 ? null : val); $('#cutVal').textContent = val >= p.wallH - 0.01 ? 'off' : f2(val) + ' m'; }
  });
  function editCat(id) {
    const p = S.project, c = catOf(p, id), n = counts(p)[id] || 0;
    openModal('<h2>Edit category</h2><label>Name<input id="ecName" type="text" value="' + esc(c.name) + '"></label><label style="margin-top:10px">Colour<input id="ecCol" type="color" value="' + c.color + '" style="width:60px;height:34px"></label>'
      + '<p class="hint" style="margin-top:10px">All objects in this category take the colour automatically. ' + (c.fixed ? 'Built-in structural categories cannot be deleted.' : n ? 'Move its ' + n + ' object(s) to another category before deleting it.' : '') + '</p>'
      + '<div class="foot">' + (!c.fixed && !n ? '<button class="btn danger" data-del>Delete</button>' : '') + '<button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Save</button></div>', (m) => {
      $('[data-x]', m).onclick = closeModal;
      $('[data-ok]', m).onclick = () => { c.name = $('#ecName', m).value.trim() || c.name; c.single = c.single || c.name; c.color = $('#ecCol', m).value; closeModal(); S.viewer.refreshCategories(); markDirty(); renderAll(); };
      const d = $('[data-del]', m); if (d) d.onclick = () => { p.cats = p.cats.filter((x) => x.id !== id); closeModal(); markDirty(); renderAll(); };
    });
  }
  function addCat() {
    openModal('<h2>New category</h2><label>Name<input id="ncName" type="text" placeholder="e.g. Cold storage"></label><label style="margin-top:10px">Colour<input id="ncCol" type="color" value="#38bdf8" style="width:60px;height:34px"></label>'
      + '<div class="foot"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Add</button></div>', (m) => {
      $('[data-x]', m).onclick = closeModal;
      $('[data-ok]', m).onclick = () => {
        const name = $('#ncName', m).value.trim(); if (!name) return;
        S.project.cats.splice(S.project.cats.findIndex((c) => c.fixed), 0, { id: 'u' + Date.now().toString(36), name, single: name, color: $('#ncCol', m).value, look: 'generic', h: 1.2, custom: true });
        closeModal(); markDirty(); renderAll();
      };
    });
  }
  function saveViewPrompt() {
    promptModal('Save view', 'View name', 'View ' + (S.project.views.length + 1), (name) => {
      const v = S.viewer.getView(); v.id = 'v' + Date.now().toString(36); v.name = name; S.project.views.push(v); markDirty(); if (S.page === 'workspace' && S.tabL === 'views') renderViews(); toast('View saved.');
    });
  }

  /* --- right panel: inspector / objects --- */
  function renderRight() {
    if (!S.project) return;
    $$('#rightTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.tabR));
    if (S.tabR === 'inspect') renderInspector(); else renderObjects();
  }
  function provBadges(o) {
    const p = S.project, ver = o.verified;
    const fpB = ver ? '<span class="badge ver">Verified</span>' : o.prov.fp === 'user' ? '<span class="badge usr">User-set</span>' : o.prov.fp === 'plan' ? (p.scaleSource === 'user' ? '<span class="badge plan">From plan, your scale</span>' : '<span class="badge est">From plan, assumed scale</span>') : '<span class="badge est">AI-estimated</span>';
    const hB = ver ? '<span class="badge ver">Verified</span>' : o.prov.h === 'user' ? '<span class="badge usr">User-set</span>' : '<span class="badge est">AI-estimated</span>';
    return '<div class="kvs"><dt>Footprint</dt><dd>' + fpB + '</dd><dt>Height</dt><dd>' + hB + '</dd></div>';
  }
  function describe(o, c, p) {
    const hue = (o.basis || '').split(':')[1];
    if (o.basis === 'wall-run') return 'Wall segment extracted from dark line work in the plan. Height is assumed to match the project ceiling height.';
    if (o.basis === 'wall-gap') return 'Inferred from a ' + f2(o.ow || Math.max(o.w, o.d)) + ' m gap between collinear wall segments. Sill and head heights are standard assumptions.';
    if (o.basis === 'plan-colour') return '';
    if ((o.basis || '').indexOf('plan-colour') === 0) return c.single + ' identified from a ' + hue + ' region on the plan, which this environment maps to “' + c.name + '”. Its category is inferred from colour only.';
    if (o.basis === 'plan-solid') return 'Solid dark shape on the plan that is not a wall. Not matched to any category; recategorise it if you know what it is.';
    if (o.basis === 'photo-shell') return 'Estimated room surface. A single photo gives no reliable depth, so this is a placeholder wall at an assumed size.';
    if (o.basis === 'user') return 'Added manually in the workspace.';
    if (o.basis === 'plan-pattern') return 'A row of near-identical enclosed shapes (for example stair treads), grouped into one object. Its category cannot be known from the drawing.';
    if (o.basis === 'plan-symbol') return 'Recognised from a line drawing on the plan by its size and shape (looks like: ' + (o.kind || 'object') + '). This is a best guess; rename or recategorise it if it is something else. Height is a typical value.';
    if (o.basis === 'plan-outline') return 'Closed outline on the plan, listed as an object because it encloses a small rectangular area. What it is cannot be known from the outline, so recategorise it.';
    const src = p && p.source && p.source.model ? p.source.model : 'Claude';
    if (o.basis === 'ai-wall') return (o.exterior ? 'Exterior wall' : 'Interior wall') + ' traced by ' + src + ' along its centre-line, then joined to neighbouring walls at the corners. Height is the project ceiling height.';
    if (o.basis === 'ai-opening') return (o.aiType ? o.aiType.replace(/_/g, ' ').replace(/^./, (m) => m.toUpperCase()) : 'Opening') + ' identified by ' + src + ' on its host wall, ' + f2(o.ow || Math.max(o.w, o.d)) + ' m wide. Sill and head heights are standard assumptions.';
    if (o.basis === 'ai-detect-plan') return 'Identified by ' + src + ' as “' + (o.label || c.single) + '” (confidence ' + Math.round((o.conf || 0) * 100) + '%). Footprint and position come from the input; height is a typical value unless the input showed it.';
    if (o.basis === 'ai-design') return 'Placed by ' + src + ' to furnish the layout described (“' + (o.label || c.single) + '”). It is a design proposal, not a measurement.';
    if (o.basis === 'ai-detect') return c.single + ' found in the photo by the on-device detector as “' + (o.label || c.name) + '”. Position and size come from the predicted depth and the detection box.';
    void p; return '';
  }
  function renderInspector() {
    const p = S.project, body = $('#rightBody'), o = p.objects.find((q) => q.id === S.sel);
    let top = '';
    if (S.isolated != null) top = '<button class="btn primary back-full" data-a="unisolate">← Return to complete environment</button>';
    if (!o) {
      const ct = counts(p), real = p.objects.filter(isReal).length;
      body.innerHTML = top + '<div class="ph"><b style="color:var(--tx)">Nothing selected</b><br>Click any object in the 3D view, or pick one from the Objects tab, to see its ID, category, dimensions and position.<br><br>' + real + ' selectable objects · ' + (ct.structure || 0) + ' wall segments · ' + (ct.openings || 0) + ' openings</div>';
      return;
    }
    const c = catOf(p, o.catId), sec = o.section || '—';
    const props = [];
    props.push(['Source', ({ 'wall-run': 'Plan line work', 'wall-gap': 'Gap in wall line', 'plan-solid': 'Solid shape on plan', 'photo-shell': 'Estimated shell', user: 'Added by you', 'plan-outline': 'Outlined shape on plan', 'plan-symbol': 'Drawn symbol on plan', 'plan-pattern': 'Repeating pattern on plan', 'plan-region': 'Drawn picture on plan', template: 'Standard building template', 'ai-detect': 'On-device AI detection' })[o.basis] || ((o.basis || '').indexOf('plan-colour') === 0 ? 'Plan colour region (' + o.basis.split(':')[1] + ')' : '—')]);
    if (o.basis === 'ai-detect' && o.label) props.push(['Detected as', o.label]);
    if (o.basis !== 'user') props.push(['Detection confidence', Math.round((o.conf || 0) * 100) + (o.basis === 'ai-detect' ? '% (model score)' : '% (heuristic)')]);
    if (o.type === 'wall') { props.push(['Length', f2(Math.max(o.w, o.d)) + ' m']); props.push(['Thickness', f2(Math.min(o.w, o.d)) + ' m']); }
    else if (o.type === 'opening') { props.push(['Opening width', f2(o.ow || Math.max(o.w, o.d)) + ' m']); props.push(['Type', ({ door: 'Door', window: 'Window', dock: 'Dock door', wide: 'Wide opening' })[o.sub] || 'Opening']); }
    else {
      props.push(['Footprint area', f2(o.w * o.d) + ' m²']);
      if (o.type === 'box') props.push(['Volume (est.)', f2(o.w * o.d * o.h) + ' m³']);
      props.push(['Long side', o.w >= o.d ? 'along X' : 'along Z']);
      if (c.occ) props.push(['Storage status', 'Occupied (by category)']);
      if (c.avail) props.push(['Storage status', 'Available (by category)']);
      if (c.occ || c.avail) props.push(['Assigned storage section', sec]);
    }
    body.innerHTML = top + '<div class="insp">'
      + '<input class="name-in" id="inName" type="text" value="' + esc(o.name) + '" aria-label="Object name">'
      + '<div class="uid"><span class="mono" id="uidTxt">' + esc(o.uid) + '</span><button class="btn sm" data-a="copy">Copy ID</button></div>'
      + '<section><h5>Category</h5><div class="tags"><span class="dot" style="--c:' + c.color + '"></span><select id="inCat" style="width:auto;min-width:0;flex:1">' + p.cats.filter((x) => x.id !== 'structure' && x.id !== 'openings' || x.id === o.catId).map((x) => '<option value="' + esc(x.id) + '"' + (x.id === o.catId ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select></div></section>'
      + (o.type === 'box' ? '<section><h5>3D model</h5><select id="inKind"><option value="">Generic (by category)</option>' + Object.keys(DT.KINDS).filter((k) => k !== 'fixture' && k !== 'furniture').map((k) => '<option value="' + k + '"' + (o.kind === k ? ' selected' : '') + '>' + esc(DT.KINDS[k].name) + '</option>').join('') + '</select><p class="muted" style="margin:6px 0 0;font-size:12px">Wrong guess? Pick what this really is.</p></section>' : '')
      + (describe(o, c, p) ? '<section><h5>Description</h5><p class="desc">' + esc(describe(o, c, p)) + '</p></section>' : '')
      + '<section><h5>Dimensions (m)</h5><div class="dims"><label>Width (X)<input type="number" step="0.05" min="0.05" data-d="w" value="' + f2(o.w) + '"></label><label>Depth (Z)<input type="number" step="0.05" min="0.05" data-d="d" value="' + f2(o.d) + '"></label><label>Height<input type="number" step="0.05" min="0.02" data-d="h" value="' + f2(o.h) + '"></label></div>'
      + '<div style="margin-top:8px">' + provBadges(o) + '</div>'
      + '<label class="opt" style="margin-top:8px"><input type="checkbox" id="inVer" ' + (o.verified ? 'checked' : '') + '> I have verified these measurements</label></section>'
      + '<section><h5>Location</h5><div class="dims" style="grid-template-columns:1fr 1fr 1fr"><label>X<input type="number" step="0.1" data-d="x" value="' + f2(o.x) + '"></label><label>Z<input type="number" step="0.1" data-d="z" value="' + f2(o.z) + '"></label><label>Section<input type="text" value="' + esc(sec) + '" disabled></label></div><canvas id="mini" width="320" height="200" style="margin-top:8px"></canvas></section>'
      + '<section><h5>Properties</h5><dl class="kvs">' + props.map((k) => '<dt>' + esc(k[0]) + '</dt><dd>' + esc(k[1]) + '</dd>').join('') + '</dl></section>'
      + '<section><h5>Notes</h5><textarea id="inNotes" rows="2" placeholder="Add your own notes…">' + esc(o.notes || '') + '</textarea></section>'
      + '<section class="btns"><button class="btn sm" data-a="focus">Focus</button><button class="btn sm" data-a="isolate">Isolate</button><button class="btn sm" data-a="walk">Walk here</button><button class="btn sm danger" data-a="delete">Delete</button></section></div>';
    drawMini(o);
  }
  function drawMini(o) {
    const cv = $('#mini'); if (!cv) return;
    const p = S.project, b = floorBox(p), ctx = cv.getContext('2d'), W = cv.width, H = cv.height, pad = 10;
    const k = Math.min((W - pad * 2) / (b.x1 - b.x0), (H - pad * 2) / (b.z1 - b.z0)), ox = (W - (b.x1 - b.x0) * k) / 2, oz = (H - (b.z1 - b.z0) * k) / 2;
    const X = (x) => ox + (x - b.x0) * k, Z = (z) => oz + (z - b.z0) * k;
    ctx.clearRect(0, 0, W, H); ctx.fillStyle = '#0a1120'; ctx.fillRect(0, 0, W, H);
    const { gw, gh, cellM } = p.grid;
    ctx.fillStyle = '#17233a'; p.floor.forEach((r) => ctx.fillRect(X((r[0] - gw / 2) * cellM), Z((r[1] - gh / 2) * cellM), (r[2] - r[0] + 1) * cellM * k, (r[3] - r[1] + 1) * cellM * k));
    p.objects.forEach((q) => {
      const c = catOf(p, q.catId); ctx.fillStyle = q.type === 'wall' ? '#64748b' : c.color; ctx.globalAlpha = q.type === 'wall' ? 1 : 0.8;
      if (q.rot) { const cs = DT.layout.corners(q); ctx.beginPath(); cs.forEach((c2, i) => (i ? ctx.lineTo(X(c2[0]), Z(c2[1])) : ctx.moveTo(X(c2[0]), Z(c2[1])))); ctx.closePath(); ctx.fill(); return; }
      ctx.fillRect(X(q.x - q.w / 2), Z(q.z - q.d / 2), Math.max(1.5, q.w * k), Math.max(1.5, q.d * k));
    });
    ctx.globalAlpha = 1; ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2;
    ctx.strokeRect(X(o.x - o.w / 2) - 3, Z(o.z - o.d / 2) - 3, Math.max(1.5, o.w * k) + 6, Math.max(1.5, o.d * k) + 6);
    ctx.beginPath(); ctx.arc(X(o.x), Z(o.z), 7, 0, 6.3); ctx.stroke();
    const av = S.viewer.avatar; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(X(av.x), Z(av.z), 3, 0, 6.3); ctx.fill();
  }
  $('#rightBody').addEventListener('click', (e) => {
    const t = e.target.closest('[data-a]'), row = e.target.closest('.obj-row'), v = S.viewer, p = S.project;
    if (row) { const id = +row.dataset.id; v.select(id); if (S.isolated == null) v.focusOn(id); return; }
    if (!t) return;
    const o = p.objects.find((q) => q.id === S.sel), a = t.dataset.a;
    if (a === 'unisolate') return exitIsolate();
    if (a === 'copy' && o) { try { g.navigator.clipboard.writeText(o.uid).then(() => toast('ID copied: ' + o.uid)).catch(() => toast(o.uid)); } catch (er) { toast(o.uid); } }
    else if (a === 'focus' && o) v.focusOn(o.id);
    else if (a === 'isolate' && o) { S.isolated = o.id; v.isolate(o.id); onMode(v.state.mode); renderInspector(); }
    else if (a === 'walk' && o) { if (S.isolated != null) exitIsolate(true); v.walkTo(o.id); }
    else if (a === 'delete' && o) {
      confirmModal('Delete ' + o.name + '?', 'This removes the object from the project.', () => {
        if (S.isolated != null) exitIsolate(true);
        p.objects = p.objects.filter((q) => q.id !== o.id); v.select(null, true); S.sel = null; v.rebuild(o.id); markDirty(); renderAll();
      }, 'Delete');
    } else if (a === 'add') addObject();
  });
  function exitIsolate(quiet) {
    S.isolated = null; S.viewer.isolate(null);
    if (!quiet) S.viewer.setMode(S.viewer.state.mode === 'top' ? 'top' : 'orbit');
    onMode(S.viewer.state.mode); renderInspector();
  }
  function applyEdit(o, fn, rebuild) { fn(o); markDirty(); if (rebuild !== false) S.viewer.rebuild(o.id); }
  $('#rightBody').addEventListener('change', (e) => {
    const t = e.target, p = S.project, o = p.objects.find((q) => q.id === S.sel); if (!o) return;
    if (t.id === 'inName') applyEdit(o, (q) => { q.name = t.value.trim() || q.name; }, false);
    else if (t.id === 'inNotes') applyEdit(o, (q) => { q.notes = t.value; }, false);
    else if (t.id === 'inCat') {
      applyEdit(o, (q) => {
        const c = catOf(p, t.value); q.catId = c.id;
        if (q.type === 'box' || q.type === 'zone') { q.type = c.zone ? 'zone' : 'box'; if (q.prov.h === 'estimated') q.h = c.h; }
      });
      renderAll();
    } else if (t.id === 'inKind') {
      applyEdit(o, (q) => {
        const prev = q.kind && DT.KINDS[q.kind], K = DT.KINDS[t.value];
        q.kind = t.value || null;
        if (K) {
          if (catOf(p, K.cat) && catOf(p, K.cat).id === K.cat) q.catId = K.cat;
          if (q.prov.h !== 'user') q.h = t.value === 'stairs' ? p.wallH : K.h;
          if (!prev || q.name.indexOf(prev.name) === 0 || q.name.indexOf('Unclassified') === 0) q.name = K.name + ' ' + DT.pad(p.objects.filter((x) => x.kind === t.value).length, 2);
        }
      });
      renderAll();
    } else if (t.id === 'inVer') {
      applyEdit(o, (q) => { q.verified = t.checked; if (!t.checked) { if (q.prov.fp === 'verified') q.prov.fp = 'user'; } });
      renderInspector();
    } else if (t.dataset.d) {
      const key = t.dataset.d, val = parseFloat(t.value); if (!isFinite(val)) return renderInspector();
      applyEdit(o, (q) => {
        q[key] = val;
        if (key === 'h') q.prov.h = 'user'; else if (key === 'w' || key === 'd') q.prov.fp = 'user';
        if (q.type === 'opening') q.ow = q.axis === 'h' ? q.w : q.d;
        if (key === 'x' || key === 'z') q.section = (p.rooms.find((r) => q.x >= r.x0 && q.x <= r.x1 && q.z >= r.z0 && q.z <= r.z1) || {}).name || '';
      });
      renderInspector();
    }
  });
  function renderObjects() {
    const p = S.project, body = $('#rightBody'), q = S.listQ.toLowerCase();
    const list = p.objects.filter((o) => (!S.listCat || o.catId === S.listCat) && (!q || (o.name + ' ' + o.uid).toLowerCase().includes(q)));
    body.innerHTML = '<div class="filters" style="margin-bottom:8px"><input id="lq" type="text" placeholder="Search name or ID…" value="' + esc(S.listQ) + '"></div>'
      + '<div class="filters" style="margin-bottom:10px"><select id="lc"><option value="">All categories</option>' + p.cats.map((c) => '<option value="' + esc(c.id) + '"' + (S.listCat === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select></div>'
      + '<button class="btn sm back-full" data-a="add">+ Add object</button>'
      + '<div id="objList">' + objRows(list) + '</div>';
    $('#lq').oninput = (e) => { S.listQ = e.target.value; $('#objList').innerHTML = objRows(filterObjs()); };
    $('#lc').onchange = (e) => { S.listCat = e.target.value; $('#objList').innerHTML = objRows(filterObjs()); };
  }
  function filterObjs() { const q = S.listQ.toLowerCase(); return S.project.objects.filter((o) => (!S.listCat || o.catId === S.listCat) && (!q || (o.name + ' ' + o.uid).toLowerCase().includes(q))); }
  function objRows(list) {
    const p = S.project;
    return list.slice(0, 150).map((o) => '<div class="obj-row' + (o.id === S.sel ? ' on' : '') + '" data-id="' + o.id + '"><span class="dot" style="--c:' + catOf(p, o.catId).color + '"></span><span class="nm">' + esc(o.name) + '</span><span class="mono muted">' + esc(o.uid) + '</span></div>').join('')
      + (list.length > 150 ? '<p class="note">Showing the first 150 of ' + list.length + '. Use search to narrow.</p>' : '') + (list.length ? '' : '<div class="ph">No matching objects.</div>');
  }
  function addObject() {
    const p = S.project, v = S.viewer, opts = p.cats.filter((c) => c.id !== 'structure' && c.id !== 'openings');
    openModal('<h2>Add object</h2><div class="grid2"><label>Name<input id="aoName" type="text" placeholder="e.g. Pallet rack"></label><label>Category<select id="aoCat">' + opts.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('') + '</select></label></div>'
      + '<div class="grid2" style="grid-template-columns:repeat(3,1fr)"><label>Width (m)<input id="aoW" type="number" step="0.1" value="1.2"></label><label>Depth (m)<input id="aoD" type="number" step="0.1" value="1.2"></label><label>Height (m)<input id="aoH" type="number" step="0.1" value="1.2"></label></div>'
      + '<p class="hint">It is placed in front of you (or at the centre of the aerial view). Move it with the X / Z fields in the inspector.</p><div class="foot"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Add</button></div>', (m) => {
      $('[data-x]', m).onclick = closeModal;
      $('[data-ok]', m).onclick = () => {
        const c = catOf(p, $('#aoCat', m).value), st = v.state, pt = (st.mode === 'first' || st.mode === 'third') ? v.groundPointInFront() : { x: v.target.x, z: v.target.z };
        const id = p._seq++, env = DT.ENVS[p.env] || DT.ENVS.generic;
        const o = { id, uid: env.code + '-' + c.id.slice(0, 3).toUpperCase() + '-' + DT.pad(id + 1), name: $('#aoName', m).value.trim() || c.single + ' (added)', catId: c.id, type: c.zone ? 'zone' : 'box', x: pt.x, z: pt.z, y0: 0,
          w: Math.max(0.1, parseFloat($('#aoW', m).value) || 1), d: Math.max(0.1, parseFloat($('#aoD', m).value) || 1), h: Math.max(0.02, parseFloat($('#aoH', m).value) || 1), prov: { fp: 'user', h: 'user' }, basis: 'user', conf: 1, verified: false,
          section: (p.rooms.find((r) => pt.x >= r.x0 && pt.x <= r.x1 && pt.z >= r.z0 && pt.z <= r.z1) || {}).name || '' };
        p.objects.push(o); closeModal(); v.rebuild(id); markDirty(); v.select(id); renderAll(); toast('Object added.');
      };
    });
  }
  $('#leftTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { S.tabL = b.dataset.tab; renderLeft(); } });
  $('#rightTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { S.tabR = b.dataset.tab; renderRight(); } });
  $$('[data-collapse]').forEach((b) => (b.onclick = () => $('#' + b.dataset.collapse).classList.add('closed')));
  $('#peekL').onclick = () => $('#leftPanel').classList.remove('closed');
  $('#peekR').onclick = () => $('#rightPanel').classList.remove('closed');

  /* ---------- toolbar ---------- */
  function bindToolbar() {
    $$('#tbCam [data-mode]').forEach((b) => (b.onclick = () => { if (S.isolated != null) exitIsolate(true); S.viewer.setMode(b.dataset.mode); }));
    $$('#tbStyle [data-style]').forEach((b) => (b.onclick = () => { S.viewer.setStyle(b.dataset.style); $$('#tbStyle button').forEach((x) => x.classList.toggle('on', x === b)); }));
    $('#tbZoomIn').onclick = () => S.viewer.zoom(0.8);
    $('#tbZoomOut').onclick = () => S.viewer.zoom(1.25);
    $('#tbSpin').onclick = () => { const v = S.viewer; v.setSpin(!v.state.spin); $('#tbSpin').classList.toggle('on', v.state.spin); };
    $('#tbReset').onclick = () => { if (S.isolated != null) exitIsolate(); else S.viewer.resetView(); };
    $('#tbSaveView').onclick = saveViewPrompt;
    $('#tbDraw').onclick = () => { if (S.viewer.state.drawing) { S.viewer.stopDraw(); return; } drawPrompt(); };
    $('#tbInfo').onclick = showInfo;
    $$('#dpad [data-key]').forEach((b) => {
      const on = (v) => (e) => { e.preventDefault(); S.viewer.press(b.dataset.key, v); };
      b.addEventListener('pointerdown', on(true)); ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, on(false)));
    });
  }
  g.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modalRoot').hidden) return closeModal();
    if (S.page !== 'workspace' || !S.viewer || /INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '') || !$('#modalRoot').hidden) return;
    const m = { Digit1: 'orbit', Digit2: 'top', Digit3: 'first', Digit4: 'third' }[e.code];
    if (m) { if (S.isolated != null) exitIsolate(true); S.viewer.setMode(m); }
    else if (e.key === 'Escape') { if (S.viewer.state.drawing) { S.viewer.stopDraw(); } else if (S.isolated != null) exitIsolate(); else if (S.sel != null) S.viewer.select(null); else if (S.viewer.state.section) { S.viewer.setSection(null); renderLeft(); } }
  });
  document.addEventListener('click', (e) => { if (e.target.id === 'modalRoot') closeModal(); });

  /* ---------- draw tool ---------- */
  function drawPrompt() {
    const p = S.project; if (!p) return;
    const opts = p.cats.filter((c) => c.id !== 'structure' && c.id !== 'openings');
    openModal('<h2>Draw an object</h2><p class="muted" style="margin-top:0">Pick a category, then drag a rectangle on the floor in the top-down view. Repeat as many times as you like; press Esc or the button again to stop.</p>'
      + '<label>Category<select id="dwCat">' + opts.map((c) => '<option value="' + esc(c.id) + '"' + (c.id === S.drawCat ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select></label>'
      + '<label style="margin-top:10px">Height (m)<input id="dwH" type="number" step="0.1" min="0.05" placeholder="category default"></label>'
      + '<div class="foot"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Start drawing</button></div>', (m) => {
      $('[data-x]', m).onclick = closeModal;
      $('[data-ok]', m).onclick = () => { S.drawCat = $('#dwCat', m).value; S.drawH = parseFloat($('#dwH', m).value) || null; closeModal(); S.viewer.startDraw(catOf(p, S.drawCat).color); onMode('top'); };
    });
  }
  function onDraw(r) {
    const p = S.project, c = catOf(p, S.drawCat), env = DT.ENVS[p.env] || DT.ENVS.generic, id = p._seq++;
    const x = (r.x0 + r.x1) / 2, z = (r.z0 + r.z1) / 2, n = p.objects.filter((o) => o.catId === c.id).length + 1;
    const o = { id, uid: env.code + '-' + c.id.slice(0, 3).toUpperCase() + '-' + DT.pad(id + 1), name: c.single + ' ' + DT.pad(n, 2) + ' (drawn)', catId: c.id, type: c.zone ? 'zone' : 'box', x, z, y0: 0,
      w: r.x1 - r.x0, d: r.z1 - r.z0, h: S.drawH || c.h, prov: { fp: 'user', h: S.drawH ? 'user' : 'estimated' }, basis: 'user', conf: 1, verified: false,
      section: (p.rooms.find((q) => x >= q.x0 && x <= q.x1 && z >= q.z0 && z <= q.z1) || {}).name || '' };
    p.objects.push(o); S.viewer.rebuild(id); markDirty(); renderAll(); toast(o.name + ' added.');
  }

  /* ---------- info modal ---------- */
  function showInfo() {
    const p = S.project; if (!p) return;
    openModal('<h2>Project info &amp; assumptions</h2>'
      + '<label>Project name<input id="piName" type="text" value="' + esc(p.name) + '"></label>'
      + '<p class="muted" style="margin:10px 0 0">' + (p.source && p.source.engine === 'claude' ? 'Claude layout (' + esc((p.source.input || '').replace(/_/g, ' ')) + ')' : p.kind === 'floorplan' ? 'Floor plan' : 'Photograph') + ' · ' + esc(envLabel(p.env)) + ' · scale <b>' + (p.scaleSource === 'user' ? 'supplied by you' : p.scaleBasis === 'drawing' ? 'read from the drawing' : p.scaleBasis === 'designed' ? 'designed by the AI' : p.scaleBasis === 'estimated' ? 'estimated by the AI' : 'assumed') + '</b></p>'
      + (p.source && p.source.summary ? '<p style="margin:8px 0 0">' + esc(p.source.summary) + '</p>' : '')
      + '<h3 style="font-size:15px;margin:16px 0 4px">What is AI-estimated here</h3><ul>' + (p.assumptions || []).map((a) => '<li>' + esc(a) + '</li>').join('') + '</ul>'
      + '<p class="leg"><span class="badge est">amber</span> outlines (Categories → Display) mark geometry that is estimated and not yet verified. Tick “I have verified these measurements” on an object once you have confirmed it.</p>'
      + '<h3 style="font-size:15px;margin:16px 0 4px">Pipeline</h3><p class="muted" style="margin:0">' + (p.source && p.source.engine === 'claude'
        ? 'The input was sent to ' + esc(p.source.model || 'Claude') + ' through the TwinForge server (POST /api/analyze). Claude returned a structured layout (wall centre-lines, openings on walls, room polygons, identified objects with categories), which js/layout.js cleaned up and extruded into this model.' + (p.source.usage && p.source.usage.ms ? ' Took ' + Math.round(p.source.usage.ms / 1000) + ' s, ' + (p.source.usage.input || 0) + ' input / ' + (p.source.usage.output || 0) + ' output tokens.' : '')
        : 'This project was analysed locally with classical computer vision: ink and colour segmentation, wall run extraction, gap analysis and flood-fill rooms. Run the TwinForge server (npm start) to use the Claude layout engine instead.') + '</p>'
      + '<div class="foot"><button class="btn" data-copy>Copy project JSON</button><button class="btn primary" data-ok>Done</button></div>', (m) => {
      $('[data-ok]', m).onclick = () => { const n = $('#piName', m).value.trim(); if (n && n !== p.name) { p.name = n; $('#hudTitle').textContent = n; markDirty(); } closeModal(); };
      $('[data-copy]', m).onclick = () => { const j = JSON.stringify(Object.assign({}, p, { srcImage: undefined, thumb: undefined, photo: p.photo ? Object.assign({}, p.photo, { url: undefined }) : undefined })); try { g.navigator.clipboard.writeText(j).then(() => toast('Project JSON copied.')).catch(() => toast('Copy was blocked by the browser.')); } catch (e) { toast('Copy was blocked by the browser.'); } };
    });
  }

  /* ---------- dashboard ---------- */
  function pstats(p) {
    const by = counts(p), real = p.objects.filter(isReal), box = floorBox(p), st = {};
    st.by = by; st.objects = real.length; st.w = box.x1 - box.x0; st.d = box.z1 - box.z0; st.area = floorArea(p);
    st.walls = by.structure || 0; st.openings = by.openings || 0; st.rooms = p.rooms.length;
    st.occupied = p.objects.filter((o) => (catOf(p, o.catId).occ)).length;
    st.available = p.objects.filter((o) => (catOf(p, o.catId).avail)).length;
    st.containers = by.container || 0;
    return st;
  }
  function renderDashboard() {
    const list = DT.store.all(), root = $('#dashBody');
    if (!list.length) {
      root.innerHTML = '<div class="empty"><h2 style="color:var(--tx);margin-bottom:8px">No projects yet</h2><p>Upload a floor plan or photo to generate your first 3D environment, or try a built-in sample.</p><div class="cta-row" style="justify-content:center"><button class="btn primary" data-go="upload">Upload an image</button><button class="btn" id="dSampleW">Generate sample warehouse</button><button class="btn" id="dSampleH">Generate sample house</button></div></div>';
      $('#dSampleW').onclick = () => { go('upload'); useSample('warehouse', true); }; $('#dSampleH').onclick = () => { go('upload'); useSample('house', true); };
      return;
    }
    if (!S.dash.pid || !DT.store.get(S.dash.pid)) S.dash.pid = list[0].id;
    const totObj = list.reduce((a, p) => a + p.objects.filter(isReal).length, 0), totViews = list.reduce((a, p) => a + (p.views || []).length, 0);
    const recent = list.slice().sort((a, b) => b.created - a.created).slice(0, 5);
    root.innerHTML = '<div class="stat-row"><div class="stat"><b>' + list.length + '</b><span>3D projects</span></div><div class="stat"><b>' + totObj + '</b><span>Objects identified</span></div><div class="stat"><b>' + new Set(list.map((p) => p.env)).size + '</b><span>Environment types</span></div><div class="stat"><b>' + totViews + '</b><span>Saved views</span></div></div>'
      + '<div class="sec-title"><h2>My 3D Projects</h2></div><div class="proj-grid"><div class="proj add" data-go="upload"><span style="font-size:26px">＋</span>Upload new image</div>'
      + list.map((p) => '<div class="proj' + (p.id === S.dash.pid ? ' sel' : '') + '" data-pid="' + p.id + '"><div class="th" style="' + (p.thumb || p.srcImage ? 'background-image:url(' + (p.thumb || p.srcImage) + ')' : '') + '">' + (p.thumb || p.srcImage ? '' : 'No preview') + '</div><div class="meta"><b>' + esc(p.name) + '</b><small>' + esc(envLabel(p.env)) + ' · ' + p.objects.filter(isReal).length + ' objects</small></div><div class="acts"><button class="btn sm primary" data-a="open">Open</button><button class="btn sm" data-a="stats">Stats</button><button class="btn sm danger" data-a="del">Delete</button></div></div>').join('') + '</div>'
      + '<div class="sec-title"><h2>Recently generated models</h2></div><div class="table-wrap"><table><thead><tr><th>Name</th><th>Environment</th><th>Input</th><th>Objects</th><th>Generated</th></tr></thead><tbody>'
      + recent.map((p) => '<tr data-pid="' + p.id + '" data-a="open"><td>' + esc(p.name) + '</td><td>' + esc(envLabel(p.env)) + '</td><td>' + (p.kind === 'floorplan' ? 'Floor plan' : 'Photograph') + '</td><td>' + p.objects.filter(isReal).length + '</td><td>' + new Date(p.created).toLocaleString() + '</td></tr>').join('') + '</tbody></table></div>'
      + '<div id="projDetail"></div>';
    $$('#dashBody .proj[data-pid]').forEach((el) => {
      el.onclick = (e) => { const a = e.target.closest('[data-a]'), id = el.dataset.pid; if (a && a.dataset.a === 'open') openStored(id); else if (a && a.dataset.a === 'del') delProject(id); else { S.dash.pid = id; renderDashboard(); } };
    });
    $$('#dashBody tr[data-pid]').forEach((el) => (el.onclick = () => openStored(el.dataset.pid)));
    renderDetail();
  }
  function delProject(id) {
    const p = DT.store.get(id);
    confirmModal('Delete “' + p.name + '”?', 'This permanently removes the project from this browser.', () => { DT.store.remove(id); if (S.project && S.project.id === id) { S.project = null; } renderDashboard(); toast('Project deleted.'); }, 'Delete');
  }
  function renderDetail() {
    const list = DT.store.all(), p = DT.store.get(S.dash.pid), box = $('#projDetail'); if (!p) { box.innerHTML = ''; return; }
    const st = pstats(p), max = Math.max.apply(null, Object.keys(st.by).map((k) => st.by[k]).concat([1]));
    const kv = [['Input', p.kind === 'floorplan' ? 'Floor plan' : 'Photograph'], ['Environment', envLabel(p.env)], ['Footprint', f2(st.w) + ' × ' + f2(st.d) + ' m (' + (p.scaleSource === 'user' ? 'your scale' : 'assumed scale') + ')'], ['Enclosed floor area', f2(st.area) + ' m²'], ['Ceiling height', f2(p.wallH) + ' m (assumed)']];
    if (st.walls) kv.push(['Wall segments', st.walls]); if (st.openings) kv.push(['Doors / windows / openings', st.openings]); if (st.rooms) kv.push([DT.ENVS[p.env] ? (DT.ENVS[p.env].sec + 's') : 'Sections', st.rooms]); kv.push(['Objects identified', st.objects]);
    const cats = p.cats.filter((c) => st.by[c.id]).map((c) => '<div class="rw"><span class="nm"><span class="dot" style="--c:' + c.color + '"></span> ' + esc(c.name) + '</span><div class="tr" style="--c:' + c.color + '"><i style="width:' + Math.round(st.by[c.id] / max * 100) + '%"></i></div><span class="nv">' + st.by[c.id] + '</span></div>').join('');
    let wh = '';
    if (p.env === 'warehouse') {
      const tiles = [['Total containers', st.containers, '#3b82f6'], ['Occupied storage areas', st.occupied, '#22c55e'], ['Available storage areas', st.available, '#9ca3af']];
      const shown = tiles.filter((t) => t[1] > 0), hidden = tiles.filter((t) => !t[1]).map((t) => t[0].toLowerCase());
      wh = '<div class="sec-title"><h2>Warehouse statistics</h2></div><div class="stat-row">' + shown.map((t) => '<div class="stat sw" style="--c:' + t[2] + '"><b>' + t[1] + '</b><span>' + t[0] + '</span></div>').join('') + '</div>'
        + (hidden.length ? '<p class="note">Not shown because none were identified in this input: ' + hidden.join(', ') + '. Occupied / available counts are derived from object category.</p>' : '<p class="note">Occupied / available counts are derived from object category (storage vs empty-space regions).</p>');
    }
    box.innerHTML = '<div class="sec-title"><h2>' + esc(p.name) + ' — analytics</h2><select id="dSel" style="width:auto">' + list.map((q) => '<option value="' + q.id + '"' + (q.id === p.id ? ' selected' : '') + '>' + esc(q.name) + '</option>').join('') + '</select></div>'
      + '<div class="two-col"><div class="card"><h3 style="font-size:15px;margin-bottom:10px">Environment statistics</h3><dl class="kv">' + kv.map((k) => '<dt>' + esc(k[0]) + '</dt><dd>' + esc(k[1]) + '</dd>').join('') + '</dl></div>'
      + '<div class="card bars"><h3 style="font-size:15px;margin-bottom:6px">Category summary</h3>' + (cats || '<p class="muted">No categorised objects.</p>') + '</div></div>' + wh
      + '<div class="sec-title"><h2>Object inventory</h2></div><div class="filters"><input id="iq" type="text" placeholder="Search name or ID…" value="' + esc(S.dash.q) + '"><select id="ic"><option value="">All categories</option>' + p.cats.map((c) => '<option value="' + esc(c.id) + '"' + (S.dash.cat === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select></div><div class="table-wrap" id="invWrap"></div>'
      + '<div class="sec-title"><h2>Saved views</h2></div><div id="viewsWrap"></div>';
    $('#dSel').onchange = (e) => { S.dash.pid = e.target.value; S.dash.q = ''; S.dash.cat = ''; renderDashboard(); };
    $('#iq').oninput = (e) => { S.dash.q = e.target.value; renderInv(p); }; $('#ic').onchange = (e) => { S.dash.cat = e.target.value; renderInv(p); };
    renderInv(p);
    const vw = $('#viewsWrap');
    vw.innerHTML = (p.views || []).length ? '<div class="proj-grid">' + p.views.map((v) => '<div class="card view-card" data-vid="' + v.id + '" style="cursor:pointer"><b>' + esc(v.name) + '</b><div class="muted">' + MODE_LABEL[v.mode] + ' · ' + ({ real: 'Realistic', arch: 'Architectural', cat: 'Category' })[v.style] + '</div></div>').join('') + '</div>' : '<div class="empty">No saved views. Open the project and use “★ Save view”.</div>';
    $$('.view-card', vw).forEach((el) => (el.onclick = () => openStored(p.id, { view: p.views.find((v) => v.id === el.dataset.vid) })));
  }
  function renderInv(p) {
    const q = S.dash.q.toLowerCase(), rows = p.objects.filter((o) => (!S.dash.cat || o.catId === S.dash.cat) && (!q || (o.name + ' ' + o.uid).toLowerCase().includes(q)));
    $('#invWrap').innerHTML = rows.length ? '<table><thead><tr><th>ID</th><th>Name</th><th>Category</th><th>Dimensions (m)</th><th>Section</th><th>Basis</th></tr></thead><tbody>'
      + rows.slice(0, 200).map((o) => { const c = catOf(p, o.catId); return '<tr data-oid="' + o.id + '"><td class="mono">' + esc(o.uid) + '</td><td>' + esc(o.name) + '</td><td><span class="tags"><span class="dot" style="--c:' + c.color + '"></span>' + esc(c.name) + '</span></td><td class="mono">' + (o.verified ? '' : '~') + dimStr(o) + '</td><td>' + esc(o.section || '—') + '</td><td>' + esc(((o.basis || '').split(':')[0])) + '</td></tr>'; }).join('')
      + '</tbody></table>' + (rows.length > 200 ? '<p class="note" style="padding:8px 12px">Showing 200 of ' + rows.length + '.</p>' : '') : '<div class="empty">No objects match.</div>';
    $$('#invWrap tr[data-oid]').forEach((el) => (el.onclick = () => openStored(p.id, { select: +el.dataset.oid })));
  }

  /* ---------- boot ---------- */
  function init() {
    DT.store.load();
    $('#heroArt').innerHTML = isoArt();
    $('#features').innerHTML = FEATURES.map((f) => '<div class="feat"><b>' + f[0] + '</b><span>' + f[1] + '</span></div>').join('');
    $('#ctaUpload').onclick = () => go('upload');
    $('#ctaSample').onclick = () => { go('upload'); useSample('warehouse', true); };
    initUpload(); bindToolbar();
    show(g.location.hash.slice(1) || 'landing');
  }
  init();
})(window);
