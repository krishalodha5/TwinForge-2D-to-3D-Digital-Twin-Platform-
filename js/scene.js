/* Three.js viewer: builds the 3D scene from a project model and provides navigation, picking and display modes. */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});
  const T = g.THREE;

  /* ---------- procedural textures ---------- */
  const texCache = {};
  function baseTex(key, size, draw) {
    if (!texCache[key]) {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      draw(c.getContext('2d'), size);
      const t = new T.CanvasTexture(c);
      t.wrapS = t.wrapT = T.RepeatWrapping; t.encoding = T.sRGBEncoding; t.anisotropy = 4;
      texCache[key] = t;
    }
    return texCache[key];
  }
  function tiled(key, size, draw, rx, ry) {
    rx = Math.max(0.5, Math.round(rx * 2) / 2); ry = Math.max(0.5, Math.round(ry * 2) / 2);
    const k = key + '|' + rx + '|' + ry;
    if (!texCache[k]) { const t = baseTex(key, size, draw).clone(); t.needsUpdate = true; t.repeat.set(rx, ry); texCache[k] = t; }
    return texCache[k];
  }
  const noise = (ctx, s, n, a) => { for (let i = 0; i < n; i++) { ctx.fillStyle = 'rgba(' + (Math.random() < 0.5 ? '0,0,0,' : '255,255,255,') + (Math.random() * a).toFixed(3) + ')'; ctx.fillRect(Math.random() * s, Math.random() * s, 1 + Math.random() * 2, 1 + Math.random() * 2); } };
  const drawCorrugated = (col) => (ctx, s) => { ctx.fillStyle = col; ctx.fillRect(0, 0, s, s); for (let x = 0; x < s; x += 8) { ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(x, 0, 3, s); ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(x + 4, 0, 2, s); } noise(ctx, s, 400, 0.12); };
  const drawCardboard = (ctx, s) => { ctx.fillStyle = '#b98b5a'; ctx.fillRect(0, 0, s, s); ctx.strokeStyle = 'rgba(60,35,10,.55)'; ctx.lineWidth = 3; for (let i = 0; i <= s; i += s / 2) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, s); ctx.moveTo(0, i); ctx.lineTo(s, i); ctx.stroke(); } ctx.fillStyle = 'rgba(230,220,200,.55)'; ctx.fillRect(s * 0.1, s * 0.1, s * 0.3, s * 0.1); noise(ctx, s, 300, 0.1); };
  const drawBurlap = (ctx, s) => { ctx.fillStyle = '#c6ad74'; ctx.fillRect(0, 0, s, s); for (let y = 0; y < s; y += 4) { ctx.fillStyle = 'rgba(80,55,20,.18)'; ctx.fillRect(0, y, s, 1); } for (let x = 0; x < s; x += 4) { ctx.fillStyle = 'rgba(80,55,20,.12)'; ctx.fillRect(x, 0, 1, s); } noise(ctx, s, 500, 0.12); };
  const drawTiles = (base, grout) => (ctx, s) => { ctx.fillStyle = grout; ctx.fillRect(0, 0, s, s); ctx.fillStyle = base; const t = s / 4; for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) ctx.fillRect(x * t + 1, y * t + 1, t - 2, t - 2); noise(ctx, s, 120, 0.05); };
  const drawWood = (col) => (ctx, s) => { ctx.fillStyle = col; ctx.fillRect(0, 0, s, s); for (let y = 0; y < s; y += 16) { ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fillRect(0, y, s, 1); ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(0, y + 2, s, 3); } noise(ctx, s, 300, 0.1); };
  const drawSteel = (col) => (ctx, s) => { ctx.fillStyle = col; ctx.fillRect(0, 0, s, s); for (let y = 0; y < s; y += 2) { ctx.fillStyle = 'rgba(255,255,255,' + (Math.random() * 0.06).toFixed(3) + ')'; ctx.fillRect(0, y, s, 1); } ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(0, s - 6, s, 6); noise(ctx, s, 200, 0.1); };
  const drawHazard = (a, b) => (ctx, s) => { ctx.fillStyle = a; ctx.fillRect(0, 0, s, s); ctx.fillStyle = b; for (let i = -s; i < s * 2; i += 32) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + 16, 0); ctx.lineTo(i + 16 + s, s); ctx.lineTo(i + s, s); ctx.fill(); } };
  const drawEmpty = (ctx, s) => { ctx.fillStyle = '#aab0ba'; ctx.fillRect(0, 0, s, s); ctx.strokeStyle = '#f1f5f9'; ctx.lineWidth = 8; ctx.setLineDash([24, 16]); ctx.strokeRect(8, 8, s - 16, s - 16); };

  const drawPlaster = (col) => (ctx, s) => { ctx.fillStyle = col; ctx.fillRect(0, 0, s, s); for (let i = 0; i < 2600; i++) { const r = Math.random() * 3 + 0.5; ctx.fillStyle = 'rgba(' + (Math.random() < 0.5 ? '0,0,0,' : '255,255,255,') + (Math.random() * 0.035).toFixed(3) + ')'; ctx.beginPath(); ctx.arc(Math.random() * s, Math.random() * s, r, 0, 6.3); ctx.fill(); } };
  const drawGrass = (ctx, s) => { ctx.fillStyle = '#4c6b34'; ctx.fillRect(0, 0, s, s); for (let i = 0; i < 9000; i++) { const g2 = 70 + Math.random() * 70 | 0; ctx.fillStyle = 'rgba(' + (40 + Math.random() * 40 | 0) + ',' + g2 + ',' + (25 + Math.random() * 25 | 0) + ',' + (0.25 + Math.random() * 0.5).toFixed(2) + ')'; ctx.fillRect(Math.random() * s, Math.random() * s, 1, 2 + Math.random() * 3); } };
  const drawAsphalt = (ctx, s) => { ctx.fillStyle = '#4b4f55'; ctx.fillRect(0, 0, s, s); noise(ctx, s, 6000, 0.25); };
  /* real-scale floor patterns (ppm = canvas pixels per metre) */
  const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(4, Math.round(w)); c.height = Math.max(4, Math.round(h)); return c; };
  function woodPattern(ppm, base) {
    const L = 2.4, Wd = 0.18, n = 5, c = mkCanvas(L * ppm, n * Wd * ppm), x = c.getContext('2d'), cw = c.width, rh = c.height / n;
    const col = new T.Color(base);
    for (let r = 0; r < n; r++) {
      let pos = Math.random() * cw;
      const lens = []; let acc = 0; while (acc < cw - 0.5 * ppm) { const l = (0.7 + Math.random() * 0.9) * ppm; lens.push(Math.min(l, cw - acc)); acc += l; } lens[lens.length - 1] += cw - acc;
      for (const l of lens) {
        const v = (Math.random() - 0.5) * 0.16, cc = col.clone().offsetHSL((Math.random() - 0.5) * 0.015, (Math.random() - 0.5) * 0.08, v);
        for (const off of [0, -cw]) {
          const x0 = pos + off; if (x0 > cw || x0 + l < 0) continue;
          x.fillStyle = '#' + cc.getHexString(); x.fillRect(x0, r * rh, l, rh);
          for (let k = 0; k < 7; k++) { x.strokeStyle = 'rgba(60,35,15,' + (0.05 + Math.random() * 0.09).toFixed(3) + ')'; x.lineWidth = 0.6 + Math.random(); x.beginPath(); const yy = r * rh + Math.random() * rh; x.moveTo(x0, yy); for (let t = 0; t <= l; t += l / 6) x.lineTo(x0 + t, yy + Math.sin(t * 0.05 + k) * rh * 0.06); x.stroke(); }
          x.fillStyle = 'rgba(40,24,10,.45)'; x.fillRect(x0, r * rh, 1, rh);
        }
        pos = (pos + l) % cw;
      }
      x.fillStyle = 'rgba(40,24,10,.5)'; x.fillRect(0, r * rh, cw, 1);
    }
    return c;
  }
  function tilePattern(ppm, size, base, grout, vary) {
    const k = Math.max(1, Math.round(size * ppm)), c = mkCanvas(k * 2, k * 2), x = c.getContext('2d'), col = new T.Color(base);
    x.fillStyle = grout; x.fillRect(0, 0, c.width, c.height);
    const gw2 = Math.max(1, Math.round(0.004 * ppm));
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) { x.fillStyle = '#' + col.clone().offsetHSL(0, 0, (Math.random() - 0.5) * vary).getHexString(); x.fillRect(i * k + gw2, j * k + gw2, k - gw2 * 2, k - gw2 * 2); }
    noise(x, c.width, c.width * 6, 0.05);
    return c;
  }
  function concretePattern(ppm) {
    const k = Math.round(3 * ppm), c = mkCanvas(k, k), x = c.getContext('2d');
    x.fillStyle = '#9a9a96'; x.fillRect(0, 0, k, k);
    for (let i = 0; i < 60; i++) { const r = Math.random() * k * 0.2; const gr = x.createRadialGradient(0, 0, 0, 0, 0, r); const a = (Math.random() * 0.07).toFixed(3); gr.addColorStop(0, Math.random() < 0.5 ? 'rgba(0,0,0,' + a + ')' : 'rgba(255,255,255,' + a + ')'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.save(); x.translate(Math.random() * k, Math.random() * k); x.fillStyle = gr; x.fillRect(-r, -r, r * 2, r * 2); x.restore(); }
    noise(x, k, k * 20, 0.08); x.fillStyle = 'rgba(0,0,0,.25)'; x.fillRect(0, 0, k, 1); x.fillRect(0, 0, 1, k);
    return c;
  }
  function carpetPattern(ppm) { const k = Math.round(1 * ppm), c = mkCanvas(k, k), x = c.getContext('2d'); x.fillStyle = '#8b8f96'; x.fillRect(0, 0, k, k); noise(x, k, k * k * 0.6, 0.12); return c; }

  const hash = (n) => { let x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const CONTAINER_COLORS = ['#35649f', '#8a3434', '#3d7550', '#a0702c', '#59687a', '#2d7f86'];

  DT.createViewer = function (host, cb) {
    cb = cb || {};
    const renderer = new T.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(g.devicePixelRatio || 1, 2));
    renderer.outputEncoding = T.sRGBEncoding;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
    renderer.localClippingEnabled = true;
    renderer.toneMapping = T.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
    let envTex = null;
    try { if (T.RoomEnvironment && T.PMREMGenerator) { const pm = new T.PMREMGenerator(renderer); envTex = pm.fromScene(new T.RoomEnvironment(), 0.04).texture; pm.dispose(); } } catch (er) { envTex = null; }
    host.appendChild(renderer.domElement);
    renderer.domElement.style.touchAction = 'none';

    const scene = new T.Scene();
    scene.background = new T.Color('#0a101c');
    const camera = new T.PerspectiveCamera(50, 1, 0.05, 1500);
    camera.rotation.order = 'YXZ';
    const controls = new T.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true; controls.dampingFactor = 0.1; controls.screenSpacePanning = false;

    const hemi = new T.HemisphereLight(0xcfe0ff, 0x1a2230, 0.95); scene.add(hemi);
    const amb = new T.AmbientLight(0xffffff, 0.22); scene.add(amb);
    const sun = new T.DirectionalLight(0xffffff, 0.85); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; scene.add(sun, sun.target);

    const root = new T.Group(); scene.add(root);
    const sky = (function () {
      const geo = new T.SphereGeometry(1, 32, 16), cols = [], pos = geo.attributes.position, top = new T.Color('#5f9ad6'), hor = new T.Color('#dceaf6'), gnd = new T.Color('#c9d6c0');
      for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); const c = y > 0 ? hor.clone().lerp(top, Math.pow(y, 0.6)) : hor.clone().lerp(gnd, Math.min(1, -y * 4)); cols.push(c.r, c.g, c.b); }
      geo.setAttribute('color', new T.Float32BufferAttribute(cols, 3));
      const m = new T.Mesh(geo, new T.MeshBasicMaterial({ vertexColors: true, side: T.BackSide, depthWrite: false, fog: false, toneMapped: false }));
      m.userData.pick = false; m.renderOrder = -1; m.visible = false; scene.add(m); return m;
    })();
    let lamps = null, roomSeg = null;
    const fx = new T.Group(); scene.add(fx); // helpers: selection, avatar, isolate stage
    const clip = new T.Plane(new T.Vector3(0, -1, 0), 100);

    /* selection / hover visuals */
    const boxGeo = new T.BoxGeometry(1, 1, 1), boxEdges = new T.EdgesGeometry(boxGeo);
    function mkSel(color, op) {
      const grp = new T.Group();
      const m = new T.Mesh(boxGeo, new T.MeshBasicMaterial({ color, transparent: true, opacity: op, depthWrite: false })); m.userData.pick = false;
      const l = new T.LineSegments(boxEdges, new T.LineBasicMaterial({ color, transparent: true, opacity: 0.95 })); l.userData.pick = false;
      grp.add(m, l); grp.visible = false; grp.userData.mesh = m; fx.add(grp); return grp;
    }
    const selVis = mkSel(0x22d3ee, 0.16), hovVis = mkSel(0xffffff, 0.06);
    const avatar = new T.Group();
    { const bodyM = new T.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x0e7490, roughness: 0.5 });
      const b = new T.Mesh(new T.CylinderGeometry(0.22, 0.26, 1.25, 16), bodyM); b.position.y = 0.65;
      const h = new T.Mesh(new T.SphereGeometry(0.2, 16, 12), bodyM); h.position.y = 1.45;
      const nose = new T.Mesh(new T.BoxGeometry(0.08, 0.08, 0.2), new T.MeshStandardMaterial({ color: 0xffffff })); nose.position.set(0, 1.45, -0.22);
      avatar.add(b, h, nose); avatar.traverse((o) => { o.userData.pick = false; o.castShadow = true; }); avatar.visible = false; fx.add(avatar); }
    const stage = new T.Mesh(new T.CylinderGeometry(1, 1, 0.04, 48), new T.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.8 }));
    stage.userData.pick = false; stage.visible = false; stage.receiveShadow = true; fx.add(stage);

    /* materials shared per style */
    const ARCH_OBJ = new T.MeshStandardMaterial({ color: '#e7ecf3', roughness: 0.95 });
    const ARCH_WALL = new T.MeshStandardMaterial({ color: '#fbfcfe', roughness: 1 });
    const ARCH_GLASS = new T.MeshStandardMaterial({ color: '#9ec9ff', transparent: true, opacity: 0.3, roughness: 0.1 });
    const CAT_GHOST = new T.MeshStandardMaterial({ color: '#64748b', transparent: true, opacity: 0.32, depthWrite: false, roughness: 1 });
    const catMats = {};
    const catMat = (id) => {
      const c = st.cats[id];
      if (!c) return ARCH_OBJ;
      if (id === 'structure') return CAT_GHOST;
      if (!catMats[id]) catMats[id] = new T.MeshStandardMaterial({ color: c.color, emissive: c.color, emissiveIntensity: 0.14, roughness: 0.6 });
      return catMats[id];
    };

    /* state */
    const st = {
      mode: 'orbit', style: 'real', cut: null, section: null, isolate: null, hidden: new Set(), showEst: false, showCeil: false,
      showOverlay: false, selected: null, spin: false, cats: {}, drawing: false,
    };
    let drawStart = null, drawCol = 0x22d3ee, depthMesh = null;
    let proj = null, bounds = null, entries = new Map(), colliders = [], floorMesh = null, ceilMesh = null, groundMesh = null, gridHelper = null, overlayMesh = null, photoMesh = null;
    const fp = { x: 0, z: 0, yaw: 0, pitch: 0, dist: 4.5 };
    let tween = null, lastT = performance.now(), running = false, hoverId = null;
    const keys = {};

    /* ---------- build ---------- */
    function disposeRoot() {
      [root].forEach((r) => { r.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); while (r.children.length) r.remove(r.children[0]); });
      entries = new Map(); floorMesh = ceilMesh = groundMesh = gridHelper = overlayMesh = photoMesh = depthMesh = null;
    }

    function load(p) {
      proj = p; disposeRoot();
      st.cats = {}; p.cats.forEach((c) => (st.cats[c.id] = c));
      Object.keys(catMats).forEach((k) => delete catMats[k]);
      st.selected = null; st.isolate = null; st.section = null; st.cut = null; st.hidden = new Set(); selVis.visible = hovVis.visible = false; stage.visible = false;
      computeBounds();
      roomSeg = p.kind === 'floorplan' ? segmentRooms() : null;
      buildFloor(); buildGround(); buildLamps();
      p.objects.forEach((o) => buildEntry(o));
      if (p.kind === 'photo') { if (p.photo && p.photo.depth) buildDepthMesh(); else buildPhoto(); }
      rebuildColliders(); setupLights(); applyStyle(); applyVis();
      placeAvatar(p.spawn ? p.spawn.x : 0, p.spawn ? p.spawn.z : 0, (p.spawn && p.spawn.yaw) || 0, true);
      setOverlay(st.showOverlay);
      setMode('orbit', { instant: true });
      resize();
    }

    function computeBounds() {
      const { gw, gh, cellM } = proj.grid;
      let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
      proj.floor.forEach((r) => { x0 = Math.min(x0, r[0]); z0 = Math.min(z0, r[1]); x1 = Math.max(x1, r[2] + 1); z1 = Math.max(z1, r[3] + 1); });
      if (x0 > x1) { x0 = 0; z0 = 0; x1 = gw; z1 = gh; }
      bounds = { x0: (x0 - gw / 2) * cellM, x1: (x1 - gw / 2) * cellM, z0: (z0 - gh / 2) * cellM, z1: (z1 - gh / 2) * cellM };
      bounds.cx = (bounds.x0 + bounds.x1) / 2; bounds.cz = (bounds.z0 + bounds.z1) / 2;
      bounds.sx = bounds.x1 - bounds.x0; bounds.sz = bounds.z1 - bounds.z0; bounds.R = Math.max(bounds.sx, bounds.sz, 4);
    }

    /* rooms for materials and lamps: floor cells split by walls and openings */
    function segmentRooms() {
      const { gw, gh, cellM } = proj.grid, fl = new Uint8Array(gw * gh), block = new Uint8Array(gw * gh), lab = new Int32Array(gw * gh).fill(-1);
      let tint = null; try { if (proj.floorTint) tint = DT.ai.unb64(proj.floorTint.data); } catch (er) { tint = null; }
      proj.floor.forEach((r) => { for (let y = r[1]; y <= r[3]; y++) for (let x = r[0]; x <= r[2]; x++) fl[y * gw + x] = 1; });
      const cell = (v, n, half) => Math.max(0, Math.min(n - 1, Math.floor(v / cellM + half)));
      proj.objects.forEach((o) => { if ((o.type === 'wall' || o.type === 'opening') && o.rot) DT.layout.rasterObj(proj.grid, o, cellM * 0.75, (c) => { block[c] = 1; }); });
      proj.objects.forEach((o) => { if ((o.type !== 'wall' && o.type !== 'opening') || o.rot) return; const x0 = cell(o.x - o.w / 2, gw, gw / 2), x1 = cell(o.x + o.w / 2 - 1e-6, gw, gw / 2), y0 = cell(o.z - o.d / 2, gh, gh / 2), y1 = cell(o.z + o.d / 2 - 1e-6, gh, gh / 2); for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) block[y * gw + x] = 1; });
      const rooms = [];
      for (let i0 = 0; i0 < gw * gh; i0++) {
        if (!fl[i0] || block[i0] || lab[i0] >= 0) continue;
        const id = rooms.length, q = [i0], rm = { id, cells: [], x0: gw, y0: gh, x1: 0, y1: 0, kinds: {} }; lab[i0] = id;
        for (let h = 0; h < q.length; h++) { const c = q[h], x = c % gw, y = (c - x) / gw; rm.cells.push(c); if (x < rm.x0) rm.x0 = x; if (x > rm.x1) rm.x1 = x; if (y < rm.y0) rm.y0 = y; if (y > rm.y1) rm.y1 = y;
          for (const j of [x > 0 ? c - 1 : -1, x < gw - 1 ? c + 1 : -1, y > 0 ? c - gw : -1, y < gh - 1 ? c + gw : -1]) if (j >= 0 && fl[j] && !block[j] && lab[j] < 0) { lab[j] = id; q.push(j); } }
        rm.area = rm.cells.length * cellM * cellM; rooms.push(rm);
      }
      proj.objects.forEach((o) => { if (o.type === 'wall' || o.type === 'opening') return; const c = cell(o.z, gh, gh / 2) * gw + cell(o.x, gw, gw / 2); const id = lab[c]; if (id >= 0) { const k = o.kind || o.catId; rooms[id].kinds[k] = (rooms[id].kinds[k] || 0) + 1; } });
      rooms.forEach((r) => {
        const k = r.kinds;
        r.type = k.car || k.vehicle ? 'garage' : (k.toilet || k.bathtub || k.shower) && r.area <= 14 ? 'bath' : k.counter && r.area < 30 ? 'kitchen' : r.area < 1.2 ? 'closet' : 'living';
        r.cx = ((r.x0 + r.x1 + 1) / 2 - gw / 2) * cellM; r.cz = ((r.y0 + r.y1 + 1) / 2 - gh / 2) * cellM;
        // rooms typed by the AI (kitchen, bathroom, garage…) set the floor material directly
        const typed = proj.rooms.filter((pr) => pr.ftype && lab[cell(pr.cz, gh, gh / 2) * gw + cell(pr.cx, gw, gw / 2)] === r.id);
        if (typed.length) r.type = typed[0].ftype;
        if (false) {
          // floor colour as drawn in the picture: median over the room
          const ch = [0, 1, 2].map((q) => { const v = r.cells.map((c) => tint[c * 3 + q]).sort((a, b) => a - b); return v[v.length >> 1]; });
          const col = new T.Color(ch[0] / 255, ch[1] / 255, ch[2] / 255), hsl = {}; col.getHSL(hsl);
          r.tint = '#' + col.getHexString();
          if (hsl.l > 0.55 && (hsl.s < 0.12 || (hsl.h > 0.45 && hsl.h < 0.75))) r.type = r.area <= 14 ? 'bath' : 'tile'; // grey / blue-grey: tiles
          else if (hsl.h < 0.14 && hsl.s > 0.12) r.type = hsl.l < 0.82 ? 'wood' : 'stone'; // browns: wood; pale beige: stone tiles
        }
      });
      return { rooms, lab, block, fl, tint: tint && tint.length === gw * gh * 3 ? tint : null };
    }

    function maskCanvas(withTiles) {
      const { gw, gh, cellM } = proj.grid;
      const cx0 = Math.round((bounds.x0 / cellM) + gw / 2), cz0 = Math.round((bounds.z0 / cellM) + gh / 2);
      const cw = Math.round(bounds.sx / cellM), ch = Math.round(bounds.sz / cellM);
      const px = Math.max(2, Math.min(12, Math.floor(2048 / Math.max(cw, ch))));
      const c = document.createElement('canvas'); c.width = cw * px; c.height = ch * px;
      const ctx = c.getContext('2d');
      const env = DT.ENVS[proj.env] || DT.ENVS.generic;
      const photo = proj.kind === 'photo' && proj.photo;
      ctx.fillStyle = withTiles ? (photo ? proj.photo.floor : env.floor) : '#ffffff';
      proj.floor.forEach((r) => ctx.fillRect((r[0] - cx0) * px, (r[1] - cz0) * px, (r[2] - r[0] + 1) * px, (r[3] - r[1] + 1) * px));
      if (withTiles && !photo) {
        const ppm = px / cellM, pat = (cv) => ctx.createPattern(cv, 'repeat');
        const homey = proj.env === 'house' || proj.env === 'generic' || proj.env === 'office';
        const P = {
          living: proj.env === 'office' ? pat(carpetPattern(ppm)) : homey ? pat(woodPattern(ppm, '#a87a4f')) : pat(concretePattern(ppm)),
          bath: pat(tilePattern(ppm, 0.3, '#e9e6df', '#b9b4aa', 0.05)), kitchen: pat(tilePattern(ppm, 0.6, '#d9d2c3', '#a49b8a', 0.06)),
          garage: pat(concretePattern(ppm)), closet: homey ? pat(woodPattern(ppm, '#9a7048')) : pat(concretePattern(ppm)),
        };
        ctx.save(); ctx.globalCompositeOperation = 'source-atop';
        ctx.fillStyle = P.living; ctx.fillRect(0, 0, c.width, c.height);
        (roomSeg ? roomSeg.rooms : []).forEach((r) => {
          if (r.type === 'living' || (roomSeg.tint && r.type !== 'garage')) return;
          let fs = P[r.type] || P.living;
          if (r.tint && (r.type === 'wood' || r.type === 'stone' || r.type === 'tile' || r.type === 'bath')) {
            const key = r.type + r.tint; if (!P[key]) { const tc = new T.Color(r.tint); P[key] = r.type === 'wood' ? pat(woodPattern(ppm, '#' + tc.clone().offsetHSL(0, 0.05, -0.12).getHexString())) : pat(tilePattern(ppm, r.type === 'bath' ? 0.3 : 0.6, r.tint, '#' + tc.clone().offsetHSL(0, 0, -0.18).getHexString(), 0.04)); }
            fs = P[key];
          }
          ctx.fillStyle = fs; ctx.beginPath();
          const set = new Set(r.cells);
          for (let y = r.y0; y <= r.y1; y++) { let x = r.x0; while (x <= r.x1) { if (set.has(y * gw + x)) { const s0 = x; while (x <= r.x1 && set.has(y * gw + x)) x++; ctx.rect((s0 - cx0) * px, (y - cz0) * px, (x - s0) * px, px); } else x++; } }
          ctx.fill();
        });
        // rendered plans: paint each floor area with a material matching the colour drawn in the picture
        if (roomSeg && roomSeg.tint) {
          const tm = roomSeg.tint, N = gw * gh, lab = new Int8Array(N).fill(-1), fl = roomSeg.fl, block = roomSeg.block;
          const sm = new Float32Array(N * 3);
          for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const c = y * gw + x; if (!fl[c]) continue; for (let q = 0; q < 3; q++) { const v = []; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < gw && yy < gh && fl[yy * gw + xx]) v.push(tm[(yy * gw + xx) * 3 + q]); } v.sort((a, b) => a - b); sm[c * 3 + q] = v[v.length >> 1]; } }
          // k-means on floor colours
          const pts = []; for (let c = 0; c < N; c++) if (fl[c] && !block[c]) pts.push(c);
          const K = 4, cen = []; for (let i = 0; i < K; i++) { const c = pts[Math.floor((i + 0.5) / K * pts.length)] || 0; cen.push([sm[c * 3], sm[c * 3 + 1], sm[c * 3 + 2]]); }
          const near = (c) => { let b = 0, bd = 1e9; for (let i = 0; i < K; i++) { const d2 = (sm[c * 3] - cen[i][0]) ** 2 + (sm[c * 3 + 1] - cen[i][1]) ** 2 + (sm[c * 3 + 2] - cen[i][2]) ** 2; if (d2 < bd) { bd = d2; b = i; } } return b; };
          for (let it = 0; it < 8; it++) { const acc = cen.map(() => [0, 0, 0, 0]); for (const c of pts) { const b = near(c); acc[b][0] += sm[c * 3]; acc[b][1] += sm[c * 3 + 1]; acc[b][2] += sm[c * 3 + 2]; acc[b][3]++; } acc.forEach((a, i) => { if (a[3]) cen[i] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; }); }
          for (let c = 0; c < N; c++) if (fl[c]) lab[c] = near(c);
          // small patches (furniture, labels) take the colour of the floor around them
          for (let pass = 0; pass < 3; pass++) {
            const seen = new Uint8Array(N);
            for (let c0 = 0; c0 < N; c0++) {
              if (!fl[c0] || seen[c0]) continue; const L = lab[c0], q = [c0], nb = {}; seen[c0] = 1;
              for (let h = 0; h < q.length; h++) { const c = q[h], x = c % gw, y = (c - x) / gw; for (const j of [x > 0 ? c - 1 : -1, x < gw - 1 ? c + 1 : -1, y > 0 ? c - gw : -1, y < gh - 1 ? c + gw : -1]) { if (j < 0 || !fl[j]) continue; if (lab[j] === L) { if (!seen[j]) { seen[j] = 1; q.push(j); } } else nb[lab[j]] = (nb[lab[j]] || 0) + 1; } }
              if (q.length * cellM * cellM < 1.5) { let bl = -1, bn = 0; for (const kk in nb) if (nb[kk] > bn) { bn = nb[kk]; bl = +kk; } if (bl >= 0) q.forEach((c) => { lab[c] = bl; }); }
            }
          }
          const mats = cen.map((cc) => {
            const col = new T.Color(cc[0] / 255, cc[1] / 255, cc[2] / 255), hsl = {}; col.getHSL(hsl); const hex = '#' + col.getHexString(), dk = '#' + col.clone().offsetHSL(0, 0, -0.18).getHexString();
            if (hsl.l > 0.5 && (hsl.s < 0.1 || (hsl.h > 0.45 && hsl.h < 0.75))) return pat(tilePattern(ppm, 0.3, hex, dk, 0.04)); // grey / blue-grey: bathroom-style tiles
            if (hsl.h < 0.15 && hsl.s > 0.15 && hsl.l < 0.72) return pat(woodPattern(ppm, '#' + col.clone().offsetHSL(0, 0.05, -0.05).getHexString())); // brown: wood
            return pat(tilePattern(ppm, 0.6, hex, dk, 0.03)); // pale beige / stone: large tiles
          });
          for (let i = 0; i < K; i++) {
            ctx.fillStyle = mats[i]; ctx.beginPath();
            for (let y = 0; y < gh; y++) { let x = 0; while (x < gw) { if (lab[y * gw + x] === i) { const s0 = x; while (x < gw && lab[y * gw + x] === i) x++; ctx.rect((s0 - cx0) * px, (y - cz0) * px, (x - s0) * px, px); } else x++; } }
            ctx.fill();
          }
        }
        // baked contact shadows along walls and under furniture
        const ao = document.createElement('canvas'); ao.width = c.width; ao.height = c.height; const a = ao.getContext('2d');
        a.filter = 'blur(' + Math.max(2, Math.round(0.16 * ppm)) + 'px)';
        proj.objects.forEach((o) => {
          if (o.type === 'opening' || o.type === 'zone') return;
          a.fillStyle = o.type === 'wall' ? 'rgba(0,0,0,1)' : 'rgba(0,0,0,.55)';
          const sh = o.type === 'wall' ? 0 : 0.04;
          if (o.rot) { // rotated footprint: draw in the object's own frame (canvas y = world z, so the angle flips sign)
            a.save(); a.translate((o.x / cellM + gw / 2 - cx0) * px, (o.z / cellM + gh / 2 - cz0) * px); a.rotate(-o.rot);
            a.fillRect(-(o.w / 2 + sh) / cellM * px, -(o.d / 2 + sh) / cellM * px, (o.w + sh * 2) / cellM * px, (o.d + sh * 2) / cellM * px); a.restore();
            return;
          }
          a.fillRect(((o.x - o.w / 2 - sh) / cellM + gw / 2 - cx0) * px, ((o.z - o.d / 2 - sh) / cellM + gh / 2 - cz0) * px, (o.w + sh * 2) / cellM * px, (o.d + sh * 2) / cellM * px);
        });
        ctx.globalAlpha = 0.42; ctx.drawImage(ao, 0, 0); ctx.globalAlpha = 1;
        ctx.restore();
      } else if (withTiles) {
        ctx.globalCompositeOperation = 'source-atop';
        for (let i = 0; i < 5000; i++) { ctx.fillStyle = 'rgba(' + (Math.random() < 0.5 ? '0,0,0,' : '255,255,255,') + (Math.random() * 0.07).toFixed(3) + ')'; ctx.fillRect(Math.random() * c.width, Math.random() * c.height, 2 + Math.random() * 6, 2 + Math.random() * 6); }
        ctx.globalCompositeOperation = 'source-over';
      }
      const t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding; t.anisotropy = 8;
      return t;
    }

    /* warm ceiling lamps, one per room, so interiors are lit like a real home */
    function buildLamps() {
      lamps = new T.Group(); lamps.userData.pick = false;
      if (!roomSeg || proj.kind !== 'floorplan') { root.add(lamps); return; }
      const H = proj.wallH, disc = new T.CircleGeometry(0.2, 24); disc.rotateX(Math.PI / 2);
      const glow = new T.MeshStandardMaterial({ color: '#ffffff', emissive: '#fff3dc', emissiveIntensity: 1.4, side: T.DoubleSide });
      const big = roomSeg.rooms.filter((r) => r.area >= 2).sort((a, b) => b.area - a.area);
      let nl = 0;
      big.forEach((r) => {
        const spots = [];
        if (r.area > 80) { // large halls: a grid of high-bay lamps
          const { gw, gh, cellM } = proj.grid, set = new Set(r.cells), step = H > 5 ? 8 : 5;
          const xa = ((r.x0 - gw / 2) * cellM), xb = ((r.x1 + 1 - gw / 2) * cellM), za = ((r.y0 - gh / 2) * cellM), zb = ((r.y1 + 1 - gh / 2) * cellM);
          for (let x = xa + step / 2; x < xb; x += step) for (let z = za + step / 2; z < zb; z += step) { const c = Math.floor(z / cellM + gh / 2) * gw + Math.floor(x / cellM + gw / 2); if (set.has(c) && spots.length < 40) spots.push([x, z]); }
        }
        if (!spots.length) spots.push([r.cx, r.cz]);
        spots.forEach(([x, z], j) => {
          const m = new T.Mesh(disc, glow); m.position.set(x, H - 0.02, z); m.userData.pick = false; if (H > 5) m.scale.setScalar(1.6); lamps.add(m);
          if (nl < 8 && (j % Math.max(1, Math.ceil(spots.length / 4)) === 0)) { const L = new T.PointLight(0xffe7c4, H > 5 ? 0.9 : 0.55, Math.max(6, H > 5 ? 22 : Math.sqrt(r.area) * 2.2), 2); L.position.set(x, H - 0.35, z); L.userData.base = H > 5 ? 0.9 : 0.55; lamps.add(L); nl++; }
        });
      });
      root.add(lamps);
    }

    function buildFloor() {
      const t = maskCanvas(true);
      floorMesh = new T.Mesh(new T.PlaneGeometry(bounds.sx, bounds.sz),
        new T.MeshStandardMaterial({ map: t, alphaTest: 0.5, roughness: 0.9, metalness: 0.02 }));
      floorMesh.rotation.x = -Math.PI / 2; floorMesh.position.set(bounds.cx, 0, bounds.cz); floorMesh.receiveShadow = true;
      if (roomSeg && roomSeg.tint) floorMesh.material.color.set('#cfcac4'); // picture colours are bright; keep them from washing out under the sun
      floorMesh.userData = { floor: true, flat: new T.MeshStandardMaterial({ map: t, alphaTest: 0.5, roughness: 1, color: 0xb8c2d0 }), real: floorMesh.material };
      root.add(floorMesh);
      const t2 = maskCanvas(false);
      ceilMesh = new T.Mesh(new T.PlaneGeometry(bounds.sx, bounds.sz), new T.MeshStandardMaterial({ map: t2, alphaTest: 0.5, color: proj.kind === 'photo' && proj.photo ? proj.photo.ceil : '#e9edf3', side: T.BackSide, roughness: 1 }));
      ceilMesh.rotation.x = -Math.PI / 2; ceilMesh.position.set(bounds.cx, proj.wallH, bounds.cz); ceilMesh.userData = { pick: false, ceiling: true };
      root.add(ceilMesh);
      const eg = new T.EdgesGeometry(new T.PlaneGeometry(bounds.sx, bounds.sz));
      const el = new T.LineSegments(eg, new T.LineBasicMaterial({ color: 0xfbbf24 })); el.visible = false; el.userData = { est: true, pick: false }; ceilMesh.add(el);
    }

    function buildGround() {
      const R = bounds.R;
      groundMesh = new T.Mesh(new T.PlaneGeometry(R * 6, R * 6), new T.MeshStandardMaterial({ color: '#0e1626', roughness: 1 }));
      const outdoorTex = (proj.env === 'warehouse' || proj.env === 'factory') ? tiled('asphalt', 256, drawAsphalt, R * 6 / 6, R * 6 / 6) : tiled('grass', 256, drawGrass, R * 6 / 3, R * 6 / 3);
      groundMesh.userData.realMap = outdoorTex;
      groundMesh.rotation.x = -Math.PI / 2; groundMesh.position.set(bounds.cx, -0.03, bounds.cz); groundMesh.receiveShadow = true; groundMesh.userData.pick = false;
      root.add(groundMesh);
      gridHelper = new T.GridHelper(R * 3, Math.round(R * 3 / 2), 0x1d3050, 0x14213a); gridHelper.position.set(bounds.cx, -0.02, bounds.cz); gridHelper.userData.pick = false; root.add(gridHelper);
    }

    function setupLights() {
      const R = bounds.R;
      sun.position.set(bounds.cx + R * 0.5, R * 1.1, bounds.cz + R * 0.35); sun.target.position.set(bounds.cx, 0, bounds.cz);
      const s = R * 0.75; Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: R * 4 }); sun.shadow.camera.updateProjectionMatrix();
      sun.shadow.mapSize.set(R > 40 ? 4096 : 2048, R > 40 ? 4096 : 2048);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    }

    function buildPhoto() {
      const back = proj.objects.find((o) => o.basis === 'photo-shell' && /Back/.test(o.name));
      if (!back || !proj.photo || !proj.photo.url) return;
      const tex = new T.TextureLoader().load(proj.photo.url, () => cb.onChange && cb.onChange('photo'));
      tex.encoding = T.sRGBEncoding;
      photoMesh = new T.Mesh(new T.PlaneGeometry(proj.photo.pw, proj.photo.ph), new T.MeshBasicMaterial({ map: tex }));
      photoMesh.position.set(back.x, proj.photo.ph / 2, back.z + 0.07);
      photoMesh.userData = { objId: back.id };
      root.add(photoMesh);
    }

    const depthMode = () => !!(proj && proj.photo && proj.photo.depth);
    function buildDepthMesh() {
      const ph = proj.photo, d = ph.depth, a = DT.ai.unb64(d.data), nx = d.w, ny = d.h;
      const pos = new Float32Array(nx * ny * 3), uv = new Float32Array(nx * ny * 2), zs = new Float32Array(nx * ny);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i, z = DT.ai.zOf(ph, a[k] / 255), u = i / (nx - 1), v = j / (ny - 1), w = DT.ai.toWorld(ph, u, v, z);
        pos[k * 3] = w.x; pos[k * 3 + 1] = w.y; pos[k * 3 + 2] = w.z; uv[k * 2] = u; uv[k * 2 + 1] = 1 - v; zs[k] = z;
      }
      const idx = [];
      for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
        const a0 = j * nx + i, b0 = a0 + 1, c0 = a0 + nx, d0 = c0 + 1, zz = [zs[a0], zs[b0], zs[c0], zs[d0]];
        if (Math.max.apply(null, zz) / Math.min.apply(null, zz) > 1.3) continue; // depth edge: leave a gap instead of a stretched sheet
        idx.push(a0, c0, b0, b0, c0, d0);
      }
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('uv', new T.BufferAttribute(uv, 2)); geo.setIndex(idx);
      const tex = new T.TextureLoader().load(ph.url); tex.encoding = T.sRGBEncoding;
      depthMesh = new T.Mesh(geo, new T.MeshBasicMaterial({ map: tex, side: T.DoubleSide }));
      depthMesh.userData = { pick: false, depthMesh: true };
      root.add(depthMesh);
    }

    function setOverlay(on) {
      st.showOverlay = on;
      if (overlayMesh) { root.remove(overlayMesh); overlayMesh = null; }
      if (!on || !proj || !proj.srcImage) return;
      const { gw, gh, cellM } = proj.grid;
      const tex = new T.TextureLoader().load(proj.srcImage);
      tex.encoding = T.sRGBEncoding;
      const ov = proj.overlay; // AI layouts: where the source image sits in world space (the grid is not the image there)
      const sx = ov ? ov.x1 - ov.x0 : gw * cellM, sz = ov ? ov.z1 - ov.z0 : gh * cellM;
      overlayMesh = new T.Mesh(new T.PlaneGeometry(sx, sz), new T.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.55, depthWrite: false }));
      overlayMesh.rotation.x = -Math.PI / 2; overlayMesh.position.set(ov ? (ov.x0 + ov.x1) / 2 : 0, 0.03, ov ? (ov.z0 + ov.z1) / 2 : 0); overlayMesh.userData.pick = false;
      root.add(overlayMesh);
    }

    /* part factory: one mesh with three style materials + optional edge lines */
    function part(entry, geo, realMat, x, y, z, opt) {
      opt = opt || {};
      const m = new T.Mesh(geo, realMat);
      m.position.set(x, y, z); m.castShadow = opt.shadow !== false; m.receiveShadow = true;
      m.userData = { objId: entry.o.id, mats: { real: realMat, arch: opt.arch || (entry.o.type === 'wall' || entry.o.type === 'opening' ? ARCH_WALL : ARCH_OBJ), cat: opt.cat || catMat(entry.o.catId) }, glass: !!opt.glass, catPart: opt.catPart !== false };
      const eg = new T.EdgesGeometry(geo, 25);
      const e = new T.LineSegments(eg, new T.LineBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.55 })); e.userData = { pick: false, edge: true }; e.visible = false; m.add(e);
      const est = new T.LineSegments(eg, new T.LineBasicMaterial({ color: 0xfbbf24 })); est.userData = { pick: false, est: true }; est.visible = false; m.add(est);
      if (opt.pivot) opt.pivot.add(m); else entry.group.add(m);
      entry.parts.push(m);
      return m;
    }
    const std = (o) => new T.MeshStandardMaterial(Object.assign({ roughness: 0.75, metalness: 0.05 }, o));

    function buildEntry(o) {
      const entry = { o, group: new T.Group(), parts: [] };
      const grp = entry.group;
      grp.userData.objId = o.id;
      const cat = st.cats[o.catId] || st.cats.unclassified || { look: 'generic', color: '#999' };
      const w = Math.max(0.05, o.w), d = Math.max(0.05, o.d), h = Math.max(0.02, o.h);
      grp.position.set(o.x, o.y0 || 0, o.z);
      grp.rotation.y = o.rot || 0; // angled walls and rotated objects (AI layouts); local x runs along the object's width
      const B = (a, b, c) => new T.BoxGeometry(a, b, c);
      const env = DT.ENVS[proj.env] || DT.ENVS.generic;
      const hv = hash(o.id + 1);

      if (o.type === 'wall') {
        const wc = proj.kind === 'photo' && proj.photo ? proj.photo.wall : (proj.env === 'house' ? '#e9e3d8' : env.wall);
        part(entry, B(w, h, d), std({ map: tiled('plaster|' + wc, 256, drawPlaster(wc), Math.max(w, d) / 2, h / 2), roughness: 0.92 }), 0, h / 2, 0);
        if (proj.kind === 'floorplan' && (proj.env === 'house' || proj.env === 'office' || proj.env === 'generic')) part(entry, B(w + 0.02, 0.1, d + 0.024), std({ color: '#f7f6f2', roughness: 0.4 }), 0, 0.05, 0, { shadow: false });
      } else if (o.type === 'opening') {
        buildOpening(entry, o, env);
      } else if (cat.look === 'zone-restricted' || o.type === 'zone') {
        const look = cat.look;
        const slab = B(w, 0.04, d);
        let mat;
        if (look === 'zone-restricted') mat = std({ map: tiled('hz-r', 128, drawHazard('#7f1d1d', '#ef4444'), w / 3, d / 3), roughness: 0.8 });
        else if (look === 'zone-loading') mat = std({ map: tiled('hz-l', 128, drawHazard('#facc15', '#1f2937'), w / 3, d / 3), roughness: 0.8 });
        else mat = std({ map: tiled('empty', 128, drawEmpty, w / 4, d / 4), roughness: 0.9 });
        part(entry, slab, mat, 0, 0.03, 0, { shadow: false });
        if (look === 'zone-restricted') {
          const fm = new T.MeshStandardMaterial({ color: '#ef4444', transparent: true, opacity: 0.16, side: T.DoubleSide, depthWrite: false });
          part(entry, B(w, h, d), fm, 0, h / 2, 0, { shadow: false, glass: true, arch: ARCH_GLASS });
        }
      } else {
        buildBody(entry, cat, w, h, d, hv);
      }
      entry.o = o;
      root.add(grp);
      entries.set(o.id, entry);
      return entry;
    }

    // recognisable models for plan symbols; long side runs along local x
    function buildKind(entry, kind, w, h, d, hv) {
      const B = (a, b, c) => new T.BoxGeometry(a, b, c);
      const L = Math.max(w, d), S = Math.min(w, d);
      const pv = new T.Group();
      if (d > w) pv.rotation.y = Math.PI / 2;
      entry.group.add(pv);
      const P = (geo, mat, x, y, z, o) => part(entry, geo, mat, x, y, z, Object.assign({ pivot: pv }, o || {}));
      if (kind === 'car') {
        const col = ['#b91c1c', '#1d4ed8', '#e5e7eb', '#111827', '#64748b', '#047857'][Math.floor(hv * 6)];
        const body = std({ color: col, roughness: 0.25, metalness: 0.65 }), glass = std({ color: '#0b1220', roughness: 0.05, metalness: 0.9 });
        const Hc = Math.min(1.45, L * 0.32), r = Math.min(0.33, L * 0.075), belt = Hc * 0.55, W2 = S * 0.92;
        const ext = (pts, depth, mat, z) => {
          const sh = new T.Shape(); sh.moveTo(pts[0][0], pts[0][1]); pts.slice(1).forEach((q) => sh.lineTo(q[0], q[1])); sh.closePath();
          const g2 = new T.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2 });
          g2.translate(0, 0, -depth / 2 + (z || 0)); return P(g2, mat, 0, 0, 0);
        };
        // lower body with sloped bonnet and boot
        ext([[-L / 2 + 0.05, r * 0.9], [L / 2 - 0.05, r * 0.9], [L / 2, belt * 0.8], [L * 0.32, belt], [-L * 0.36, belt], [-L / 2, belt * 0.85]], W2 - 0.06, body);
        // glass cabin, then roof
        ext([[L * 0.26, belt - 0.01], [L * 0.06, Hc - 0.06], [-L * 0.24, Hc - 0.06], [-L * 0.38, belt - 0.01]], W2 * 0.86, glass);
        P(B(L * 0.31, 0.05, W2 * 0.84), body, -L * 0.09, Hc - 0.04, 0);
        const wg = new T.CylinderGeometry(r, r, 0.22, 18); wg.rotateX(Math.PI / 2);
        const tyre = std({ color: '#111', roughness: 0.9 }), hub = std({ color: '#cbd5e1', roughness: 0.2, metalness: 0.9 });
        const hg = new T.CylinderGeometry(r * 0.55, r * 0.55, 0.23, 14); hg.rotateX(Math.PI / 2);
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach((q) => { P(wg, tyre, q[0] * L * 0.31, r, q[1] * (W2 / 2 - 0.08)); P(hg, hub, q[0] * L * 0.31, r, q[1] * (W2 / 2 - 0.075), { shadow: false }); });
        [-1, 1].forEach((q) => {
          P(B(0.04, 0.08, 0.22), new T.MeshStandardMaterial({ color: '#fef9c3', emissive: '#fde68a', emissiveIntensity: 0.7 }), L / 2 - 0.01, belt * 0.72, q * W2 * 0.33, { shadow: false });
          P(B(0.04, 0.07, 0.2), new T.MeshStandardMaterial({ color: '#7f1d1d', emissive: '#dc2626', emissiveIntensity: 0.5 }), -L / 2 + 0.01, belt * 0.72, q * W2 * 0.33, { shadow: false });
        });
        return true;
      }
      if (kind === 'bed') {
        const fh = 0.28, mh = 0.2;
        P(B(L, fh, S), std({ map: tiled('wood-bed', 128, drawWood('#7c5a3c'), L, S), roughness: 0.7 }), 0, fh / 2, 0);
        P(B(L * 0.96, mh, S * 0.94), std({ color: '#f1f5f9', roughness: 1 }), 0.01, fh + mh / 2, 0);
        P(B(L * 0.6, 0.05, S * 0.97), std({ color: ['#4f6d8f', '#7a5c8e', '#5f7d64', '#a0613f'][Math.floor(hv * 4)], roughness: 1 }), L * 0.18, fh + mh + 0.02, 0);
        P(B(0.08, 0.95, S), std({ map: tiled('wood-head', 128, drawWood('#6b4a2f'), 1, S), roughness: 0.7 }), -L / 2 + 0.04, 0.475, 0);
        const np = S > 1.3 ? 2 : 1;
        for (let i = 0; i < np; i++) P(B(0.32, 0.12, S / np * 0.8), std({ color: '#ffffff', roughness: 1 }), -L / 2 + 0.3, fh + mh + 0.06, np === 1 ? 0 : (i - 0.5) * S / 2);
        return true;
      }
      if (kind === 'sofa') {
        const col = std({ color: ['#6b7280', '#57534e', '#3f5f7a', '#7c3f3f'][Math.floor(hv * 4)], roughness: 1 });
        P(B(L, 0.42, S), col, 0, 0.21, 0);
        P(B(L, 0.45, S * 0.25), col, 0, 0.42 + 0.225, -S / 2 + S * 0.125);
        [-1, 1].forEach((q) => P(B(0.16, 0.22, S), col, q * (L / 2 - 0.08), 0.53, 0));
        return true;
      }
      if (kind === 'table') {
        const th = 0.75, top = std({ map: tiled('wood2', 128, drawWood('#9b7653'), L, S), roughness: 0.6 });
        P(B(L, 0.05, S), top, 0, th - 0.025, 0);
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach((q) => P(B(0.06, th - 0.05, 0.06), std({ color: '#5a4430' }), q[0] * (L / 2 - 0.08), (th - 0.05) / 2, q[1] * (S / 2 - 0.08)));
        return true;
      }
      if (kind === 'stairs') {
        const H = proj.wallH, n = Math.max(6, Math.min(18, Math.round(H / 0.18))), run = L / n;
        const mat = std({ map: tiled('wood-stair', 128, drawWood('#a07a52'), 1, 1), roughness: 0.75 });
        for (let i = 0; i < n; i++) { const sh = (i + 1) * H / n; P(B(run, sh, S), mat, -L / 2 + run * (i + 0.5), sh / 2, 0); }
        return true;
      }
      if (kind === 'counter') {
        P(B(L, 0.86, S), std({ map: tiled('wood-ctr', 128, drawWood('#e7e2d8'), L, 1), roughness: 0.7 }), 0, 0.43, 0);
        P(B(L, 0.04, S * 1.02), std({ color: '#374151', roughness: 0.3, metalness: 0.2 }), 0, 0.88, 0);
        return true;
      }
      const steel = () => std({ color: '#7d8794', roughness: 0.45, metalness: 0.7 });
      if (kind === 'truss') {
        const m = steel(), c = 0.14, n = Math.max(4, Math.round(L / 2.2)), dx = L / n;
        P(B(L, c, c), m, 0, h - c / 2, 0); P(B(L, c, c), m, 0, c / 2, 0);
        for (let i = 0; i <= n; i++) P(B(0.08, h, 0.08), m, -L / 2 + i * dx, h / 2, 0, { shadow: false });
        for (let i = 0; i < n; i++) {
          const len = Math.hypot(dx, h - c), ang = Math.atan2(h - c, dx) * (i % 2 ? -1 : 1), g2 = B(len, 0.07, 0.07);
          const mm = P(g2, m, -L / 2 + (i + 0.5) * dx, h / 2, 0, { shadow: false }); mm.rotation.z = ang;
        }
        return true;
      }
      if (kind === 'column') {
        const m = std({ color: '#4a6b8a', roughness: 0.5, metalness: 0.5 }), s2 = Math.max(0.25, S);
        P(B(s2, h, 0.04), m, 0, h / 2, -s2 / 2 + 0.02); P(B(s2, h, 0.04), m, 0, h / 2, s2 / 2 - 0.02); P(B(0.03, h, s2), m, 0, h / 2, 0);
        P(B(s2 + 0.15, 0.04, s2 + 0.15), std({ color: '#9aa1a9' }), 0, 0.02, 0, { shadow: false });
        return true;
      }
      if (kind === 'beam') { P(B(L, Math.max(0.12, h), Math.max(0.1, S)), steel(), 0, h / 2, 0, { shadow: false }); return true; }
      const porcelain = () => std({ color: '#f8fafc', roughness: 0.12, metalness: 0.05 });
      const chrome = () => std({ color: '#d1d5db', roughness: 0.15, metalness: 0.9 });
      const water = () => new T.MeshStandardMaterial({ color: '#7dd3fc', roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.55 });
      if (kind === 'bathtub') {
        const th = 0.55, rim = 0.08;
        P(B(L, th, rim), porcelain(), 0, th / 2, -S / 2 + rim / 2); P(B(L, th, rim), porcelain(), 0, th / 2, S / 2 - rim / 2);
        P(B(rim, th, S), porcelain(), -L / 2 + rim / 2, th / 2, 0); P(B(rim, th, S), porcelain(), L / 2 - rim / 2, th / 2, 0);
        P(B(L - rim * 2, 0.12, S - rim * 2), porcelain(), 0, 0.06, 0);
        P(B(L - rim * 2.2, 0.02, S - rim * 2.2), water(), 0, th * 0.62, 0, { shadow: false });
        P(new T.CylinderGeometry(0.025, 0.025, 0.25, 10), chrome(), -L / 2 + rim, th + 0.1, 0);
        return true;
      }
      if (kind === 'toilet') {
        // tank against the wall (local -x), bowl in front
        const tk = Math.min(0.2, L * 0.3);
        P(B(tk, 0.42, S * 0.95), porcelain(), -L / 2 + tk / 2, 0.55, 0);
        const bowl = new T.CylinderGeometry(S * 0.42, S * 0.3, 0.4, 20); bowl.scale(1.35, 1, 1);
        P(bowl, porcelain(), tk / 2 + 0.02, 0.2, 0);
        const seat = new T.TorusGeometry(S * 0.3, 0.04, 8, 20); seat.rotateX(Math.PI / 2); seat.scale(1.35, 1, 1);
        P(seat, std({ color: '#f1f5f9', roughness: 0.3 }), tk / 2 + 0.02, 0.42, 0);
        return true;
      }
      if (kind === 'sink') {
        const ch = 0.82;
        P(B(L, ch - 0.06, S), std({ map: tiled('wood-van', 128, drawWood('#e8e1d4'), L, 1), roughness: 0.6 }), 0, (ch - 0.06) / 2, 0);
        P(B(L * 1.02, 0.06, S * 1.04), std({ color: '#e5e7eb', roughness: 0.2 }), 0, ch - 0.03, 0);
        const nb = L > 1.3 ? 2 : 1;
        for (let i = 0; i < nb; i++) {
          const bx = nb === 1 ? 0 : (i - 0.5) * L * 0.5;
          P(new T.CylinderGeometry(Math.min(0.2, S * 0.32), Math.min(0.16, S * 0.26), 0.05, 20), std({ color: '#ffffff', roughness: 0.1 }), bx, ch + 0.005, 0.02 * S, { shadow: false });
          P(new T.CylinderGeometry(0.018, 0.018, 0.22, 8), chrome(), bx, ch + 0.11, -S * 0.38);
        }
        P(B(L * 0.9, 0.7, 0.02), std({ color: '#cbd5e1', roughness: 0.02, metalness: 0.95 }), 0, ch + 0.65, -S / 2 + 0.02, { shadow: false });
        return true;
      }
      if (kind === 'shower') {
        P(B(L, 0.06, S), std({ map: tiled('tile-sh', 128, drawTiles('#e2e8f0', '#94a3b8'), L * 2, S * 2), roughness: 0.4 }), 0, 0.03, 0);
        const gl = new T.MeshStandardMaterial({ color: '#bae6fd', roughness: 0.02, metalness: 0.1, transparent: true, opacity: 0.22, side: T.DoubleSide });
        P(B(L, 2.0, 0.02), gl, 0, 1.0, S / 2 - 0.01, { shadow: false }); P(B(0.02, 2.0, S), gl, L / 2 - 0.01, 1.0, 0, { shadow: false });
        P(B(L, 0.03, 0.03), chrome(), 0, 2.0, S / 2 - 0.01); P(B(0.03, 0.03, S), chrome(), L / 2 - 0.01, 2.0, 0);
        P(new T.CylinderGeometry(0.1, 0.1, 0.02, 16), chrome(), -L / 2 + 0.2, 1.95, 0);
        P(new T.CylinderGeometry(0.015, 0.015, 0.6, 8), chrome(), -L / 2 + 0.05, 1.7, 0);
        return true;
      }
      if (kind === 'chair') {
        const sh = Math.min(0.46, h * 0.5), seat = std({ color: ['#374151', '#7c5c3e', '#3f5f7a', '#6b7280'][Math.floor(hv * 4)], roughness: 0.8 });
        P(B(L * 0.9, 0.06, S * 0.9), seat, 0, sh, 0);
        P(B(L * 0.9, Math.max(0.1, h - sh), 0.05), seat, 0, sh + (h - sh) / 2, -S * 0.45 + 0.025);
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach((q) => P(B(0.035, sh, 0.035), std({ color: '#2b2b2b', metalness: 0.5, roughness: 0.4 }), q[0] * (L * 0.45 - 0.03), sh / 2, q[1] * (S * 0.45 - 0.03), { shadow: false }));
        return true;
      }
      if (kind === 'desk') {
        const th = Math.min(0.76, h || 0.75), top = std({ map: tiled('wood-desk', 128, drawWood('#c9a77c'), L, S), roughness: 0.55 });
        P(B(L, 0.035, S), top, 0, th - 0.018, 0);
        [-1, 1].forEach((q) => P(B(0.04, th - 0.035, S * 0.9), std({ color: '#3f4450', metalness: 0.4, roughness: 0.5 }), q * (L / 2 - 0.04), (th - 0.035) / 2, 0));
        P(B(L * 0.3, 0.5, S * 0.85), std({ color: '#4b5563', roughness: 0.6 }), L * 0.3, 0.27, 0); // drawer pedestal
        if (L >= 1) P(B(0.55, 0.34, 0.03), std({ color: '#0f172a', roughness: 0.2, metalness: 0.4 }), 0, th + 0.25, -S * 0.25, { shadow: false }); // monitor
        return true;
      }
      if (kind === 'rack') { // pallet racking / shelving: upright frames, beams and stocked shelves
        const rh = Math.max(0.8, h || 2.4), levels = Math.max(2, Math.min(7, Math.round(rh / (rh > 3 ? 1.5 : 0.45)))), bays = Math.max(1, Math.round(L / (rh > 3 ? 2.7 : 0.9)));
        const up = std({ color: rh > 3 ? '#1d4ed8' : '#64748b', metalness: 0.5, roughness: 0.45 }), beam = std({ color: rh > 3 ? '#f97316' : '#94a3b8', metalness: 0.4, roughness: 0.5 });
        for (let i = 0; i <= bays; i++) [-1, 1].forEach((q) => P(B(0.07, rh, 0.07), up, -L / 2 + (i * L) / bays, rh / 2, q * (S / 2 - 0.035), { shadow: false }));
        for (let k = 1; k <= levels; k++) {
          const y = (k * rh) / (levels + 0.3);
          [-1, 1].forEach((q) => P(B(L, 0.08, 0.05), beam, 0, y, q * (S / 2 - 0.035), { shadow: false }));
          for (let i = 0; i < bays; i++) if (hash(entry.o.id * 31 + k * 7 + i) > 0.25) {
            const bw = (L / bays) * 0.8, bh = Math.min((rh / (levels + 0.3)) * 0.7, 1.3);
            P(B(bw, bh, S * 0.85), std({ map: tiled('card', 128, drawCardboard, bw / 0.6, bh / 0.5), roughness: 0.9 }), -L / 2 + ((i + 0.5) * L) / bays, y + 0.04 + bh / 2, 0);
          }
        }
        return true;
      }
      if (kind === 'plant') {
        const ph = Math.max(0.3, h || 1.1), r = Math.min(S, 0.6) / 2;
        P(new T.CylinderGeometry(r * 0.8, r * 0.6, ph * 0.3, 14), std({ color: '#9a5b3b', roughness: 0.8 }), 0, ph * 0.15, 0);
        P(new T.SphereGeometry(r * 1.3, 14, 10), std({ color: '#3f7d3a', roughness: 0.9 }), 0, ph * 0.3 + r * 1.1, 0);
        if (ph > 0.8) P(new T.SphereGeometry(r, 12, 8), std({ color: '#4d8f45', roughness: 0.9 }), r * 0.4, ph - r, 0);
        return true;
      }
      if (kind === 'wardrobe') {
        const wh = Math.min(h || 2.1, 2.2), wood = std({ map: tiled('wood-war', 128, drawWood('#b99572'), 1, 2), roughness: 0.6 });
        P(B(L, wh, S), wood, 0, wh / 2, 0);
        const nd = Math.max(2, Math.round(L / 0.5));
        for (let i = 0; i < nd; i++) {
          P(B(0.01, wh * 0.9, 0.015), std({ color: '#5b4632' }), -L / 2 + (i + 1) * L / nd - 0.005, wh / 2, S / 2 + 0.006, { shadow: false });
          if (i % 2 === 0) P(B(0.02, 0.2, 0.02), chrome(), -L / 2 + (i + 1) * L / nd - 0.06, wh * 0.52, S / 2 + 0.02, { shadow: false });
        }
        return true;
      }
      entry.group.remove(pv);
      return false;
    }

    function buildBody(entry, cat, w, h, d, hv) {
      const B = (a, b, c) => new T.BoxGeometry(a, b, c);
      const look = cat.look;
      if (buildKind(entry, entry.o.kind || (look === 'vehicle' ? 'car' : ''), w, h, d, hv)) return;
      if (look === 'container') {
        const col = CONTAINER_COLORS[Math.floor(hv * CONTAINER_COLORS.length)];
        part(entry, B(w, h, d), std({ map: tiled('corr-' + col, 128, drawCorrugated(col), Math.max(1, Math.max(w, d) / 1.2), 1), roughness: 0.55, metalness: 0.45 }), 0, h / 2, 0);
      } else if (look === 'pallet') {
        const ph = Math.min(0.14, h * 0.15);
        part(entry, B(w, ph, d), std({ map: tiled('wood', 128, drawWood('#a77b4a'), w, d), roughness: 0.9 }), 0, ph / 2, 0);
        part(entry, B(w * 0.96, h - ph, d * 0.96), std({ map: tiled('card', 128, drawCardboard, w / 0.6, (h - ph) / 0.5), roughness: 0.9 }), 0, ph + (h - ph) / 2, 0);
      } else if (look === 'sacks') {
        const h1 = h * 0.62;
        part(entry, B(w, h1, d), std({ map: tiled('burlap', 128, drawBurlap, w / 0.7, h1 / 0.5), roughness: 1 }), 0, h1 / 2, 0);
        part(entry, B(w * 0.72, h - h1, d * 0.72), std({ map: tiled('burlap', 128, drawBurlap, w / 1.2, 1), roughness: 1 }), 0, h1 + (h - h1) / 2, 0);
      } else if (look === 'machine') {
        const base = Math.min(0.3, h * 0.15);
        part(entry, B(w, base, d), std({ color: '#2b3340', roughness: 0.6, metalness: 0.5 }), 0, base / 2, 0);
        const bh = (h - base) * 0.62;
        part(entry, B(w * 0.9, bh, d * 0.88), std({ map: tiled('steel-m', 128, drawSteel('#76808f'), 2, 2), roughness: 0.45, metalness: 0.6 }), 0, base + bh / 2, 0);
        part(entry, B(w * 0.9, 0.1, d * 0.88), std({ map: tiled('hz-m', 128, drawHazard('#facc15', '#1f2937'), w / 1.5, 1), roughness: 0.7 }), 0, base + bh * 0.5, 0, { catPart: true });
        const top = (h - base) - bh;
        part(entry, B(w * 0.5, top * 0.8, d * 0.5), std({ color: '#5b6573', roughness: 0.5, metalness: 0.6 }), -w * 0.1, base + bh + top * 0.4, 0);
        const cy = new T.CylinderGeometry(Math.min(w, d) * 0.12, Math.min(w, d) * 0.12, top * 1.0, 14);
        part(entry, cy, std({ color: '#cbd5e1', roughness: 0.35, metalness: 0.8 }), w * 0.3, base + bh + top * 0.5, 0);
        part(entry, B(0.14, 0.14, 0.05), new T.MeshStandardMaterial({ color: '#22c55e', emissive: '#22c55e', emissiveIntensity: 0.9 }), w * 0.35, base + bh * 0.8, d * 0.45, { shadow: false });
      } else if (look === 'furniture') {
        const col = ['#7b86a6', '#8a6f55', '#5d7a6b', '#a07e5c'][Math.floor(hv * 4)];
        if (h <= 0.85 && w > 0.9 && d > 0.9 && w * d < 2.2) { // table-like: slab + legs
          part(entry, B(w, 0.06, d), std({ map: tiled('wood2', 128, drawWood('#9b7653'), w, d), roughness: 0.6 }), 0, h - 0.03, 0);
          [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach((s) => part(entry, B(0.06, h - 0.06, 0.06), std({ color: '#5a4430' }), s[0] * (w / 2 - 0.06), (h - 0.06) / 2, s[1] * (d / 2 - 0.06)));
        } else {
          part(entry, B(w, h * 0.55, d), std({ color: col, roughness: 0.95 }), 0, h * 0.275, 0);
          part(entry, B(w * 0.96, h * 0.45, d * 0.9), std({ color: col, roughness: 1 }), 0, h * 0.775, 0);
        }
      } else if (look === 'appliance') {
        part(entry, B(w, h, d), std({ color: '#e5e7eb', roughness: 0.3, metalness: 0.3 }), 0, h / 2, 0);
        part(entry, B(w * 0.8, h * 0.45, 0.03), std({ color: '#111827', roughness: 0.2 }), 0, h * 0.62, d / 2 + 0.012, { shadow: false });
      } else if (look === 'cabinet') {
        part(entry, B(w, h, d), std({ map: tiled('wood3', 128, drawWood('#8a6a4a'), w, h), roughness: 0.7 }), 0, h / 2, 0);
      } else if (look === 'fixture') {
        part(entry, B(w, h * 0.7, d), std({ color: '#f1f5f9', roughness: 0.15, metalness: 0.1 }), 0, h * 0.35, 0);
        part(entry, B(w * 0.8, 0.04, d * 0.8), std({ color: '#cbd5e1', roughness: 0.1 }), 0, h * 0.7 + 0.01, 0);
      } else {
        part(entry, B(w, h, d), std({ color: new T.Color(cat.color).lerp(new T.Color('#cfc8bd'), 0.88), roughness: 0.8 }), 0, h / 2, 0);
      }
    }

    function buildOpening(entry, o, env) {
      const H = proj.wallH, ow = o.ow || Math.max(o.w, o.d), th = o.axis === 'v' ? o.w : o.d;
      const wc = env.wall;
      const wallMat = () => std({ color: wc, roughness: 0.95 });
      entry.group.rotation.y = o.axis === 'v' ? Math.PI / 2 : o.rot || 0;
      const B = (a, b, c) => new T.BoxGeometry(a, b, c);
      const homeDock = proj.env !== 'warehouse' && proj.env !== 'factory', topH = o.sub === 'dock' ? Math.min(homeDock ? 2.4 : 4, H) : 2.1;
      if (H - topH > 0.05) part(entry, B(ow, H - topH, th), wallMat(), 0, topH + (H - topH) / 2, 0);
      if (o.sub === 'window') {
        part(entry, B(ow, 0.9, th), wallMat(), 0, 0.45, 0);
        part(entry, B(ow - 0.1, 1.2, 0.02), std({ color: '#cfe8ff', transparent: true, opacity: 0.18, roughness: 0.02, metalness: 0.6, depthWrite: false, envMapIntensity: 1.6 }), 0, 1.5, 0, { glass: true, shadow: false, arch: ARCH_GLASS });
        const fr = std({ color: '#f4f4f2', roughness: 0.35 });
        part(entry, B(ow, 0.06, th + 0.05), fr, 0, 0.92, 0);
        part(entry, B(ow, 0.06, 0.07), fr, 0, 2.1 - 0.03, 0, { shadow: false });
        part(entry, B(0.06, 1.2, 0.07), fr, -ow / 2 + 0.03, 1.5, 0, { shadow: false }); part(entry, B(0.06, 1.2, 0.07), fr, ow / 2 - 0.03, 1.5, 0, { shadow: false });
        if (ow > 1.1) part(entry, B(0.05, 1.2, 0.06), fr, 0, 1.5, 0, { shadow: false });
      } else if (o.sub === 'door') {
        const lw = Math.min(0.9, ow - 0.04), pivot = new T.Group();
        pivot.position.set(-ow / 2 + 0.03, 0, 0); pivot.rotation.y = -1.25;
        entry.group.add(pivot);
        const dm = std({ map: tiled('wood-d', 128, drawWood('#9a6a43'), 1, 2), roughness: 0.55 });
        part(entry, B(lw, 2.0, 0.045), dm, lw / 2, 1.0, 0, { pivot });
        [0.55, 1.45].forEach((py) => part(entry, B(lw * 0.7, 0.7, 0.06), dm, lw / 2, py, 0, { pivot, shadow: false }));
        const kn = std({ color: '#c9ccd1', roughness: 0.2, metalness: 0.95 });
        part(entry, new T.SphereGeometry(0.035, 12, 8), kn, lw - 0.08, 1.0, 0.05, { pivot, shadow: false }); part(entry, new T.SphereGeometry(0.035, 12, 8), kn, lw - 0.08, 1.0, -0.05, { pivot, shadow: false });
        part(entry, B(0.06, 2.1, th + 0.04), std({ color: '#e7e2d8' }), -ow / 2 + 0.01, 1.05, 0);
        part(entry, B(0.06, 2.1, th + 0.04), std({ color: '#e7e2d8' }), ow / 2 - 0.01, 1.05, 0);
      } else if (o.sub === 'dock') {
        part(entry, B(ow + 0.2, 0.25, th + 0.1), std({ color: homeDock ? '#e7e5e0' : '#facc15', roughness: 0.7 }), 0, topH - 0.12, 0);
        part(entry, B(ow - 0.05, topH - 0.25, 0.05), std({ map: tiled('shutter', 128, (ctx, s3) => { ctx.fillStyle = '#9aa3ad'; ctx.fillRect(0, 0, s3, s3); for (let y = 0; y < s3; y += 8) { ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(0, y, s3, 2); ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(0, y + 3, s3, 2); } }, ow / 2, (topH - 0.25) / 1.5), roughness: 0.5, metalness: 0.5 }), 0, (topH - 0.25) / 2, 0);
        [-1, 1].forEach((q) => part(entry, B(0.12, topH, th + 0.12), std({ color: '#2f3640' }), q * (ow / 2 + 0.04), topH / 2, 0, { shadow: false }));
      }
    }

    /* ---------- colliders ---------- */
    function rebuildColliders() {
      colliders = [];
      proj.objects.forEach((o) => {
        if ((o.y0 || 0) > 1.8) return; // overhead steelwork
        // oriented boxes: centre, half sizes and the object's rotation, so angled walls block exactly where they stand
        const box = () => colliders.push({ x: o.x, z: o.z, hw: o.w / 2, hd: o.d / 2, c: Math.cos(o.rot || 0), s: Math.sin(o.rot || 0) });
        if (o.type === 'wall' || (o.type === 'opening' && (o.sub === 'window' || o.sub === 'dock'))) box();
        else if (o.type === 'box' && o.h > 0.3) box();
      });
    }
    const blocked = (x, z, r) => colliders.some((k) => {
      const dx = x - k.x, dz = z - k.z, lx = dx * k.c - dz * k.s, lz = dx * k.s + dz * k.c;
      return Math.abs(lx) < k.hw + r && Math.abs(lz) < k.hd + r;
    });
    function findFree(x, z) {
      if (!blocked(x, z, 0.35)) return { x, z };
      for (let rad = 0.5; rad < 30; rad += 0.5) for (let a = 0; a < 6.283; a += 0.4) {
        const nx = x + Math.cos(a) * rad, nz = z + Math.sin(a) * rad;
        if (!blocked(nx, nz, 0.35) && nx > bounds.x0 && nx < bounds.x1 && nz > bounds.z0 && nz < bounds.z1) return { x: nx, z: nz };
      }
      return { x, z };
    }
    function placeAvatar(x, z, yaw, free) {
      const p = free ? findFree(x, z) : { x, z };
      fp.x = p.x; fp.z = p.z; if (yaw != null) fp.yaw = yaw;
      avatar.position.set(fp.x, 0, fp.z);
    }

    /* ---------- style / visibility ---------- */
    function applyStyle() {
      const s = st.style, outdoor = s === 'real' && proj && proj.kind === 'floorplan';
      scene.background.set(outdoor ? '#b9d3ea' : s === 'arch' ? '#dde4ee' : s === 'cat' ? '#0b1220' : '#0a101c');
      sky.visible = outdoor; if (bounds) sky.scale.setScalar(Math.min(1200, bounds.R * 12));
      scene.environment = s === 'real' ? envTex : null;
      renderer.toneMappingExposure = s === 'real' ? 0.56 : 1.0;
      hemi.intensity = s === 'arch' ? 1.15 : s === 'real' ? (envTex ? 0.35 : 0.95) : 0.95; amb.intensity = s === 'arch' ? 0.5 : s === 'real' ? 0.12 : 0.22;
      sun.intensity = s === 'cat' ? 0.55 : s === 'real' ? 1.9 : 0.85; sun.color.set(s === 'real' ? '#fff4e2' : '#ffffff');
      if (lamps) lamps.children.forEach((l) => { if (l.isPointLight) l.intensity = s === 'real' ? l.userData.base : 0; else l.visible = s === 'real' && !!(ceilMesh && ceilMesh.visible); });
      entries.forEach((e) => e.parts.forEach((m) => {
        const ud = m.userData;
        m.material = ud.mats[s === 'real' ? 'real' : s === 'arch' ? 'arch' : 'cat'];
        if (s === 'cat' && ud.glass) m.material = catMat(e.o.catId === 'structure' ? 'openings' : e.o.catId);
        m.children.forEach((c) => { if (c.userData.edge) c.visible = s !== 'real'; if (c.userData.edge) c.material.color.set(s === 'arch' ? 0x334155 : 0x0b1220); });
        if (s === 'cat' && e.o.type === 'opening') m.material = catMat('openings');
      }));
      if (floorMesh) { floorMesh.material = s === 'real' ? floorMesh.userData.real : floorMesh.userData.flat; if (s === 'arch') floorMesh.material.color.set(0xe2e8f0); else if (s === 'cat') floorMesh.material.color.set(0x2a3446); }
      if (groundMesh) { const gm = groundMesh.material; gm.map = outdoor ? groundMesh.userData.realMap : null; gm.color.set(outdoor ? '#ffffff' : s === 'arch' ? '#cfd8e5' : '#0e1626'); gm.needsUpdate = true; }
      if (gridHelper) gridHelper.visible = s !== 'arch' && !outdoor;
      applyEst();
    }
    function applyEst() {
      entries.forEach((e) => e.parts.forEach((m) => m.children.forEach((c) => { if (c.userData.est) c.visible = st.showEst && !e.o.verified && e.o.catId !== 'zzz'; })));
      if (ceilMesh) ceilMesh.children.forEach((c) => { if (c.userData.est) c.visible = st.showEst && ceilMesh.visible; });
    }
    function nearRoom(o, rid) {
      const r = proj.rooms.find((q) => q.id === rid || q.name === rid); if (!r) return true;
      return o.x > r.x0 - 0.7 && o.x < r.x1 + 0.7 && o.z > r.z0 - 0.7 && o.z < r.z1 + 0.7;
    }
    function applyVis() {
      if (!proj) return;
      entries.forEach((e) => {
        const o = e.o;
        let v = !st.hidden.has(o.catId);
        if (st.isolate != null) v = o.id === st.isolate;
        else if (st.section) v = v && (o.type === 'wall' || o.type === 'opening' ? nearRoom(o, st.section) : (proj.rooms.find((r) => r.id === st.section) || {}).name === o.section);
        e.group.visible = v;
      });
      const inside = st.mode === 'first' || st.mode === 'third';
      const iso = st.isolate != null;
      floorMesh.visible = !iso && !depthMode(); groundMesh.visible = !iso; gridHelper.visible = !iso && st.style !== 'arch' && !(st.style === 'real' && proj.kind === 'floorplan');
      ceilMesh.visible = !iso && !depthMode() && !st.section && (inside || st.showCeil) && st.cut == null;
      if (lamps) lamps.children.forEach((l) => { if (!l.isPointLight) l.visible = ceilMesh.visible && st.style === 'real'; });
      if (depthMesh) depthMesh.visible = !iso;
      if (photoMesh) photoMesh.visible = !iso && !st.hidden.has('structure');
      if (overlayMesh) overlayMesh.visible = !iso;
      renderer.clippingPlanes = st.cut != null && !iso ? [clip] : [];
      clip.constant = st.cut != null ? st.cut : 100;
      avatar.visible = st.mode === 'third' && !iso;
      applyEst(); updateSel();
    }

    /* ---------- selection ---------- */
    function boxOf(e) { const b = new T.Box3().setFromObject(e.group); return b; }
    function placeVis(vis, id, pad) {
      const e = entries.get(id);
      if (!e || !e.group.visible) { vis.visible = false; return; }
      const b = boxOf(e), s = new T.Vector3(), c = new T.Vector3();
      b.getSize(s); b.getCenter(c);
      vis.position.copy(c); vis.scale.set(s.x + pad, s.y + pad, s.z + pad); vis.visible = true;
    }
    function updateSel() { if (st.selected != null) placeVis(selVis, st.selected, 0.08); else selVis.visible = false; if (hoverId != null && hoverId !== st.selected) placeVis(hovVis, hoverId, 0.05); else hovVis.visible = false; }
    function select(id, silent) {
      st.selected = id == null ? null : id; updateSel();
      if (!silent && cb.onSelect) cb.onSelect(id == null ? null : (proj.objects.find((o) => o.id === id) || null));
    }

    /* ---------- camera modes ---------- */
    const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
    function flyTo(pos, tgt, ms) {
      if (!ms) { camera.position.copy(pos); controls.target.copy(tgt); controls.update(); tween = null; return; }
      tween = { t: 0, ms, p0: camera.position.clone(), p1: pos.clone(), t0: controls.target.clone(), t1: tgt.clone() };
    }
    const orbitPose = () => depthMode()
      ? ({ pos: new T.Vector3(3.2, proj.photo.camY + 1.1, 4.2), tgt: new T.Vector3(0, 1, -Math.min(7, proj.photo.range[1] * 0.4)) })
      : ({ pos: new T.Vector3(bounds.cx + bounds.R * 0.55, bounds.R * 0.85, bounds.cz + bounds.R * 0.85), tgt: new T.Vector3(bounds.cx, 0, bounds.cz) });
    const topPose = () => ({ pos: new T.Vector3(bounds.cx, bounds.R * 1.22 + 2, bounds.cz + 0.001), tgt: new T.Vector3(bounds.cx, 0, bounds.cz) });
    function setMode(m, opt) {
      opt = opt || {};
      const prev = st.mode; st.mode = m;
      if (st.drawing && m !== 'top') { st.drawing = false; drawStart = null; drawBoxV.visible = false; }
      const orb = m === 'orbit' || m === 'top';
      controls.enabled = orb;
      if (m !== 'orbit' && st.isolate != null) { /* keep isolate orbit */ }
      camera.fov = m === 'first' ? 72 : 50; camera.updateProjectionMatrix();
      controls.maxDistance = bounds.R * 4; controls.minDistance = 0.8;
      if (orb) {
        camera.up.set(0, 1, 0);
        if (m === 'top') {
          controls.minPolarAngle = controls.maxPolarAngle = 0.0001;
          controls.mouseButtons = { LEFT: T.MOUSE.PAN, MIDDLE: T.MOUSE.DOLLY, RIGHT: T.MOUSE.ROTATE };
          controls.touches = { ONE: T.TOUCH.PAN, TWO: T.TOUCH.DOLLY_ROTATE };
        } else {
          controls.minPolarAngle = 0.02; controls.maxPolarAngle = Math.PI / 2 - 0.02;
          controls.mouseButtons = { LEFT: T.MOUSE.ROTATE, MIDDLE: T.MOUSE.DOLLY, RIGHT: T.MOUSE.PAN };
          controls.touches = { ONE: T.TOUCH.ROTATE, TWO: T.TOUCH.DOLLY_PAN };
        }
        if (!opt.keepCam) {
          const pose = m === 'top' ? topPose() : orbitPose();
          if (st.section) { const r = proj.rooms.find((q) => q.id === st.section); if (r) { const rs = Math.max(r.x1 - r.x0, r.z1 - r.z0); pose.tgt.set(r.cx, 0, r.cz); pose.pos = m === 'top' ? new T.Vector3(r.cx, rs * 1.3 + 2, r.cz + 0.001) : new T.Vector3(r.cx + rs * 0.5, rs * 0.9 + 2, r.cz + rs * 0.8); } }
          if (prev === 'first' || prev === 'third') pose.pos.y = Math.max(pose.pos.y, 3);
          flyTo(pose.pos, pose.tgt, opt.instant ? 0 : 750);
        }
        if (m === 'top') { controls.minPolarAngle = controls.maxPolarAngle = 0.0001; }
      } else {
        tween = null; st.cut = null;
        if (prev === 'orbit' || prev === 'top') { if (opt.walkHere) placeAvatar(opt.walkHere.x, opt.walkHere.z, fp.yaw, true); else if (!opt.keepAvatar) { /* keep last avatar position */ } }
        fp.pitch = m === 'third' ? 0.35 : 0;
        updateFP(0);
      }
      if (st.drawing) setButtons();
      applyVis();
      if (cb.onMode) cb.onMode(m);
    }
    function updateFP(dt) {
      const run = keys.ShiftLeft || keys.ShiftRight;
      let f = 0, r = 0;
      if (keys.KeyW || keys.ArrowUp) f += 1; if (keys.KeyS || keys.ArrowDown) f -= 1;
      if (keys.KeyD) r += 1; if (keys.KeyA) r -= 1;
      if (joy) { f -= Math.max(-1, Math.min(1, joy.dy / 55)); r += Math.max(-1, Math.min(1, joy.dx / 55)); }
      const mag = Math.hypot(f, r); if (mag > 1) { f /= mag; r /= mag; }
      // ease in and out instead of starting and stopping instantly
      const want = run ? 3.6 : 1.5, k = Math.min(1, dt * 7);
      fp.vf = (fp.vf || 0) + (f * want - (fp.vf || 0)) * k; fp.vr = (fp.vr || 0) + (r * want - (fp.vr || 0)) * k;
      if (Math.abs(fp.vf) < 0.01 && !f) fp.vf = 0; if (Math.abs(fp.vr) < 0.01 && !r) fp.vr = 0;
      const speed = Math.hypot(fp.vf, fp.vr); fp.bob = (fp.bob || 0) + speed * dt * 5.5; fp.bobAmp = (fp.bobAmp || 0) + ((speed > 0.2 ? 1 : 0) - (fp.bobAmp || 0)) * k;
      f = fp.vf * dt; r = fp.vr * dt; const sp = 1;
      if (keys.ArrowLeft || keys.KeyQ) fp.yaw += 1.8 * dt; if (keys.ArrowRight || keys.KeyE) fp.yaw -= 1.8 * dt;
      if (st.spin) fp.yaw += 0.6 * dt;
      if (f || r) {
        const fx_ = -Math.sin(fp.yaw), fz = -Math.cos(fp.yaw), rx = Math.cos(fp.yaw), rz = -Math.sin(fp.yaw);
        let dx = (fx_ * f + rx * r) * sp, dz = (fz * f + rz * r) * sp;
        if (!blocked(fp.x + dx, fp.z, 0.3)) fp.x += dx;
        if (!blocked(fp.x, fp.z + dz, 0.3)) fp.z += dz;
        avatar.position.set(fp.x, 0, fp.z);
      }
      avatar.rotation.y = fp.yaw;
      if (st.mode === 'first') {
        const bob = Math.sin(fp.bob) * 0.022 * fp.bobAmp, sway = Math.cos(fp.bob * 0.5) * 0.012 * fp.bobAmp;
        camera.position.set(fp.x + Math.cos(fp.yaw) * sway, 1.62 + bob, fp.z - Math.sin(fp.yaw) * sway); camera.rotation.set(fp.pitch, fp.yaw, 0);
      } else if (st.mode === 'third') {
        const p = Math.max(0.05, Math.min(1.25, fp.pitch)), dist = fp.dist;
        let cx = 0, cy = 0, cz = 0, dd = dist;
        for (let i = 0; i < 14; i++) {
          cx = fp.x + Math.sin(fp.yaw) * Math.cos(p) * dd; cz = fp.z + Math.cos(fp.yaw) * Math.cos(p) * dd; cy = 1.3 + Math.sin(p) * dd;
          if (!blocked(cx, cz, 0.18) && cy < proj.wallH - 0.2) break;
          dd *= 0.8;
        }
        camera.position.set(cx, cy, cz);
        camera.lookAt(fp.x, 1.2, fp.z);
      }
    }

    /* ---------- input ---------- */
    const el = renderer.domElement;
    const ray = new T.Raycaster(), ndc = new T.Vector2();
    let down = null, joy = null;
    const joyEl = document.createElement('div');
    joyEl.style.cssText = 'position:absolute;width:110px;height:110px;margin:-55px 0 0 -55px;border-radius:50%;border:2px solid rgba(255,255,255,.5);background:rgba(15,23,42,.25);pointer-events:none;display:none;z-index:5';
    const joyKnob = document.createElement('div'); joyKnob.style.cssText = 'position:absolute;left:35px;top:35px;width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.75)'; joyEl.appendChild(joyKnob);
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(joyEl);
    function pickAt(cx, cy, floorToo) {
      const r = el.getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const arr = [];
      root.traverseVisible((o) => { if (o.isMesh && ((o.userData.objId != null && o.userData.pick !== false) || (floorToo && o.userData.floor))) arr.push(o); });
      const hits = ray.intersectObjects(arr, false);
      const clipOn = renderer.clippingPlanes.length > 0;
      for (const h of hits) {
        if (clipOn && h.point.y > clip.constant) continue;
        if (h.object.userData.glass && hits.length > 1 && h.object !== hits[hits.length - 1].object) continue;
        return h;
      }
      return null;
    }
    const drawBoxV = (function () { const m = new T.Mesh(boxGeo, new T.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.35, depthWrite: false })); m.userData.pick = false; m.visible = false; fx.add(m); return m; })();
    const gplane = new T.Plane(new T.Vector3(0, 1, 0), 0), gpt = new T.Vector3();
    function floorPt(cx, cy) {
      const r = el.getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, camera);
      const h = ray.ray.intersectPlane(gplane, gpt); return h ? { x: Math.round(gpt.x * 10) / 10, z: Math.round(gpt.z * 10) / 10 } : null;
    }
    function drawPreview(pt) {
      const x0 = Math.min(drawStart.x, pt.x), x1 = Math.max(drawStart.x, pt.x), z0 = Math.min(drawStart.z, pt.z), z1 = Math.max(drawStart.z, pt.z);
      drawBoxV.position.set((x0 + x1) / 2, 0.4, (z0 + z1) / 2); drawBoxV.scale.set(Math.max(0.05, x1 - x0), 0.8, Math.max(0.05, z1 - z0)); drawBoxV.visible = true; drawBoxV.material.color.setHex(drawCol);
    }
    el.addEventListener('pointerdown', (e) => {
      if (st.drawing && e.button === 0) { const pt = floorPt(e.clientX, e.clientY); if (pt) { drawStart = pt; try { el.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ } drawPreview(pt); } return; }
      if (e.pointerType === 'touch' && (st.mode === 'first' || st.mode === 'third') && !joy) {
        const rc = el.getBoundingClientRect();
        if (e.clientX - rc.left < rc.width * 0.42 && e.clientY - rc.top > rc.height * 0.35) { // left-bottom: walk joystick
          joy = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 }; try { el.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ }
          joyEl.style.display = 'block'; joyEl.style.left = (e.clientX - rc.left) + 'px'; joyEl.style.top = (e.clientY - rc.top) + 'px'; joyKnob.style.transform = 'translate(0,0)'; return;
        }
      }
      if (down && e.pointerType === 'touch') return; // second finger: ignore
      down = { x: e.clientX, y: e.clientY, t: performance.now(), px: e.clientX, py: e.clientY, id: e.pointerId }; if (e.pointerType !== 'touch') el.focus && el.focus({ preventScroll: true }); });
    el.addEventListener('pointermove', (e) => {
      if (st.drawing) { if (drawStart) { const pt = floorPt(e.clientX, e.clientY); if (pt) drawPreview(pt); } return; }
      if (joy && e.pointerId === joy.id) { joy.dx = e.clientX - joy.x0; joy.dy = e.clientY - joy.y0; const m = Math.min(1, 40 / Math.max(1, Math.hypot(joy.dx, joy.dy))); joyKnob.style.transform = 'translate(' + (joy.dx * m) + 'px,' + (joy.dy * m) + 'px)'; return; }
      if (down && e.pointerId !== down.id) return;
      if (down && (st.mode === 'first' || st.mode === 'third') && e.buttons) {
        const dx = e.clientX - down.px, dy = e.clientY - down.py; down.px = e.clientX; down.py = e.clientY;
        fp.yaw -= dx * 0.0045; fp.pitch = Math.max(st.mode === 'first' ? -1.2 : -0.2, Math.min(st.mode === 'first' ? 1.2 : 1.25, fp.pitch - dy * 0.0045 * (st.mode === 'first' ? 1 : -1)));
      }
      if (e.pointerType === 'mouse' && !e.buttons) hoverTick(e.clientX, e.clientY);
    });
    let lastHover = 0;
    function hoverTick(cx, cy) {
      const now = performance.now(); if (now - lastHover < 60) return; lastHover = now;
      const h = pickAt(cx, cy), id = h ? h.object.userData.objId : null;
      if (id !== hoverId) { hoverId = id; updateSel(); el.style.cursor = id != null ? 'pointer' : 'default'; if (cb.onHover) cb.onHover(id == null ? null : proj.objects.find((o) => o.id === id), cx, cy); }
      else if (id != null && cb.onHover) cb.onHover(proj.objects.find((o) => o.id === id), cx, cy);
    }
    el.addEventListener('pointerleave', () => { if (hoverId != null) { hoverId = null; updateSel(); cb.onHover && cb.onHover(null); } });
    el.addEventListener('pointerup', (e) => {
      if (st.drawing && drawStart) {
        const pt = floorPt(e.clientX, e.clientY) || drawStart, a = drawStart; drawStart = null; drawBoxV.visible = false;
        const x0 = Math.min(a.x, pt.x), x1 = Math.max(a.x, pt.x), z0 = Math.min(a.z, pt.z), z1 = Math.max(a.z, pt.z);
        if (x1 - x0 >= 0.2 && z1 - z0 >= 0.2 && cb.onDraw) cb.onDraw({ x0, x1, z0, z1 });
        return;
      }
      if (joy && e.pointerId === joy.id) { joy = null; joyEl.style.display = 'none'; return; }
      if (!down || e.pointerId !== down.id) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t;
      down = null;
      if (moved < 6 && dt < 600) { const h = pickAt(e.clientX, e.clientY); select(h ? h.object.userData.objId : null); }
    });
    el.addEventListener('pointercancel', (e) => { if (joy && e.pointerId === joy.id) { joy = null; joyEl.style.display = 'none'; } if (down && e.pointerId === down.id) down = null; });
    el.addEventListener('dblclick', (e) => {
      if (st.isolate != null) return;
      const h = pickAt(e.clientX, e.clientY, true);
      if (h && (st.mode === 'orbit' || st.mode === 'top')) { setMode('first', { walkHere: { x: h.point.x, z: h.point.z } }); }
    });
    el.addEventListener('wheel', (e) => {
      if (st.mode === 'first') { e.preventDefault(); camera.fov = Math.max(30, Math.min(95, camera.fov + e.deltaY * 0.03)); camera.updateProjectionMatrix(); }
      else if (st.mode === 'third') { e.preventDefault(); fp.dist = Math.max(1.8, Math.min(14, fp.dist + e.deltaY * 0.008)); }
    }, { passive: false });
    g.addEventListener('keydown', (e) => { if (!running || /INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '')) return; keys[e.code] = true; if (/^Arrow|Space/.test(e.code) && (st.mode === 'first' || st.mode === 'third')) e.preventDefault(); });
    g.addEventListener('keyup', (e) => { keys[e.code] = false; });
    g.addEventListener('blur', () => { Object.keys(keys).forEach((k) => (keys[k] = false)); });

    function resize() {
      const w = host.clientWidth || 800, h = host.clientHeight || 500;
      renderer.setSize(w, h, false); renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%';
      camera.aspect = w / h; camera.updateProjectionMatrix();
    }
    if (g.ResizeObserver) new ResizeObserver(resize).observe(host); else g.addEventListener('resize', resize);

    /* ---------- loop ---------- */
    function frame(now) {
      if (!running) return;
      requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
      if (!proj) return;
      if (tween) {
        tween.t += dt * 1000; const k = ease(Math.min(1, tween.t / tween.ms));
        camera.position.lerpVectors(tween.p0, tween.p1, k); controls.target.lerpVectors(tween.t0, tween.t1, k);
        if (tween.t >= tween.ms) tween = null;
      }
      if (st.mode === 'orbit' || st.mode === 'top') { controls.autoRotate = st.spin && st.mode === 'orbit'; controls.autoRotateSpeed = 2.2; controls.update(); }
      else updateFP(dt);
      const pulse = 0.14 + Math.sin(now / 260) * 0.05; selVis.userData.mesh.material.opacity = pulse;
      if (st.selected != null) placeVis(selVis, st.selected, 0.08);
      if (st.isolate != null) stage.rotation.y += dt * 0.2;
      renderer.render(scene, camera);
    }
    function start() { if (running) return; running = true; lastT = performance.now(); resize(); requestAnimationFrame(frame); }
    function stop() { running = false; }

    /* ---------- public API ---------- */
    function focusOn(id) {
      const e = entries.get(id); if (!e) return;
      const b = boxOf(e), c = b.getCenter(new T.Vector3()), s = b.getSize(new T.Vector3()), r = Math.max(s.x, s.y, s.z, 0.6);
      if (st.mode === 'first' || st.mode === 'third') { setMode('orbit', { keepCam: true }); camera.position.set(fp.x, 3, fp.z); }
      const tall = proj && proj.wallH ? proj.wallH : 3, dir = new T.Vector3(1, r < tall ? 2.6 : 0.75, 1).normalize(); // look down past the walls at room-sized things
      if (st.mode === 'top') flyTo(new T.Vector3(c.x, r * 2.6 + 2, c.z + 0.001), c, 650);
      else flyTo(c.clone().add(dir.multiplyScalar(r * 2.3 + 2.5)), c, 650);
    }
    function isolate(id) {
      if (id == null) { st.isolate = null; stage.visible = false; controls.autoRotate = false; st.spin = false; applyVis(); return; }
      const e = entries.get(id); if (!e) return;
      if (st.mode === 'first' || st.mode === 'third') setMode('orbit', { keepCam: true });
      st.isolate = id; st.selected = id;
      applyVis();
      const b = boxOf(e), c = b.getCenter(new T.Vector3()), s = b.getSize(new T.Vector3()), r = Math.max(s.x, s.y, s.z, 0.6);
      stage.visible = true; stage.scale.set(Math.max(s.x, s.z) * 0.9 + 0.6, 1, Math.max(s.x, s.z) * 0.9 + 0.6); stage.position.set(c.x, b.min.y - 0.025, c.z);
      controls.minPolarAngle = 0.02; controls.maxPolarAngle = Math.PI / 2 - 0.02;
      flyTo(c.clone().add(new T.Vector3(1, 0.7, 1).normalize().multiplyScalar(r * 2.3 + 1.5)), c, 650);
      st.spin = true;
    }
    function setButtons() {
      controls.mouseButtons = st.drawing ? { LEFT: -1, MIDDLE: T.MOUSE.DOLLY, RIGHT: T.MOUSE.PAN } : { LEFT: T.MOUSE.PAN, MIDDLE: T.MOUSE.DOLLY, RIGHT: T.MOUSE.ROTATE };
      controls.touches = st.drawing ? { ONE: -1, TWO: T.TOUCH.DOLLY_PAN } : { ONE: T.TOUCH.PAN, TWO: T.TOUCH.DOLLY_ROTATE };
    }
    function startDraw(color) {
      if (st.isolate != null) isolate(null);
      drawCol = new T.Color(color || '#22d3ee').getHex();
      if (st.mode !== 'top') setMode('top');
      st.drawing = true; setButtons(); selVis.visible = false;
    }
    function stopDraw() { st.drawing = false; drawStart = null; drawBoxV.visible = false; if (st.mode === 'top') { setButtons(); } if (cb.onMode) cb.onMode(st.mode); }
    function snapshot(w, h) {
      renderer.render(scene, camera);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const src = renderer.domElement, sa = src.width / src.height, da = w / h;
      let sw = src.width, sh = src.height, sx = 0, sy = 0;
      if (sa > da) { sw = src.height * da; sx = (src.width - sw) / 2; } else { sh = src.width / da; sy = (src.height - sh) / 2; }
      c.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
      try { return c.toDataURL('image/jpeg', 0.72); } catch (e) { return null; }
    }
    function getView() {
      return { mode: st.mode, style: st.style, pos: camera.position.toArray().map((v) => Math.round(v * 100) / 100), target: controls.target.toArray().map((v) => Math.round(v * 100) / 100), fp: { x: fp.x, z: fp.z, yaw: fp.yaw, pitch: fp.pitch, dist: fp.dist }, fov: camera.fov, section: st.section };
    }
    function applyView(v) {
      st.style = v.style || st.style; st.section = v.section || null; applyStyle();
      setMode(v.mode, { keepCam: true, instant: true });
      if (v.mode === 'first' || v.mode === 'third') { fp.x = v.fp.x; fp.z = v.fp.z; fp.yaw = v.fp.yaw; fp.pitch = v.fp.pitch; fp.dist = v.fp.dist || 4.5; avatar.position.set(fp.x, 0, fp.z); if (v.fov) { camera.fov = v.fov; camera.updateProjectionMatrix(); } updateFP(0); }
      else flyTo(new T.Vector3().fromArray(v.pos), new T.Vector3().fromArray(v.target), 700);
      applyVis();
    }
    function zoom(f) {
      if (st.mode === 'first') { camera.fov = Math.max(30, Math.min(95, camera.fov * f)); camera.updateProjectionMatrix(); }
      else if (st.mode === 'third') fp.dist = Math.max(1.8, Math.min(14, fp.dist * f));
      else { const v = camera.position.clone().sub(controls.target).multiplyScalar(f); const L = v.length(); if (L > 0.8 && L < bounds.R * 4) flyTo(controls.target.clone().add(v), controls.target.clone(), 250); }
    }
    function resetView() { if (st.isolate != null) { isolate(null); } setMode(st.mode === 'first' || st.mode === 'third' ? st.mode : st.mode, { instant: false }); if (st.mode === 'first' || st.mode === 'third') { const s = proj.spawn || { x: 0, z: 0 }; placeAvatar(s.x, s.z, s.yaw || 0, true); updateFP(0); } }
    function rebuild(id) {
      const e = entries.get(id); const o = proj.objects.find((q) => q.id === id);
      if (e) { root.remove(e.group); e.group.traverse((m) => { if (m.geometry) m.geometry.dispose(); }); entries.delete(id); }
      if (o) buildEntry(o);
      rebuildColliders(); applyStyle(); applyVis();
    }
    return {
      startDraw, stopDraw, load, start, stop, resize, select, focusOn, isolate, snapshot, getView, applyView, zoom, resetView, rebuild, setMode, rebuildColliders,
      state: st, camera, controls,
      setStyle(s) { st.style = s; applyStyle(); },
      setHidden(set) { st.hidden = set; applyVis(); },
      refreshCategories() { Object.keys(catMats).forEach((k) => { catMats[k].color.set(st.cats[k].color); catMats[k].emissive.set(st.cats[k].color); }); entries.forEach((e) => { const nm = catMat(e.o.catId); e.parts.forEach((m) => { m.userData.mats.cat = nm; }); }); applyStyle(); },
      setCat(o) { /* category of object changed */ const e = entries.get(o.id); if (e) rebuild(o.id); },
      setSection(id) { st.section = id; applyVis(); if (st.mode === 'orbit' || st.mode === 'top') setMode(st.mode, { instant: false }); },
      setCut(v) { st.cut = v; applyVis(); },
      setEst(v) { st.showEst = v; applyEst(); },
      setCeiling(v) { st.showCeil = v; applyVis(); },
      setOverlay,
      setSpin(v) { st.spin = v; },
      walkTo(id) { const o = proj.objects.find((q) => q.id === id); if (!o) return; const a = Math.max(o.w, o.d) / 2 + 1.4; placeAvatar(o.x, o.z + a, 0, true); fp.yaw = Math.atan2(fp.x - o.x, fp.z - o.z) + Math.PI; setMode(st.mode === 'third' ? 'third' : 'first', { keepAvatar: true }); },
      press(code, on) { keys[code] = on; },
      get avatar() { return { x: fp.x, z: fp.z, yaw: fp.yaw }; },
      get bounds() { return bounds; },
      groundPointInFront() { return { x: fp.x - Math.sin(fp.yaw) * 2.5, z: fp.z - Math.cos(fp.yaw) * 2.5 }; },
      get target() { return controls.target; },
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
