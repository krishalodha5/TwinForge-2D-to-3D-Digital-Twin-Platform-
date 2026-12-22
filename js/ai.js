/*
 * Optional on-device AI for photographs (runs in the browser, needs internet once to download the models):
 *   - monocular depth estimation   (Depth Anything, via transformers.js / ONNX)
 *   - zero-shot object detection   (OWL-ViT; the text prompts come from the project's own categories)
 * The pure geometry helpers below (depth -> metres -> 3D, detections -> objects) are separate from model loading
 * so they can be tested without the models.
 */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});
  const LIB = 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';
  const DEPTH_MODEL = 'Xenova/depth-anything-small-hf';
  const DETECT_MODEL = 'Xenova/owlvit-base-patch32';

  /* what to look for, per environment and category (anything missing falls back to the category's own name) */
  const PROMPTS = {
    warehouse: {
      container: ['shipping container', 'cargo container', 'storage crate'],
      finished: ['pallet of boxes', 'stack of cardboard boxes', 'boxes on a pallet'],
      raw: ['sacks', 'barrel', 'drum', 'pile of bags'],
      machinery: ['machine', 'forklift', 'conveyor belt', 'industrial equipment', 'pallet jack'],
      restricted: ['warning sign', 'safety barrier'],
    },
    factory: {
      machinery: ['machine', 'industrial machine', 'robot arm'], line: ['conveyor belt', 'production line'],
      raw: ['sacks', 'barrel', 'drum'], finished: ['pallet of boxes', 'cardboard boxes'], restricted: ['warning sign', 'safety barrier'],
    },
    house: {
      furniture: ['sofa', 'bed', 'table', 'chair', 'desk'], appliance: ['refrigerator', 'oven', 'washing machine', 'television'],
      cabinet: ['cabinet', 'wardrobe', 'bookshelf', 'shelf'], fixture: ['sink', 'toilet', 'bathtub'], decor: ['plant', 'lamp', 'painting'],
    },
    office: {
      desk: ['desk', 'office chair', 'computer monitor'], meeting: ['conference table'], equipment: ['printer', 'projector', 'whiteboard'],
      storage: ['filing cabinet', 'shelf', 'cupboard'], facility: ['sink', 'water dispenser'],
    },
  };

  /* ---------- pure geometry ---------- */
  const ZRANGE = { warehouse: [1, 24], factory: [1, 30], house: [0.8, 7], office: [0.8, 15], generic: [0.8, 10] };
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return g.btoa(s); };
  const unb64 = (s) => { const b = g.atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };

  /** relative inverse depth n in [0,1] (1 = nearest) -> metres. Linear in 1/z between the assumed near and far planes. */
  function zOf(ph, n) { const a = 1 / ph.range[1], c = 1 / ph.range[0]; return 1 / (a + n * (c - a)); }
  /** pixel (u,v in 0..1, v down) at depth z -> world coordinates (camera at x=0, z=0, looking along -z) */
  function toWorld(ph, u, v, z) {
    const tv = Math.tan((ph.fov * Math.PI) / 360), th = tv * ph.aspect;
    return { x: (u * 2 - 1) * th * z, y: ph.camY + (0.5 - v) * 2 * tv * z, z: -z };
  }
  function boxAvg(depth, w, h, nx, ny) { // area-average resample of a w*h Uint8 map to nx*ny
    const out = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x0 = Math.floor((i * w) / nx), x1 = Math.max(x0 + 1, Math.floor(((i + 1) * w) / nx)), y0 = Math.floor((j * h) / ny), y1 = Math.max(y0 + 1, Math.floor(((j + 1) * h) / ny));
      let s = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += depth[y * w + x]; n++; }
      out[j * nx + i] = Math.round(s / n);
    }
    return out;
  }
  function iou(a, b) {
    const ix = Math.max(0, Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin)), iy = Math.max(0, Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin)), I = ix * iy;
    return I / ((a.xmax - a.xmin) * (a.ymax - a.ymin) + (b.xmax - b.xmin) * (b.ymax - b.ymin) - I || 1);
  }
  function nms(dets, thr) {
    const keep = [];
    dets.slice().sort((a, b) => b.score - a.score).forEach((d) => { if (!keep.some((k) => iou(k.box, d.box) > thr)) keep.push(d); });
    return keep;
  }

  /**
   * Turn a photo project (from analysis.run) into a depth-based scene.
   * depth: {w,h,data:Uint8Array}  (bright = near)   dets: [{catId,label,score,box:{xmin,ymin,xmax,ymax} in 0..1}]
   */
  function buildPhoto(p, depth, dets, aspect) {
    const env = DT.ENVS[p.env] || DT.ENVS.generic;
    const nx = 96, ny = Math.max(24, Math.round(96 / aspect));
    const ph = p.photo;
    Object.assign(ph, { fov: 60, aspect, camY: 1.65, range: (ZRANGE[p.env] || ZRANGE.generic).slice() });
    const small = boxAvg(depth.data, depth.w, depth.h, nx, ny);
    ph.depth = { w: nx, h: ny, data: b64(small) };
    // world: 24 m x 24 m grid, floor covers the area in front of the camera
    p.grid = { gw: 240, gh: 240, cellM: 0.1 };
    const far = Math.min(ph.range[1], 20), half = Math.min(far * 0.6, 12);
    const toCell = (x, z) => [Math.round(x / 0.1 + 120), Math.round(z / 0.1 + 120)];
    const a = toCell(-half, -far), b = toCell(half, 1.5);
    p.floor = [[a[0], a[1], b[0] - 1, b[1] - 1]];
    p.objects = []; p._seq = 0; p.rooms = [{ id: 'r1', name: 'Visible area (estimated)', x0: -half, z0: -far, x1: half, z1: 1.5, area: Math.round(half * 2 * (far + 1.5)), cx: 0, cz: -far / 2 }];
    p.spawn = { x: 0, z: 0 };
    const counters = {};
    const sample = (u, v) => { const i = Math.min(nx - 1, Math.max(0, Math.round(u * (nx - 1)))), j = Math.min(ny - 1, Math.max(0, Math.round(v * (ny - 1)))); return small[j * nx + i] / 255; };
    nms(dets, 0.5).forEach((d) => {
      const bx = d.box, cat = p.cats.find((c) => c.id === d.catId) || p.cats.find((c) => c.id === 'unclassified');
      const us = [0.3, 0.5, 0.7].map((t) => bx.xmin + (bx.xmax - bx.xmin) * t), vs = [0.3, 0.5, 0.7].map((t) => bx.ymin + (bx.ymax - bx.ymin) * t);
      const ns = []; us.forEach((u) => vs.forEach((v) => ns.push(sample(u, v)))); ns.sort((x, y) => x - y);
      const z = zOf(ph, ns[4]), tv = Math.tan((ph.fov * Math.PI) / 360), th = tv * aspect;
      const w = Math.max(0.15, Math.min(14, (bx.xmax - bx.xmin) * 2 * th * z)), hgt = Math.max(0.1, Math.min(6, (bx.ymax - bx.ymin) * 2 * tv * z));
      const dd = Math.max(0.15, Math.min(w, 2.2) * 0.8);
      const c = toWorld(ph, (bx.xmin + bx.xmax) / 2, bx.ymax, z), id = p._seq++;
      counters[cat.id] = (counters[cat.id] || 0) + 1;
      p.objects.push({
        id, uid: env.code + '-' + cat.id.slice(0, 3).toUpperCase() + '-' + DT.pad(id + 1), name: cat.single + ' ' + DT.pad(counters[cat.id], 2), catId: cat.id,
        type: cat.zone ? 'zone' : 'box', x: c.x, z: c.z - dd / 2, y0: Math.max(0, c.y), w, d: dd, h: hgt,
        prov: { fp: 'estimated', h: 'estimated' }, basis: 'ai-detect', label: d.label, conf: Math.round(d.score * 100) / 100, verified: false, section: p.rooms[0].name,
      });
    });
    p.report = { walls: 0, openings: 0, rooms: 1, objects: p.objects.length, ai: true, detected: p.report && p.report.detected };
    p.assumptions = [
      'Depth is predicted by a single-image depth model (' + DEPTH_MODEL + '). It is relative, so distances are mapped onto an assumed ' + ph.range[0] + '–' + ph.range[1] + ' m range and every dimension is an estimate.',
      'Objects were found by a zero-shot detector (' + DETECT_MODEL + ') using text prompts from this project\'s categories. Detections can be wrong or missed; delete, recategorise or add objects as needed.',
      'Only surfaces visible in the photo exist. Anything hidden behind objects or outside the frame is empty, and the view is only convincing close to the original camera position.',
      'Object sizes come from their pixel extent and predicted depth; heights are not measured.',
    ];
    return p;
  }

  /* ---------- model loading and inference ---------- */
  let libP = null;
  const pipes = {};
  function lib() {
    if (!libP) libP = import(LIB).then((m) => { m.env.allowLocalModels = false; m.env.useBrowserCache = true; return m; });
    return libP;
  }
  async function pipe(task, id, onStatus) {
    const k = task + id;
    if (!pipes[k]) {
      const m = await lib();
      pipes[k] = m.pipeline(task, id, {
        progress_callback: (e) => { if (onStatus && e && e.status === 'progress') onStatus('Downloading ' + (e.file || 'model') + ' · ' + Math.round(e.progress || 0) + '%'); },
      });
    }
    return pipes[k];
  }
  function labelsFor(p) {
    const table = PROMPTS[p.env] || {}, map = {}, labels = [];
    p.cats.forEach((c) => {
      if (c.fixed || c.zone) return;
      (table[c.id] || [c.single.toLowerCase()]).forEach((l) => { if (!map[l]) { map[l] = c.id; labels.push(l); } });
    });
    return { labels, map };
  }

  async function run(p, canvas, onStatus) {
    const say = onStatus || (() => {});
    const url = canvas.toDataURL('image/jpeg', 0.9), aspect = canvas.width / canvas.height;
    say('Loading depth model (first run downloads about 30 MB)…');
    const dp = await pipe('depth-estimation', DEPTH_MODEL, say);
    say('Estimating depth…');
    const out = await dp(url);
    const di = out.depth, ch = di.channels || 1, n = di.width * di.height, data = new Uint8Array(n);
    for (let i = 0; i < n; i++) data[i] = di.data[i * ch];
    say('Loading object detector (first run downloads about 150 MB)…');
    const { labels, map } = labelsFor(p);
    const dets = [];
    try {
      const dt = await pipe('zero-shot-object-detection', DETECT_MODEL, say);
      say('Detecting objects…');
      const res = await dt(url, labels, { threshold: 0.12, percentage: true, topk: 60 });
      res.forEach((r) => dets.push({ catId: map[r.label] || 'unclassified', label: r.label, score: r.score, box: r.box }));
    } catch (e) {
      console.warn('Object detector unavailable', e);
      p.assumptions = (p.assumptions || []).concat(['The object detector could not be loaded, so only depth was reconstructed.']);
    }
    const keepAssump = p.assumptions;
    buildPhoto(p, { w: di.width, h: di.height, data }, dets, aspect);
    if (!dets.length) p.assumptions.push(keepAssump.slice(-1)[0] && /detector could not/.test(keepAssump.slice(-1)[0]) ? keepAssump.slice(-1)[0] : 'No objects were detected above the confidence threshold. Use the draw tool to add them.');
    return p;
  }

  DT.ai = { run, buildPhoto, zOf, toWorld, unb64, nms, labelsFor, PROMPTS };
})(typeof window !== 'undefined' ? window : globalThis);
