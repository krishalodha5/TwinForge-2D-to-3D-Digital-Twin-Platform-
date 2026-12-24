/*
 * Structured layout -> TwinForge project.
 *
 * A "layout" is the architecture-level description that the Claude API returns for any input (floor plan,
 * sketch, photo, PDF, text description): wall centre-lines, doors and windows on those walls, room polygons and
 * identified objects. This module turns it into the project JSON that scene.js renders: grid-based floor, wall
 * pieces with openings cut out of them, rooms/sections, categorised objects with IDs, spawn point and assumptions.
 *
 * Pure JavaScript with no DOM access, so the same code runs in the browser and in the Node server (server.mjs).
 * Plan coordinates: x to the right, y down (as in the image). World: x = plan x, z = plan y, centred on 0.
 */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});

  /* ---------- vocabulary shared with the server's JSON schema ---------- */
  const ROOM_TYPES = ['living', 'bedroom', 'kitchen', 'dining', 'bathroom', 'toilet', 'laundry', 'closet', 'storage', 'garage', 'hallway', 'entrance',
    'stairs', 'balcony', 'office', 'meeting', 'open_office', 'reception', 'warehouse_floor', 'loading_bay', 'production', 'utility', 'outdoor', 'other'];
  const OPENING_TYPES = ['door', 'double_door', 'sliding_door', 'window', 'garage_door', 'dock_door', 'archway'];
  const MODELS = ['bed', 'sofa', 'table', 'chair', 'desk', 'wardrobe', 'counter', 'bathtub', 'shower', 'toilet', 'sink', 'stairs', 'car', 'rack', 'plant', 'column', 'generic'];
  const FLOOR_OF_ROOM = {
    bathroom: 'bath', toilet: 'bath', laundry: 'bath', kitchen: 'kitchen', garage: 'garage', loading_bay: 'garage', warehouse_floor: 'garage',
    production: 'garage', utility: 'garage', outdoor: 'garage', closet: 'closet', storage: 'closet',
  };
  const SPAWN_ROOMS = ['living', 'entrance', 'hallway', 'reception', 'open_office', 'warehouse_floor', 'production', 'office', 'dining'];
  // categories that mean roughly the same thing in different environments, tried in order when the AI picks an id the project lacks
  const CAT_GROUPS = [['furniture', 'desk', 'meeting'], ['cabinet', 'storage', 'container'], ['appliance', 'equipment', 'machinery', 'line'],
    ['fixture', 'facility'], ['empty', 'rug'], ['restricted', 'f'], ['loading', 'e'], ['finished', 'raw']];

  const PLACEHOLDER_CATS = ['a', 'b', 'c', 'd', 'e', 'f'];

  function allCategoryIds() {
    const s = new Set(['structure', 'unclassified']);
    Object.keys(DT.ENVS).forEach((k) => DT.ENVS[k].cats.forEach((c) => { if (PLACEHOLDER_CATS.indexOf(c.id) < 0) s.add(c.id); }));
    return Array.from(s);
  }
  function catDef(id) {
    for (const k of Object.keys(DT.ENVS)) { const c = DT.ENVS[k].cats.find((q) => q.id === id); if (c) return Object.assign({}, c); }
    return null;
  }

  /* ---------- image sizing (what Claude actually sees) ---------- */
  function roundHalfEven(x) { const f = Math.floor(x), d = x - f; if (d > 0.5 + 1e-9) return f + 1; if (d < 0.5 - 1e-9) return f; return f % 2 === 0 ? f : f + 1; }
  /** Size the API resizes an image to (Claude Opus 4.7+ high-resolution tier by default). Coordinates Claude returns are in this space. */
  function resizedSize(width, height, maxEdge, maxTokens) {
    maxEdge = maxEdge || 2576; maxTokens = maxTokens || 4784;
    const fits = (w, h) => Math.ceil(w / 28) * 28 <= maxEdge && Math.ceil(h / 28) * 28 <= maxEdge && Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens;
    if (fits(width, height)) return [width, height];
    if (height > width) { const r = resizedSize(height, width, maxEdge, maxTokens); return [r[1], r[0]]; }
    const aspect = width / height;
    let lo = 1, hi = width;
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (fits(mid, Math.max(roundHalfEven(mid / aspect), 1))) lo = mid; else hi = mid; }
    return [lo, Math.max(roundHalfEven(lo / aspect), 1)];
  }

  /* ---------- geometry helpers ---------- */
  const fin = (v) => typeof v === 'number' && isFinite(v);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const r3 = (v) => Math.round(v * 1000) / 1000;
  function polyArea(P) { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p.x * q.y - q.x * p.y; } return a / 2; }
  function polyCentroid(P) {
    const A = polyArea(P); if (Math.abs(A) < 1e-9) { let x = 0, y = 0; P.forEach((p) => { x += p.x; y += p.y; }); return { x: x / P.length, y: y / P.length }; }
    let cx = 0, cy = 0;
    for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], f = p.x * q.y - q.x * p.y; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f; }
    return { x: cx / (6 * A), y: cy / (6 * A) };
  }
  function inPoly(P, x, y) {
    let c = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const a = P[i], b = P[j];
      if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  }
  /** Distance from point to segment, plus the parameter t (metres from a) of the closest point. */
  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-12, L = Math.sqrt(L2);
    const u = clamp(((px - ax) * dx + (py - ay) * dy) / L2, 0, 1);
    const qx = ax + u * dx, qy = ay + u * dy;
    return { d: Math.hypot(px - qx, py - qy), t: u * L, len: L, uRaw: ((px - ax) * dx + (py - ay) * dy) / L2 };
  }
  /** World-space corners of an object footprint, honouring its rotation (three.js rotation.y convention). */
  function corners(o) {
    const c = Math.cos(o.rot || 0), s = Math.sin(o.rot || 0), hw = o.w / 2, hd = o.d / 2;
    return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map((p) => [o.x + p[0] * c + p[1] * s, o.z - p[0] * s + p[1] * c]);
  }
  /** Calls fn(cellIndex) for every grid cell whose centre lies inside the (padded) footprint of o. */
  function rasterObj(grid, o, pad, fn) {
    const { gw, gh, cellM } = grid, rot = o.rot || 0, c = Math.cos(rot), s = Math.sin(rot);
    const hw = o.w / 2 + pad, hd = o.d / 2 + pad, cs = corners(Object.assign({}, o, { w: o.w + 2 * pad, d: o.d + 2 * pad }));
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    cs.forEach((p) => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); });
    const gx0 = Math.max(0, Math.floor(x0 / cellM + gw / 2)), gx1 = Math.min(gw - 1, Math.floor(x1 / cellM + gw / 2));
    const gy0 = Math.max(0, Math.floor(z0 / cellM + gh / 2)), gy1 = Math.min(gh - 1, Math.floor(z1 / cellM + gh / 2));
    for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
      const wx = (gx + 0.5 - gw / 2) * cellM - o.x, wz = (gy + 0.5 - gh / 2) * cellM - o.z;
      const lx = wx * c - wz * s, lz = wx * s + wz * c;
      if (Math.abs(lx) <= hw && Math.abs(lz) <= hd) fn(gy * gw + gx);
    }
  }
  function rectsFromMask(mask, w, h) { // horizontal runs merged across rows with identical extents
    const out = []; let active = new Map();
    for (let y = 0; y < h; y++) {
      const next = new Map(); let x = 0;
      while (x < w) {
        if (!mask[y * w + x]) { x++; continue; }
        const s = x; while (x < w && mask[y * w + x]) x++;
        const key = s + ':' + (x - 1), a = active.get(key);
        if (a) { a[3] = y; next.set(key, a); active.delete(key); } else next.set(key, [s, y, x - 1, y]);
      }
      active.forEach((r) => out.push(r)); active = next;
    }
    active.forEach((r) => out.push(r));
    return out;
  }

  /* ---------- wall clean-up ---------- */
  const SNAP_DEG = 4;
  function snapAxis(w) {
    const ang = Math.abs((Math.atan2(w.y2 - w.y1, w.x2 - w.x1) * 180) / Math.PI) % 180;
    if (ang < SNAP_DEG || ang > 180 - SNAP_DEG) { const y = (w.y1 + w.y2) / 2; w.y1 = w.y2 = y; }
    else if (Math.abs(ang - 90) < SNAP_DEG) { const x = (w.x1 + w.x2) / 2; w.x1 = w.x2 = x; }
  }
  function cleanWalls(walls, tol) {
    // 1. merge nearby endpoints so corners meet
    const pts = [];
    walls.forEach((w, i) => { pts.push({ w: i, e: 1, x: w.x1, y: w.y1 }); pts.push({ w: i, e: 2, x: w.x2, y: w.y2 }); });
    const used = new Uint8Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      if (used[i]) continue;
      const cl = [i]; used[i] = 1;
      for (let j = i + 1; j < pts.length; j++) if (!used[j] && Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y) <= tol) { cl.push(j); used[j] = 1; }
      if (cl.length < 2) continue;
      let x = 0, y = 0; cl.forEach((k) => { x += pts[k].x; y += pts[k].y; }); x /= cl.length; y /= cl.length;
      cl.forEach((k) => { const w = walls[pts[k].w]; if (pts[k].e === 1) { w.x1 = x; w.y1 = y; } else { w.x2 = x; w.y2 = y; } w['j' + pts[k].e] = true; });
    }
    walls.forEach(snapAxis);
    // 2. T-junctions: a free endpoint close to another wall is moved onto it
    walls.forEach((w, i) => {
      [1, 2].forEach((e) => {
        if (w['j' + e]) return;
        const px = w['x' + e], py = w['y' + e];
        let best = null;
        walls.forEach((v, k) => {
          if (k === i) return;
          const r = segDist(px, py, v.x1, v.y1, v.x2, v.y2);
          if (r.d <= tol + v.th / 2 && r.uRaw > -0.02 && r.uRaw < 1.02 && (!best || r.d < best.d)) best = { d: r.d, v, u: clamp(r.uRaw, 0, 1) };
        });
        if (best) { w['x' + e] = best.v.x1 + (best.v.x2 - best.v.x1) * best.u; w['y' + e] = best.v.y1 + (best.v.y2 - best.v.y1) * best.u; w['j' + e] = true; }
      });
    });
    walls.forEach(snapAxis);
    // 3. collinear, overlapping axis-aligned walls (duplicates in the AI output) are merged into one
    const out = [];
    walls.forEach((w) => {
      if (Math.hypot(w.x2 - w.x1, w.y2 - w.y1) < 0.05) return;
      const h = w.y1 === w.y2, v = w.x1 === w.x2;
      const m = (h || v) && out.find((q) => q.ext === w.ext && (h ? q.y1 === q.y2 && Math.abs(q.y1 - w.y1) < Math.max(q.th, w.th) / 2 && Math.min(Math.max(q.x1, q.x2), Math.max(w.x1, w.x2)) > Math.max(Math.min(q.x1, q.x2), Math.min(w.x1, w.x2)) + 0.01
        : q.x1 === q.x2 && Math.abs(q.x1 - w.x1) < Math.max(q.th, w.th) / 2 && Math.min(Math.max(q.y1, q.y2), Math.max(w.y1, w.y2)) > Math.max(Math.min(q.y1, q.y2), Math.min(w.y1, w.y2)) + 0.01));
      if (m) {
        if (h) { const a = Math.min(m.x1, m.x2, w.x1, w.x2), b = Math.max(m.x1, m.x2, w.x1, w.x2); m.x1 = a; m.x2 = b; }
        else { const a = Math.min(m.y1, m.y2, w.y1, w.y2), b = Math.max(m.y1, m.y2, w.y1, w.y2); m.y1 = a; m.y2 = b; }
        m.th = Math.max(m.th, w.th); m.src = m.src.concat(w.src); m.j1 = m.j1 || w.j1; m.j2 = m.j2 || w.j2;
      } else out.push(w);
    });
    return out;
  }

  /* ---------- main conversion ---------- */
  /**
   * @param {object} L  layout (see server.mjs LAYOUT_SCHEMA)
   * @param {object} o  { env, widthM, wallH, imageW, imageH, model, source }
   *                    env/widthM/wallH are the user's overrides (null = let the layout decide).
   */
  function toProject(L, o) {
    o = o || {};
    L = L || {};
    const envId = o.env && DT.ENVS[o.env] ? o.env : DT.ENVS[L.environment] ? L.environment : 'generic';
    const env = DT.ENVS[envId];
    const px = L.units === 'px';
    // scale: metres per layout unit
    let mpu = 1, scaleSource = 'assumed', scaleNote = '';
    if (px) {
      const imgW = o.imageW || 1000;
      if (o.widthM > 0) { mpu = o.widthM / imgW; scaleSource = 'user'; scaleNote = 'Scale: you gave the image width as ' + o.widthM + ' m.'; }
      else if (fin(L.metres_per_unit) && L.metres_per_unit > 0) { mpu = L.metres_per_unit; scaleSource = 'drawing'; scaleNote = 'Scale (' + r3(mpu * 100) + ' cm per pixel) was read from the input: ' + (L.scale_basis || 'no reason given') + '.'; }
      else { mpu = env.widthM / imgW; scaleNote = 'Scale is assumed: the image is taken as ' + env.widthM + ' m wide.'; }
      const span = imgW * mpu;
      if (!(span > 2 && span < 3000)) { mpu = env.widthM / imgW; scaleSource = 'assumed'; scaleNote = 'The scale in the AI output was implausible, so the image is taken as ' + env.widthM + ' m wide. Enter the real width for exact dimensions.'; }
    } else {
      mpu = fin(L.metres_per_unit) && L.metres_per_unit > 0 ? L.metres_per_unit : 1;
      scaleSource = o.source === 'text' ? 'designed' : 'estimated';
      scaleNote = o.source === 'text' ? 'Dimensions were chosen by the AI to fit your description (typical room sizes and clearances).' : 'Dimensions are estimated by the AI: ' + (L.scale_basis || 'from typical object sizes') + '.';
    }
    const M = (v) => v * mpu;
    const wallH = clamp(o.wallH || (fin(L.wall_height_m) && L.wall_height_m > 0 ? L.wall_height_m : env.wallH), 2, 30);
    const defTh = envId === 'warehouse' || envId === 'factory' ? 0.25 : 0.15;

    /* walls (metres, plan coordinates) */
    let walls = [];
    (L.walls || []).forEach((w, i) => {
      if (![w.x1, w.y1, w.x2, w.y2].every(fin)) return;
      const th = clamp(fin(w.thickness) && w.thickness > 0 ? M(w.thickness) : defTh, 0.08, 1.2);
      const x1 = M(w.x1), y1 = M(w.y1), x2 = M(w.x2), y2 = M(w.y2);
      if (Math.hypot(x2 - x1, y2 - y1) < 0.1) return;
      walls.push({ x1, y1, x2, y2, th, ext: !!w.exterior, src: [i] });
    });
    const avgTh = walls.length ? walls.reduce((a, w) => a + w.th, 0) / walls.length : defTh;
    walls = cleanWalls(walls, clamp(avgTh * 1.5, 0.12, 0.45));
    walls.forEach((w) => { w.len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1); w.cuts = []; });

    /* openings -> cuts on their host walls */
    const OP = { door: 'door', double_door: 'door', sliding_door: 'wide', window: 'window', garage_door: 'dock', dock_door: 'dock', archway: 'wide' };
    const NAME = { door: 'Door', double_door: 'Double door', sliding_door: 'Sliding door', window: 'Window', garage_door: 'Garage door', dock_door: 'Dock door', archway: 'Opening' };
    let droppedOps = 0;
    (L.openings || []).forEach((q) => {
      if (![q.x, q.y, q.width].every(fin)) { droppedOps++; return; }
      const x = M(q.x), y = M(q.y), ow = clamp(M(q.width), 0.4, 14);
      let best = null;
      walls.forEach((w) => {
        const r = segDist(x, y, w.x1, w.y1, w.x2, w.y2);
        const pref = w.src.indexOf(q.wall_index) >= 0 ? 0.5 : 1; // the wall the AI named wins ties
        const score = r.d * pref;
        if (r.d <= Math.max(0.6, w.th * 2.5) && (!best || score < best.score)) best = { score, w, t: r.t };
      });
      if (!best) { droppedOps++; return; }
      const w = best.w, a = clamp(best.t - ow / 2, 0, w.len), b = clamp(best.t + ow / 2, 0, w.len);
      if (b - a < 0.35) { droppedOps++; return; }
      w.cuts.push({ a, b, type: OPENING_TYPES.indexOf(q.type) >= 0 ? q.type : 'door' });
    });

    /* objects: wall pieces and openings */
    const p = {
      kind: 'floorplan', env: envId, wallH, widthM: 0, scaleSource: scaleSource === 'user' ? 'user' : 'assumed', scaleBasis: scaleSource,
      cats: DT.newCats(envId), objects: [], rooms: [], floor: [], views: [], _seq: 0, grid: null,
      source: { engine: 'claude', model: o.model || null, input: L.input_type || o.source || 'unknown', title: L.title || '', summary: L.summary || '' },
    };
    const counters = {};
    const catOf = (id) => p.cats.find((c) => c.id === id);
    function mk(catId, fields, label) {
      const cat = catOf(catId) || catOf('unclassified');
      const id = p._seq++;
      const key = label ? 'L:' + label.toLowerCase() : cat.id;
      counters[key] = (counters[key] || 0) + 1;
      const ob = Object.assign({
        id, uid: env.code + '-' + cat.id.slice(0, 3).toUpperCase() + '-' + DT.pad(id + 1),
        name: (label || cat.single) + ' ' + DT.pad(counters[key], 2), catId: cat.id, y0: 0, verified: false, section: '',
      }, fields);
      p.objects.push(ob);
      return ob;
    }
    const pieces = []; // [{x,y (plan centre), ...}] kept for the floor raster before centring
    walls.forEach((w) => {
      const ux = (w.x2 - w.x1) / w.len, uy = (w.y2 - w.y1) / w.len;
      const axis = w.y1 === w.y2 ? 'h' : w.x1 === w.x2 ? 'v' : 'r';
      const rot = axis === 'r' ? Math.atan2(-uy, ux) : 0;
      // non-overlapping cuts in order
      const cuts = w.cuts.sort((m, n) => m.a - n.a), kept = [];
      cuts.forEach((c) => { const prev = kept[kept.length - 1]; if (prev && c.a < prev.b + 0.1) { c.a = prev.b + 0.1; } if (c.b - c.a >= 0.35) kept.push(c); else droppedOps++; });
      let s = 0;
      const seg = (a, b, isOpening, c) => {
        // extend true wall ends by half the thickness so corners close; cut edges stay where they are
        const ea = !isOpening && a === 0 ? w.th / 2 : 0, eb = !isOpening && b === w.len ? w.th / 2 : 0;
        const a2 = a - ea, b2 = b + eb, L2 = b2 - a2;
        if (L2 < 0.04) return;
        const mx = w.x1 + ux * (a2 + b2) / 2, my = w.y1 + uy * (a2 + b2) / 2;
        const dims = axis === 'v' ? { w: w.th, d: L2 } : { w: L2, d: w.th };
        pieces.push({ mx, my, axis, rot, dims, isOpening, c, wall: w, L2 });
      };
      kept.forEach((c) => { if (c.a > s) seg(s, c.a, false); seg(c.a, c.b, true, c); s = c.b; });
      if (s < w.len) seg(s, w.len, false);
    });

    /* rooms (plan metres) */
    const rooms = [];
    (L.rooms || []).forEach((r) => {
      const P = (r.polygon || []).filter((q) => q && fin(q.x) && fin(q.y)).map((q) => ({ x: M(q.x), y: M(q.y) }));
      if (P.length < 3) return;
      const A = Math.abs(polyArea(P));
      if (A < 0.4) return;
      rooms.push({ name: String(r.name || '').trim() || null, type: ROOM_TYPES.indexOf(r.type) >= 0 ? r.type : 'other', P, A });
    });

    /* identified objects (plan metres) */
    const items = [];
    const used = new Set();
    (L.objects || []).forEach((q) => {
      if (![q.x, q.y, q.width, q.depth].every(fin)) return;
      let w = clamp(M(Math.abs(q.width)), 0.05, 80), d = clamp(M(Math.abs(q.depth)), 0.05, 80);
      let deg = fin(q.rotation_deg) ? ((q.rotation_deg % 360) + 360) % 360 : 0, rot = 0;
      const near90 = Math.round(deg / 90) * 90;
      if (Math.abs(deg - near90) <= 8) { if (near90 % 180 === 90) { const t = w; w = d; d = t; } }
      else rot = (-deg * Math.PI) / 180; // clockwise on the plan = negative rotation about +y
      let catId = q.category;
      const model = MODELS.indexOf(q.model) >= 0 && q.model !== 'generic' ? q.model : null;
      items.push({ x: M(q.x), y: M(q.y), w, d, rot, catId, model, label: String(q.label || '').trim().slice(0, 60), h: q.height_m, y0: q.elevation_m, conf: q.confidence });
      used.add(catId);
    });
    // make sure every category the AI used exists in the project; map unknown ones to the closest available
    used.forEach((id) => {
      if (catOf(id)) return;
      const def = catDef(id);
      if (def) p.cats.splice(p.cats.length - 3, 0, def);
    });
    items.forEach((it) => {
      if (catOf(it.catId)) return;
      const grp = CAT_GROUPS.find((gr) => gr.indexOf(it.catId) >= 0);
      const alt = grp && grp.find((id) => catOf(id));
      it.catId = alt || (it.model && DT.KINDS[it.model] && catOf(DT.KINDS[it.model].cat) ? DT.KINDS[it.model].cat : 'unclassified');
    });
    if (envId === 'generic') { // placeholder categories (Type A, Type B…) make no sense once real ones exist
      const inUse = new Set(items.map((it) => it.catId));
      p.cats = p.cats.filter((c) => PLACEHOLDER_CATS.indexOf(c.id) < 0 || inUse.has(c.id));
    }

    /* centre everything on the origin */
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    const grow = (x, y) => { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y); };
    walls.forEach((w) => { grow(w.x1, w.y1); grow(w.x2, w.y2); });
    rooms.forEach((r) => r.P.forEach((q) => grow(q.x, q.y)));
    items.forEach((it) => { const e = Math.max(it.w, it.d) / 2; grow(it.x - e, it.y - e); grow(it.x + e, it.y + e); });
    if (!isFinite(bx0)) { bx0 = by0 = 0; bx1 = by1 = 6; }
    if (bx1 - bx0 < 2) { bx0 -= 1; bx1 += 1; } if (by1 - by0 < 2) { by0 -= 1; by1 += 1; }
    const ox = (bx0 + bx1) / 2, oy = (by0 + by1) / 2;
    const margin = 1.5, ex = bx1 - bx0 + 2 * margin, ez = by1 - by0 + 2 * margin;
    const cellM = Math.max(0.05, Math.ceil((Math.max(ex, ez) / 700) * 100) / 100); // fine cells keep angled walls' floor edges smooth
    const gw = Math.ceil(ex / cellM / 2) * 2, gh = Math.ceil(ez / cellM / 2) * 2;
    p.grid = { gw, gh, cellM };
    p.widthM = r3(gw * cellM);
    if (px && o.imageW && o.imageH) p.overlay = { x0: r3(-ox), z0: r3(-oy), x1: r3(o.imageW * mpu - ox), z1: r3(o.imageH * mpu - oy) };

    /* build wall + opening objects in world coordinates */
    pieces.forEach((pc) => {
      const x = r3(pc.mx - ox), z = r3(pc.my - oy);
      const base = { axis: pc.axis, x, z, w: r3(pc.dims.w), d: r3(pc.dims.d) };
      if (pc.axis === 'r') base.rot = r3(pc.rot);
      if (!pc.isOpening) {
        mk('structure', Object.assign(base, { type: 'wall', h: wallH, exterior: pc.wall.ext, prov: { fp: px ? 'plan' : 'estimated', h: 'estimated' }, basis: 'ai-wall', conf: 0.85 }));
        return;
      }
      const t = pc.c.type, sub = OP[t] || 'door';
      const ob = mk('openings', Object.assign(base, {
        type: 'opening', sub, ow: r3(pc.L2), exterior: pc.wall.ext, aiType: t,
        h: sub === 'window' ? 1.2 : sub === 'dock' ? Math.min(wallH, envId === 'warehouse' || envId === 'factory' ? 4 : 2.4) : Math.min(wallH, 2.1),
        prov: { fp: px ? 'plan' : 'estimated', h: 'estimated' }, basis: 'ai-opening', conf: 0.75,
      }));
      counters['op:' + t] = (counters['op:' + t] || 0) + 1;
      ob.name = NAME[t] + ' ' + DT.pad(counters['op:' + t], 2);
    });
    p.objects.forEach((q) => { if (q.type === 'wall') q.name = (q.exterior ? 'Exterior wall ' : 'Wall ') + DT.pad(q.id + 1, 2); });

    /* floor: enclosed area (flood fill from outside, walls and openings block) + room polygons */
    const N = gw * gh, barrier = new Uint8Array(N), floor = new Uint8Array(N);
    p.objects.forEach((q) => { if (q.type === 'wall' || q.type === 'opening') rasterObj(p.grid, q, q.rot ? cellM * 0.75 : cellM * 0.5, (c) => { barrier[c] = 1; }); });
    const outside = new Uint8Array(N), stack = [];
    for (let x = 0; x < gw; x++) { stack.push(x, (gh - 1) * gw + x); }
    for (let y = 0; y < gh; y++) { stack.push(y * gw, y * gw + gw - 1); }
    while (stack.length) {
      const c = stack.pop(); if (outside[c] || barrier[c]) continue; outside[c] = 1;
      const x = c % gw, y = (c - x) / gw;
      if (x > 0) stack.push(c - 1); if (x < gw - 1) stack.push(c + 1); if (y > 0) stack.push(c - gw); if (y < gh - 1) stack.push(c + gw);
    }
    let enclosed = 0;
    for (let c = 0; c < N; c++) if (!outside[c] && !barrier[c]) enclosed++;
    const wx = (gx) => (gx + 0.5 - gw / 2) * cellM, wz = (gy) => (gy + 0.5 - gh / 2) * cellM;
    const worldRooms = rooms.map((r) => ({ name: r.name, type: r.type, A: r.A, P: r.P.map((q) => ({ x: q.x - ox, y: q.y - oy })) }));
    const roomOfCell = new Int16Array(N).fill(-1);
    worldRooms.forEach((r, i) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      r.P.forEach((q) => { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); });
      for (let gy = Math.max(0, Math.floor(y0 / cellM + gh / 2)); gy <= Math.min(gh - 1, Math.floor(y1 / cellM + gh / 2)); gy++)
        for (let gx = Math.max(0, Math.floor(x0 / cellM + gw / 2)); gx <= Math.min(gw - 1, Math.floor(x1 / cellM + gw / 2)); gx++) {
          const c = gy * gw + gx;
          if (inPoly(r.P, wx(gx), wz(gy))) { floor[c] = 1; if (roomOfCell[c] < 0 || worldRooms[roomOfCell[c]].A > r.A) roomOfCell[c] = i; }
        }
    });
    let floorNote = '';
    // enclosed: everything inside the envelope, minus the outermost layer of wall cells (on angled walls those cells
    // stick out of the wall face as a staircase; under straight walls the wall itself covers the floor edge)
    const touchesOutside = (c) => { const x = c % gw; return (x > 0 && outside[c - 1]) || (x < gw - 1 && outside[c + 1]) || (c >= gw && outside[c - gw]) || (c < N - gw && outside[c + gw]); };
    if (enclosed >= 0.02 * N) for (let c = 0; c < N; c++) { if (!outside[c] && !(barrier[c] && touchesOutside(c))) floor[c] = 1; }
    else {
      for (let c = 0; c < N; c++) if (barrier[c]) floor[c] = 1;
      let any = 0; for (let c = 0; c < N; c++) any += floor[c] && !barrier[c];
      if (!any) { // nothing enclosed and no rooms: floor = bounding box of everything
        const gx0 = Math.floor((bx0 - ox) / cellM + gw / 2), gx1 = Math.floor((bx1 - ox) / cellM + gw / 2), gy0 = Math.floor((by0 - oy) / cellM + gh / 2), gy1 = Math.floor((by1 - oy) / cellM + gh / 2);
        for (let gy = Math.max(0, gy0); gy <= Math.min(gh - 1, gy1); gy++) for (let gx = Math.max(0, gx0); gx <= Math.min(gw - 1, gx1); gx++) floor[gy * gw + gx] = 1;
        floorNote = 'The walls do not enclose an area, so the floor covers the bounding box of everything found.';
      }
    }
    p.floor = rectsFromMask(floor, gw, gh);

    /* rooms / sections */
    const LET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', nameCount = {};
    if (worldRooms.length) {
      worldRooms.forEach((r, i) => {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        r.P.forEach((q) => { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); z0 = Math.min(z0, q.y); z1 = Math.max(z1, q.y); });
        let cen = polyCentroid(r.P);
        if (!inPoly(r.P, cen.x, cen.y)) { // concave room: use the room cell nearest to the centroid
          let bd = Infinity, bc = null;
          for (let c = 0; c < N; c++) if (roomOfCell[c] === i) { const gx = c % gw, gy = (c - gx) / gw, dd = Math.hypot(wx(gx) - cen.x, wz(gy) - cen.y); if (dd < bd) { bd = dd; bc = { x: wx(gx), y: wz(gy) }; } }
          if (bc) cen = bc;
        }
        let nm = r.name || (r.type.charAt(0).toUpperCase() + r.type.slice(1).replace(/_/g, ' '));
        nameCount[nm] = (nameCount[nm] || 0) + 1;
        if (nameCount[nm] > 1) nm += ' ' + nameCount[nm];
        p.rooms.push({ id: 'r' + (i + 1), name: nm, type: r.type, ftype: FLOOR_OF_ROOM[r.type] || 'living', x0: r3(x0), z0: r3(z0), x1: r3(x1), z1: r3(z1), area: Math.round(r.A * 10) / 10, cx: r3(cen.x), cz: r3(cen.y), poly: r.P.map((q) => [r3(q.x), r3(q.y)]) });
      });
    } else { // no rooms in the layout: connected floor regions between walls
      const lab = new Int32Array(N).fill(-1), comps = [];
      for (let c0 = 0; c0 < N; c0++) {
        if (!floor[c0] || barrier[c0] || lab[c0] >= 0) continue;
        const q = [c0], cm = { n: 0, sx: 0, sy: 0, x0: gw, y0: gh, x1: 0, y1: 0, cells: q }; lab[c0] = comps.length;
        for (let h = 0; h < q.length; h++) {
          const c = q[h], x = c % gw, y = (c - x) / gw; cm.n++; cm.sx += x; cm.sy += y;
          cm.x0 = Math.min(cm.x0, x); cm.x1 = Math.max(cm.x1, x); cm.y0 = Math.min(cm.y0, y); cm.y1 = Math.max(cm.y1, y);
          for (const j of [x > 0 ? c - 1 : -1, x < gw - 1 ? c + 1 : -1, y > 0 ? c - gw : -1, y < gh - 1 ? c + gw : -1]) if (j >= 0 && floor[j] && !barrier[j] && lab[j] < 0) { lab[j] = comps.length; q.push(j); }
        }
        comps.push(cm);
      }
      comps.filter((cm) => cm.n * cellM * cellM >= 1).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0).forEach((cm, i) => {
        const idx = p.rooms.length;
        cm.cells.forEach((c) => { roomOfCell[c] = idx; });
        p.rooms.push({ id: 'r' + (i + 1), name: env.sec + ' ' + (env.letters ? LET[i % 26] : i + 1), type: 'other', ftype: 'living', x0: r3(wx(cm.x0) - cellM / 2), z0: r3(wz(cm.y0) - cellM / 2), x1: r3(wx(cm.x1) + cellM / 2), z1: r3(wz(cm.y1) + cellM / 2), area: Math.round(cm.n * cellM * cellM * 10) / 10, cx: r3(wx(cm.sx / cm.n)), cz: r3(wz(cm.sy / cm.n)) });
      });
    }
    const roomAt = (x, z) => {
      const gx = Math.floor(x / cellM + gw / 2), gy = Math.floor(z / cellM + gh / 2);
      if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) return null;
      const i = roomOfCell[gy * gw + gx]; return i >= 0 ? p.rooms[i] : null;
    };
    p.objects.forEach((q) => { // openings: the room on either side
      if (q.type !== 'opening') return;
      const n = q.axis === 'h' ? [0, 1] : q.axis === 'v' ? [1, 0] : [Math.sin(q.rot), Math.cos(q.rot)], off = Math.min(q.w, q.d) / 2 + 0.3;
      const r = roomAt(q.x + n[0] * off, q.z + n[1] * off) || roomAt(q.x - n[0] * off, q.z - n[1] * off);
      q.section = r ? r.name : '';
    });

    /* identified objects */
    items.forEach((it) => {
      const cat = catOf(it.catId) || catOf('unclassified');
      const kindH = it.model && DT.KINDS[it.model] ? DT.KINDS[it.model].h : null;
      const h = clamp(fin(it.h) && it.h > 0 ? it.h : kindH || cat.h || 1, cat.zone && cat.look !== 'zone-restricted' ? 0.02 : 0.03, 40);
      const x = r3(it.x - ox), z = r3(it.y - oy), r = roomAt(x, z);
      const ob = mk(cat.id, {
        type: cat.zone ? 'zone' : 'box', x, z, w: r3(it.w), d: r3(it.d), h: r3(h), y0: fin(it.y0) && it.y0 > 0 ? r3(Math.min(it.y0, 40)) : 0,
        prov: { fp: px ? 'plan' : 'estimated', h: 'estimated' }, basis: o.source === 'text' ? 'ai-design' : 'ai-detect-plan',
        label: it.label || null, conf: fin(it.conf) ? Math.round(clamp(it.conf, 0, 1) * 100) / 100 : 0.7, section: r ? r.name : '',
      }, it.label || null);
      if (it.rot) ob.rot = r3(it.rot);
      if (it.model) ob.kind = it.model;
    });

    /* spawn: open spot in the main living / circulation space, facing the longest free view */
    const occ = new Uint8Array(N);
    for (let c = 0; c < N; c++) if (barrier[c] || !floor[c]) occ[c] = 1;
    p.objects.forEach((q) => { if (q.type === 'box' && q.h > 0.3 && (q.y0 || 0) < 1.8) rasterObj(p.grid, q, 0.25, (c) => { occ[c] = 1; }); });
    const dist = new Int32Array(N).fill(-1), qq = [];
    for (let c = 0; c < N; c++) { const x = c % gw, y = (c - x) / gw; if (occ[c] || x === 0 || y === 0 || x === gw - 1 || y === gh - 1) { dist[c] = 0; qq.push(c); } }
    for (let h = 0; h < qq.length; h++) { const c = qq[h], x = c % gw, y = (c - x) / gw; for (const j of [x > 0 ? c - 1 : -1, x < gw - 1 ? c + 1 : -1, y > 0 ? c - gw : -1, y < gh - 1 ? c + gw : -1]) if (j >= 0 && dist[j] < 0) { dist[j] = dist[c] + 1; qq.push(j); } }
    const pref = p.rooms.filter((r) => SPAWN_ROOMS.indexOf(r.type) >= 0).sort((a, b) => b.area - a.area)[0] || p.rooms.slice().sort((a, b) => b.area - a.area)[0];
    const prefIdx = pref ? p.rooms.indexOf(pref) : -1;
    let bi = -1, bd = 0;
    for (let c = 0; c < N; c++) if (dist[c] > bd && (prefIdx < 0 || roomOfCell[c] === prefIdx)) { bd = dist[c]; bi = c; }
    if (bi < 0) for (let c = 0; c < N; c++) if (dist[c] > bd) { bd = dist[c]; bi = c; }
    if (bi >= 0) {
      const sx = bi % gw, sy = (bi - sx) / gw;
      let best = 0, yaw = 0;
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2, ux = Math.cos(ang), uz = Math.sin(ang);
        let t = 0; while (t < 600) { const x = Math.round(sx + ux * t), y = Math.round(sy + uz * t); if (x < 0 || y < 0 || x >= gw || y >= gh || dist[y * gw + x] === 0) break; t++; }
        if (t > best) { best = t; yaw = Math.atan2(-ux, -uz); }
      }
      p.spawn = { x: r3(wx(sx)), z: r3(wz(sy)), yaw: r3(yaw) };
    } else p.spawn = { x: 0, z: 0, yaw: 0 };

    /* report + honest assumptions */
    const nWalls = p.objects.filter((q) => q.type === 'wall').length, nOps = p.objects.filter((q) => q.type === 'opening').length;
    p.report = { walls: nWalls, openings: nOps, rooms: p.rooms.length, objects: p.objects.filter((q) => q.type === 'box' || q.type === 'zone').length, ai: 'claude', model: o.model || null, input: p.source.input };
    const INPUT = { floor_plan: 'a floor plan', hand_sketch: 'a hand sketch', photo_interior: 'an interior photograph', photo_exterior: 'an exterior photograph', elevation_or_section: 'an elevation or section drawing', perspective_render: 'a 3D / perspective view', site_plan: 'a site plan', text_description: 'a text description', other: 'an image' };
    p.assumptions = [
      'Layout extracted by ' + (o.model || 'Claude') + ' from ' + (INPUT[L.input_type] || 'the input') + '. Walls, doors, windows, rooms and objects were identified by the AI and then cleaned up (corners joined, near-straight walls straightened, openings cut into their walls).',
      scaleNote,
      'Wall and ceiling height: ' + wallH + ' m' + (o.wallH ? ' (your value).' : fin(L.wall_height_m) && L.wall_height_m > 0 ? ' (estimated by the AI).' : ' (environment default).'),
      'Object heights are typical values for each object type unless the input showed them. Rename, recategorise or resize anything that is wrong.',
    ];
    if (L.input_type === 'photo_interior' || L.input_type === 'photo_exterior' || L.input_type === 'perspective_render' || L.input_type === 'elevation_or_section') p.assumptions.push('A plan was inferred from a non-plan view, so walls and objects outside the visible area are the AI\'s best guess.');
    if (droppedOps) p.assumptions.push(droppedOps + ' door/window position(s) in the AI output did not sit on any wall and were left out.');
    if (floorNote) p.assumptions.push(floorNote);
    (L.notes || []).slice(0, 8).forEach((n) => { if (typeof n === 'string' && n.trim()) p.assumptions.push('AI note: ' + n.trim()); });
    return p;
  }

  DT.layout = { toProject, resizedSize, corners, rasterObj, allCategoryIds, ROOM_TYPES, OPENING_TYPES, MODELS };
})(typeof window !== 'undefined' ? window : globalThis);
