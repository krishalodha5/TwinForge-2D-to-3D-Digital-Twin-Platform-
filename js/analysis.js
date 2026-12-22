/*
 * Image -> 3D scene model. Pure functions on {data,width,height} RGBA pixel buffers.
 *
 * This is a client-side, classical computer-vision pipeline (colour/ink segmentation, run-length wall
 * extraction, gap analysis for openings, flood-fill room detection). It is deliberately written as one
 * replaceable step: DT.analysis.run() can be swapped for a call to a server-side model stack
 * (depth estimation, SAM-style segmentation, image-to-3D) that returns the same project JSON.
 */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});
  const HUES = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'grey'];

  function hueName(d) {
    if (d < 15 || d >= 345) return 'red';
    if (d < 42) return 'orange';
    if (d < 70) return 'yellow';
    if (d < 170) return 'green';
    if (d < 262) return 'blue';
    return 'purple';
  }

  /* ---------- small grid helpers ---------- */
  function components(mask, w, h, c8) {
    const seen = new Uint8Array(w * h), out = [], stack = [];
    for (let s = 0; s < w * h; s++) {
      if (!mask[s] || seen[s]) continue;
      const cells = [];
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      stack.push(s); seen[s] = 1;
      while (stack.length) {
        const c = stack.pop(); cells.push(c);
        const x = c % w, y = (c - x) / w;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if (!c8 && dx && dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n = ny * w + nx;
          if (mask[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
        }
      }
      out.push({ cells, x0, y0, x1, y1, area: cells.length });
    }
    return out;
  }

  /** Greedy rectangle extraction: horizontal runs >= minRun merged across rows with matching extents. */
  function rectsFromMask(mask, w, h, minRun, tol) {
    const out = [];
    let active = [];
    for (let y = 0; y < h; y++) {
      const runs = [];
      let x = 0;
      while (x < w) {
        if (mask[y * w + x]) {
          const s = x;
          while (x < w && mask[y * w + x]) x++;
          if (x - s >= minRun) runs.push([s, x - 1]);
        } else x++;
      }
      const next = [], used = new Set();
      for (const r of runs) {
        let m = null;
        for (const a of active) {
          if (!used.has(a) && Math.abs(a.x0 - r[0]) <= tol && Math.abs(a.x1 - r[1]) <= tol) { m = a; break; }
        }
        if (m) { m.y1 = y; m.x0 = Math.min(m.x0, r[0]); m.x1 = Math.max(m.x1, r[1]); used.add(m); next.push(m); }
        else { const n = { x0: r[0], x1: r[1], y0: y, y1: y }; used.add(n); next.push(n); }
      }
      for (const a of active) if (!used.has(a)) out.push(a);
      active = next;
    }
    for (const a of active) out.push(a);
    return out;
  }

  function otsu(hist, total) {
    let sum = 0;
    for (let i = 0; i < hist.length; i++) sum += i * hist[i];
    let wB = 0, sumB = 0, best = -1, thr = 0;
    for (let t = 0; t < hist.length; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    return thr;
  }

  /* ---------- drawing clean-up: any background colour, photographed paper, uneven light, slight rotation ---------- */
  function normalize(img, rendered) {
    const W0 = img.width, H0 = img.height, d0 = img.data, notes = [];
    let W = W0, H = H0, d = new Uint8ClampedArray(d0);
    if (rendered) {
      // rendered / marketing plans: lawns, trees and shrubs around the building are outside; paint them as background
      let n = 0;
      const isVeg = (i) => { const r = d[i], g2 = d[i + 1], b = d[i + 2], mx = Math.max(r, g2, b), mn = Math.min(r, g2, b); return mx > 30 && (mx - mn) / mx > 0.18 && g2 >= r && g2 >= b * 0.95 && g2 - Math.min(r, b) > 18; };
      const veg = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (isVeg(i)) veg[y * W + x] = 1; }
      // keep flat green fills (colour-coded drawings); only textured greenery is removed
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const c = y * W + x; if (!veg[c]) continue; const i = c * 4;
        d[i] = d[i + 1] = d[i + 2] = 255; n++;
      }
      if (n > 0.01 * W * H) notes.push('Lawn, trees and plants around the building were treated as outside.');
      return { img: { data: d, width: W, height: H }, notes, blueprint: false };
    }
    const L = (r, g2, b) => (0.299 * r + 0.587 * g2 + 0.114 * b) / 255;
    // dominant colour
    const bins = new Map(); let cnt = 0;
    const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 60000)));
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) { const i = (y * W + x) * 4; const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4); bins.set(k, (bins.get(k) || 0) + 1); cnt++; }
    let bk = 0, bv = 0; bins.forEach((v, k) => { if (v > bv) { bv = v; bk = k; } });
    const br = ((bk >> 8) & 15) * 16 + 8, bgc = ((bk >> 4) & 15) * 16 + 8, bb = (bk & 15) * 16 + 8, bgLum = L(br, bgc, bb);
    const bgSat = Math.max(br, bgc, bb) ? (Math.max(br, bgc, bb) - Math.min(br, bgc, bb)) / Math.max(br, bgc, bb) : 0;
    if (bv / cnt > 0.3 && (bgLum < 0.45 || bgSat > 0.3)) {
      // blueprint or coloured paper: ink = distance from the background colour, drawn dark on white
      let mx = 1;
      for (let i = 0; i < W * H * 4; i += 4) { const dd = Math.abs(d[i] - br) + Math.abs(d[i + 1] - bgc) + Math.abs(d[i + 2] - bb); if (dd > mx) mx = dd; }
      for (let i = 0; i < W * H * 4; i += 4) { const dd = Math.abs(d[i] - br) + Math.abs(d[i + 1] - bgc) + Math.abs(d[i + 2] - bb); const v = 255 - Math.min(255, Math.round(255 * Math.min(1, dd / (mx * 0.6)))); d[i] = d[i + 1] = d[i + 2] = v; }
      notes.push('Light lines on a coloured or dark background were converted to dark lines on white.');
      return { img: { data: d, width: W, height: H }, notes, blueprint: true };
    }
    // photographed paper: crop away the darker surroundings
    {
      const s2 = Math.max(1, Math.ceil(Math.max(W, H) / 160)), gw = Math.ceil(W / s2), gh = Math.ceil(H / s2), br2 = new Float32Array(gw * gh);
      for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) { let m = 0; for (let y = gy * s2; y < Math.min(H, gy * s2 + s2); y++) for (let x = gx * s2; x < Math.min(W, gx * s2 + s2); x++) { const i = (y * W + x) * 4; const l = L(d[i], d[i + 1], d[i + 2]); if (l > m) m = l; } br2[gy * gw + gx] = m; }
      const sorted = Array.from(br2).sort((a, b) => a - b), paper = sorted[Math.floor(sorted.length * 0.8)];
      const mask = new Uint8Array(gw * gh); for (let i = 0; i < gw * gh; i++) mask[i] = br2[i] > paper * 0.78 ? 1 : 0;
      // the largest bright component is the sheet
      const lab = new Int32Array(gw * gh); let best = null, nl = 0;
      for (let i0 = 0; i0 < gw * gh; i0++) {
        if (!mask[i0] || lab[i0]) continue;
        nl++; const st = [i0]; lab[i0] = nl; const c = { n: 0, x0: gw, y0: gh, x1: 0, y1: 0, id: nl };
        while (st.length) { const i = st.pop(), x = i % gw, y = (i - x) / gw; c.n++; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
          for (const j of [x > 0 ? i - 1 : -1, x < gw - 1 ? i + 1 : -1, y > 0 ? i - gw : -1, y < gh - 1 ? i + gw : -1]) if (j >= 0 && mask[j] && !lab[j]) { lab[j] = nl; st.push(j); } }
        if (!best || c.n > best.n) best = c;
      }
      let outside = 0; for (let i = 0; i < gw * gh; i++) if (!mask[i]) outside++;
      const edgeDark = (() => { let n = 0, t = 0; for (let x = 0; x < gw; x++) { t += 2; n += !mask[x] + !mask[(gh - 1) * gw + x]; } for (let y = 0; y < gh; y++) { t += 2; n += !mask[y * gw] + !mask[y * gw + gw - 1]; } return n / t; })();
      // only for a sheet lying on a plain, unsaturated surface (desk, table) - not lawns or coloured site plans around a building
      let osat = 0, on = 0;
      for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) { if (mask[gy * gw + gx]) continue; const i = (Math.min(H - 1, gy * s2 + (s2 >> 1)) * W + Math.min(W - 1, gx * s2 + (s2 >> 1))) * 4; const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]); osat += mx ? (mx - mn) / mx : 0; on++; }
      osat /= Math.max(1, on);
      if (best && edgeDark > 0.5 && outside > 0.03 * gw * gh && osat < 0.25) {
        // paint the surroundings white so they are not read as walls
        const inPaper = new Uint8Array(gw * gh);
        // fill holes of the sheet component (drawing ink inside the sheet)
        const ext = new Uint8Array(gw * gh), st = [];
        for (let x = 0; x < gw; x++) for (const y of [0, gh - 1]) { const i = y * gw + x; if (lab[i] !== best.id && !ext[i]) { ext[i] = 1; st.push(i); } }
        for (let y = 0; y < gh; y++) for (const x of [0, gw - 1]) { const i = y * gw + x; if (lab[i] !== best.id && !ext[i]) { ext[i] = 1; st.push(i); } }
        while (st.length) { const i = st.pop(), x = i % gw, y = (i - x) / gw; for (const j of [x > 0 ? i - 1 : -1, x < gw - 1 ? i + 1 : -1, y > 0 ? i - gw : -1, y < gh - 1 ? i + gw : -1]) if (j >= 0 && !ext[j] && lab[j] !== best.id) { ext[j] = 1; st.push(j); } }
        for (let i = 0; i < gw * gh; i++) inPaper[i] = ext[i] ? 0 : 1;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!inPaper[Math.floor(y / s2) * gw + Math.floor(x / s2)]) { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = 255; }
        notes.push('The area around the sheet of paper was ignored.');
      }
    }
    // uneven lighting: divide by a smooth estimate of the paper brightness
    {
      const s2 = Math.max(8, Math.ceil(Math.max(W, H) / 40)), gw = Math.ceil(W / s2), gh = Math.ceil(H / s2), bgm = new Float32Array(gw * gh);
      for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
        const v = []; for (let y = gy * s2; y < Math.min(H, gy * s2 + s2); y += 2) for (let x = gx * s2; x < Math.min(W, gx * s2 + s2); x += 2) { const i = (y * W + x) * 4; v.push(L(d[i], d[i + 1], d[i + 2])); }
        v.sort((a, b) => a - b); bgm[gy * gw + gx] = v[Math.floor(v.length * 0.9)] || 1;
      }
      let lo = 1, hi = 0; for (const v of bgm) { if (v < 0.97 && v > 0.3) { if (v < lo) lo = v; if (v > hi) hi = v; } }
      if (hi - lo > 0.08) {
        const at = (x, y) => { const fx = Math.min(gw - 1.001, Math.max(0, x / s2 - 0.5)), fy = Math.min(gh - 1.001, Math.max(0, y / s2 - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0, g2 = (xx, yy) => bgm[Math.min(gh - 1, yy) * gw + Math.min(gw - 1, xx)]; return (g2(x0, y0) * (1 - ax) + g2(x0 + 1, y0) * ax) * (1 - ay) + (g2(x0, y0 + 1) * (1 - ax) + g2(x0 + 1, y0 + 1) * ax) * ay; };
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, b2 = Math.max(0.25, at(x, y)); for (let c = 0; c < 3; c++) d[i + c] = Math.min(255, d[i + c] / b2); }
        notes.push('Uneven lighting was evened out.');
      }
    }
    // slight rotation (photographed or scanned at an angle)
    {
      const pts = []; const st2 = Math.max(1, Math.floor(Math.sqrt((W * H) / 250000)));
      for (let y = 0; y < H; y += st2) for (let x = 0; x < W; x += st2) { const i = (y * W + x) * 4; if (L(d[i], d[i + 1], d[i + 2]) < 0.45) pts.push(x, y); }
      if (pts.length > 400) {
        let sub = pts; if (pts.length > 60000) { sub = []; const r = Math.ceil(pts.length / 60000); for (let i = 0; i < pts.length; i += 2 * r) sub.push(pts[i], pts[i + 1]); }
        const score = (deg) => { const a = deg * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a), hy = new Map(), hx = new Map(); for (let i = 0; i < sub.length; i += 2) { const x = sub[i], y = sub[i + 1], ky = Math.round(-x * sn + y * c), kx = Math.round(x * c + y * sn); hy.set(ky, (hy.get(ky) || 0) + 1); hx.set(kx, (hx.get(kx) || 0) + 1); } let t = 0; hy.forEach((v) => { t += v * v; }); hx.forEach((v) => { t += v * v; }); return t; };
        let bestA = 0, bestS = score(0);
        for (let a = -8; a <= 8; a += 0.5) { if (!a) continue; const sc = score(a); if (sc > bestS) { bestS = sc; bestA = a; } }
        for (let a = bestA - 0.4; a <= bestA + 0.41; a += 0.1) { const sc = score(a); if (sc > bestS) { bestS = sc; bestA = a; } }
        if (Math.abs(bestA) >= 0.3) {
          const a = bestA * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a), cx = W / 2, cy = H / 2, o2 = new Uint8ClampedArray(W * H * 4).fill(255);
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            // output (x,y) samples input rotated by -a
            const sx = c * (x - cx) - sn * (y - cy) + cx, sy = sn * (x - cx) + c * (y - cy) + cy, x0 = Math.floor(sx), y0 = Math.floor(sy);
            if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) continue;
            const ax = sx - x0, ay = sy - y0, j = (y * W + x) * 4;
            for (let ch = 0; ch < 3; ch++) { const q = (yy, xx) => d[((y0 + yy) * W + x0 + xx) * 4 + ch]; o2[j + ch] = (q(0, 0) * (1 - ax) + q(0, 1) * ax) * (1 - ay) + (q(1, 0) * (1 - ax) + q(1, 1) * ax) * ay; }
          }
          d = o2; notes.push('The drawing was straightened by ' + Math.abs(bestA).toFixed(1) + '°.');
        }
      }
    }
    return { img: { data: d, width: W, height: H }, notes, blueprint: false };
  }

  /* ---------- input classification: floor plan vs photograph ---------- */
  function stats(img) {
    const { data, width: W, height: H } = img;
    const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 40000)));
    let bg = 0, cnt = 0, satSum = 0, lumSum = 0;
    const bins = new Map();
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 4, r = data[i], gg = data[i + 1], b = data[i + 2];
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), l = (0.299 * r + 0.587 * gg + 0.114 * b) / 255, s = mx ? (mx - mn) / mx : 0;
      cnt++; satSum += s; lumSum += l;
      if (l > 0.85 && s < 0.12) bg++;
      const key = ((r >> 4) << 8) | ((gg >> 4) << 4) | (b >> 4);
      bins.set(key, (bins.get(key) || 0) + 1);
    }
    let big = 0, dom = 0;
    bins.forEach((v) => { if (v / cnt > 0.004) big++; if (v > dom) dom = v; });
    return { bgFrac: bg / cnt, sat: satSum / cnt, bins: big, lum: lumSum / cnt, dom: dom / cnt };
  }

  function classify(img) {
    const s = stats(img);
    let plan = 0;
    if (s.bgFrac > 0.45) plan += 0.5; else if (s.bgFrac > 0.3) plan += 0.25;
    if (s.bins < 45) plan += 0.35; else if (s.bins < 90) plan += 0.15;
    if (s.sat < 0.2) plan += 0.15;
    if (s.dom > 0.4 && s.bins < 60) plan += 0.3; // flat single-colour sheet (blueprints, coloured paper)
    // drawings are mostly perfectly flat areas; photographs and textures have grain everywhere
    let flat = 0, nf = 0;
    { const d = img.data, W = img.width, H = img.height, st = Math.max(1, Math.floor(Math.sqrt(W * H / 40000)));
      for (let y = 0; y < H - 1; y += st) for (let x = 0; x < W - 1; x += st) { const i = (y * W + x) * 4, j = i + 4, k2 = i + W * 4; const a = d[i] + d[i + 1] + d[i + 2]; if (Math.abs(a - d[j] - d[j + 1] - d[j + 2]) <= 9 && Math.abs(a - d[k2] - d[k2 + 1] - d[k2 + 2]) <= 9) flat++; nf++; } }
    s.flat = flat / Math.max(1, nf);
    if (s.flat < 0.35) plan -= 0.6; else if (s.flat < 0.55) plan -= 0.25; else if (s.flat > 0.8) plan += 0.1;
    if (s.bgFrac < 0.15 && s.dom < 0.3) plan -= 0.3; // no paper colour at all
    if (s.bgFrac < 0.3) {
      // coloured / dark sheet: real drawings have ink that contrasts strongly with the sheet; textures only vary a little
      const d = img.data, W = img.width, H = img.height, st = Math.max(1, Math.floor(Math.sqrt(W * H / 40000))), hist = new Float64Array(32);
      for (let y = 0; y < H; y += st) for (let x = 0; x < W; x += st) { const i = (y * W + x) * 4; hist[Math.min(31, ((d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 8) | 0)]++; }
      let mb = 0; for (let b = 1; b < 32; b++) if (hist[b] > hist[mb]) mb = b;
      let tot = 0, far = 0, near = 0; for (let b = 0; b < 32; b++) { tot += hist[b]; if (Math.abs(b - mb) > 9) far += hist[b]; else if (Math.abs(b - mb) > 1) near += hist[b]; }
      s.far = far / tot; s.near = near / tot;
      if (s.far < 0.03 || s.near > s.far * 3) plan -= 0.5;
    }
    // long, straight, dark, axis-aligned strokes in both directions = walls of a plan, even in colourful rendered plans
    { const d = img.data, W = img.width, H = img.height, st = Math.max(1, Math.round(Math.max(W, H) / 400)), w2 = Math.ceil(W / st), h2 = Math.ceil(H / st), dk = new Uint8Array(w2 * h2);
      for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) { const i = (Math.min(H - 1, y * st) * W + Math.min(W - 1, x * st)) * 4, mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]); dk[y * w2 + x] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) < 80 && (!mx || (mx - mn) / mx < 0.3) ? 1 : 0; }
      const LH = Math.max(12, Math.round(w2 * 0.06)), LV = Math.max(12, Math.round(h2 * 0.06)); let nh = 0, nv = 0;
      const hr2 = new Uint16Array(w2 * h2), vr2 = new Uint16Array(w2 * h2);
      for (let y = 0; y < h2; y++) { let x = 0; while (x < w2) { if (dk[y * w2 + x]) { const a = x; while (x < w2 && dk[y * w2 + x]) x++; for (let q = a; q < x; q++) hr2[y * w2 + q] = x - a; } else x++; } }
      for (let x = 0; x < w2; x++) { let y = 0; while (y < h2) { if (dk[y * w2 + x]) { const a = y; while (y < h2 && dk[y * w2 + x]) y++; for (let q = a; q < y; q++) vr2[q * w2 + x] = y - a; } else y++; } }
      const TH = Math.max(3, Math.round(Math.max(w2, h2) * 0.03)); // strokes, not solid dark areas
      for (let i = 0; i < w2 * h2; i++) { if (hr2[i] >= LH && vr2[i] <= TH) nh++; if (vr2[i] >= LV && hr2[i] <= TH) nv++; }
      s.lineH = nh / (w2 * h2); s.lineV = nv / (w2 * h2);
      if (Math.min(s.lineH, s.lineV) > 0.011) plan = Math.max(plan + 0.65, 0.62); }
    const kind = plan >= 0.5 ? 'floorplan' : 'photo';
    const conf = kind === 'floorplan' ? Math.min(0.98, 0.5 + plan / 2) : Math.min(0.95, 0.5 + (1 - plan) / 2);
    return { kind, conf, metrics: s };
  }

  /* ---------- floor plan -> model ---------- */
  const p0dbg = {};
  function planToModel(img, o) {
    const env = DT.ENVS[o.env] || DT.ENVS.generic;
    const W = img.width, H = img.height, d = img.data;
    const lum = new Float32Array(W * H), sat = new Float32Array(W * H), hue = new Float32Array(W * H);
    const hist = new Uint32Array(64), hist2 = new Uint32Array(64);
    let lowSat = 0;
    for (let i = 0, p = 0; i < W * H; i++, p += 4) {
      const r = d[p], gg = d[p + 1], b = d[p + 2];
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), df = mx - mn;
      const l = (0.299 * r + 0.587 * gg + 0.114 * b) / 255, s = !mx ? 0 : mx < 70 ? (df / mx) * (mx / 70) * (mx / 70) : df / mx; // near-black has no meaningful colour
      let hh = 0;
      if (df) {
        if (mx === r) hh = ((gg - b) / df + 6) % 6; else if (mx === gg) hh = (b - r) / df + 2; else hh = (r - gg) / df + 4;
        hh *= Math.PI / 3;
      }
      lum[i] = l; sat[i] = s; hue[i] = hh;
      hist[Math.min(63, (l * 64) | 0)]++;
    }
    let bi = 0;
    for (let k = 1; k < 64; k++) if (hist[k] > hist[bi]) bi = k;
    const inverted = (bi + 0.5) / 64 < 0.4; // blueprint-style: light lines on dark ground
    if (inverted) for (let i = 0; i < W * H; i++) { lum[i] = 1 - lum[i]; sat[i] = 0; }
    for (let i = 0; i < W * H; i++) if (sat[i] < 0.25) { hist2[Math.min(63, (lum[i] * 64) | 0)]++; lowSat++; }
    const darkThr = o._rendered ? 0.3 : Math.max(0.3, Math.min(0.65, (otsu(hist2, lowSat) + 1) / 64)); // rendered plans: only near-black counts as wall ink
    const bgL = inverted ? 1 - (bi + 0.5) / 64 : (bi + 0.5) / 64;

    /* Real drawings mix heavy wall strokes with thin dimension lines, text, furniture and hatching.
       If the stroke-thickness histogram has a clear thin population, only long, thick strokes count as walls. */
    const darkPx = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) darkPx[i] = lum[i] < darkThr && sat[i] < 0.25 ? 1 : 0;
    const hr = new Uint16Array(W * H), vr = new Uint16Array(W * H);
    for (let y = 0; y < H; y++) { let x = 0; while (x < W) { if (darkPx[y * W + x]) { const s0 = x; while (x < W && darkPx[y * W + x]) x++; for (let q = s0; q < x; q++) hr[y * W + q] = x - s0; } else x++; } }
    for (let x = 0; x < W; x++) { let y = 0; while (y < H) { if (darkPx[y * W + x]) { const s0 = y; while (y < H && darkPx[y * W + x]) y++; for (let q = s0; q < y; q++) vr[q * W + x] = y - s0; } else y++; } }
    let nThin = 0, nThick = 0;
    for (let i = 0; i < W * H; i++) if (darkPx[i]) { if (Math.min(hr[i], vr[i]) <= 2) nThin++; else nThick++; }
    let useCore = nThin / (nThin + nThick + 1) >= 0.12 && nThick >= 300;
    const maxD = Math.max(W, H), Lmin = Math.max(12, Math.round(0.04 * maxD)), Tmax = Math.max(8, Math.round((o._rendered ? 0.03 : 0.06) * maxD));
    let wallPx = new Uint8Array(W * H), wallStyle = 'solid', isSketch = false;
    const runsOf = (m) => {
      const a = new Uint16Array(W * H), b = new Uint16Array(W * H);
      for (let y = 0; y < H; y++) { let x = 0; while (x < W) { if (m[y * W + x]) { const s0 = x; while (x < W && m[y * W + x]) x++; for (let q = s0; q < x; q++) a[y * W + q] = x - s0; } else x++; } }
      for (let x = 0; x < W; x++) { let y = 0; while (y < H) { if (m[y * W + x]) { const s0 = y; while (y < H && m[y * W + x]) y++; for (let q = s0; q < y; q++) b[q * W + x] = y - s0; } else y++; } }
      return [a, b];
    };
    const Tmax0 = Tmax;
    let Tmin = o._rendered ? Math.max(3, Math.round(0.007 * maxD)) : 3, wallT = 0;
    const longThick = (m, a, b) => { const Tmax = m === darkPx ? Tmax0 : Math.max(8, Math.round(0.03 * maxD)); const out = new Uint8Array(W * H); let n = 0; for (let i = 0; i < W * H; i++) if (m[i] && ((a[i] >= Lmin && b[i] >= Tmin && b[i] <= Tmax) || (b[i] >= Lmin && a[i] >= Tmin && a[i] <= Tmax))) { out[i] = 1; n++; }
      // crossings of thin lines pass the test at single spots; real walls form long pieces
      if (!o._rendered) for (const c of components(out, W, H, true)) if (Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1 < 0.8 * Lmin) for (const i of c.cells) { out[i] = 0; n--; }
      return [out, n]; };
    const dilPx = (m, r) => {
      const a = new Uint8Array(W * H), b = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) { let last = -1e9; for (let x = 0; x < W; x++) { if (m[y * W + x]) last = x; if (x - last <= r) a[y * W + x] = 1; } last = 1e9; for (let x = W - 1; x >= 0; x--) { if (m[y * W + x]) last = x; if (last - x <= r) a[y * W + x] = 1; } }
      for (let x = 0; x < W; x++) { let last = -1e9; for (let y = 0; y < H; y++) { if (a[y * W + x]) last = y; if (y - last <= r) b[y * W + x] = 1; } last = 1e9; for (let y = H - 1; y >= 0; y--) { if (a[y * W + x]) last = y; if (last - y <= r) b[y * W + x] = 1; } }
      return b;
    };
    {
      // A: solid strokes; B: double-line or hatched walls (close the gap between the two lines); C: single thin lines
      let [wA, nA] = longThick(darkPx, hr, vr), lenA = 0;
      {
        // typical wall thickness, weighted by length (a wall of length L and thickness t covers L*t pixels)
        const byT = new Float64Array(Tmax + 2); for (let i = 0; i < W * H; i++) if (wA[i]) { const t = Math.min(hr[i], vr[i], Tmax + 1); byT[t] += 1 / t; lenA += 1 / t; }
        let ac = 0; for (let t = 1; t <= Tmax + 1; t++) { ac += byT[t]; if (ac >= 0.6 * lenA) { wallT = t; break; } }
      }
      if (!o._rendered && nA) {
        const tm = Math.max(3, Math.round(0.36 * wallT)); if (tm > Tmin) { Tmin = tm; [wA, nA] = longThick(darkPx, hr, vr); }
        // short solid pieces (piers between windows, corners, stubs, columns): whatever survives an opening with a square a bit thinner than the walls
        const q = Math.max(3, Math.round(0.6 * wallT)), ii = new Int32Array((W + 1) * (H + 1)), S1 = W + 1;
        for (let y = 0; y < H; y++) { let rs = 0; for (let x = 0; x < W; x++) { rs += darkPx[y * W + x]; ii[(y + 1) * S1 + x + 1] = ii[y * S1 + x + 1] + rs; } }
        const op = new Uint8Array(W * H), hit = new Int32Array((W + 2) * (H + 2)), S2 = W + 2;
        for (let y = 0; y + q <= H; y++) for (let x = 0; x + q <= W; x++) if (ii[(y + q) * S1 + x + q] - ii[y * S1 + x + q] - ii[(y + q) * S1 + x] + ii[y * S1 + x] === q * q) { hit[y * S2 + x]++; hit[y * S2 + x + q]--; hit[(y + q) * S2 + x]--; hit[(y + q) * S2 + x + q]++; }
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { hit[y * S2 + x] += (x ? hit[y * S2 + x - 1] : 0) + (y ? hit[(y - 1) * S2 + x] : 0) - (x && y ? hit[(y - 1) * S2 + x - 1] : 0); if (hit[y * S2 + x] > 0) op[y * W + x] = 1; }
        const lab = new Uint8Array(W * H), st = [], pts = [];
        for (let i0 = 0; i0 < W * H; i0++) {
          if (!op[i0] || lab[i0]) continue;
          lab[i0] = 1; st.push(i0); pts.length = 0; let x0 = W, x1 = 0, y0 = H, y1 = 0, touch = false;
          while (st.length) { const i = st.pop(), x = i % W, y = (i - x) / W; pts.push(i); if (wA[i]) touch = true; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
            for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) if (j >= 0 && op[j] && !lab[j]) { lab[j] = 1; st.push(j); } }
          const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
          let slim = 0; for (const i of pts) if (Math.min(hr[i], vr[i]) <= 2.6 * wallT) slim++;
          if (touch || (Math.max(bw, bh) >= 1.6 * wallT && slim >= 0.75 * pts.length && pts.length < 0.75 * bw * bh + 3 * q) || (pts.length >= 0.92 * bw * bh && Math.min(bw, bh) >= 0.75 * wallT)) for (const i of pts) if (!wA[i]) { wA[i] = 1; nA++; }
        }
      }
      const r = Math.max(2, Math.round(0.006 * maxD));
      // drop small separate marks (text, symbols) before bridging double lines, so labels do not become walls
      const ink = darkPx.slice();
      {
        const seen = new Uint8Array(W * H), st = [], pts = [], gmax = Math.max(8, Math.round(0.03 * maxD));
        for (let i0 = 0; i0 < W * H; i0++) {
          if (!ink[i0] || seen[i0]) continue;
          seen[i0] = 1; st.push(i0); pts.length = 0; let x0 = W, x1 = 0, y0 = H, y1 = 0;
          while (st.length) { const i = st.pop(), x = i % W, y = (i - x) / W; pts.push(i); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (ink[j] && !seen[j]) { seen[j] = 1; st.push(j); } } }
          if (Math.max(x1 - x0, y1 - y0) < gmax) for (const i of pts) ink[i] = 0;
        }
      }
      const dl = dilPx(ink, r), inv = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) inv[i] = dl[i] ? 0 : 1;
      const closed = dilPx(inv, r); for (let i = 0; i < W * H; i++) closed[i] = closed[i] ? 0 : 1;
      const [cA, cB] = runsOf(closed), [wB, nB] = longThick(closed, cA, cB);
      // slim partition walls: strokes too thin for the wall test, but as dark as the walls and running from wall to wall
      const partitions = () => {
        const hl = new Uint32Array(64); let nw = 0; for (let i = 0; i < W * H; i++) if (wA[i]) { hl[Math.min(63, (lum[i] * 64) | 0)]++; nw++; }
        let ac = 0, wl = 0; for (let t = 0; t < 64; t++) { ac += hl[t]; if (ac > nw / 2) { wl = (t + 1) / 64; break; } }
        const m = new Uint8Array(W * H), lim = Math.min(darkThr, wl + 0.2); for (let i = 0; i < W * H; i++) m[i] = darkPx[i] && lum[i] < lim ? 1 : 0;
        const [a, b] = runsOf(m), Lp = Math.max(Lmin, Math.round(0.05 * maxD)), segs = [];
        for (const hz of [true, false]) {
          const mk2 = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) if (m[i] && !wA[i] && (hz ? a[i] >= Lp && b[i] >= 2 && b[i] < Math.max(Tmin, 3) : b[i] >= Lp && a[i] >= 2 && a[i] < Math.max(Tmin, 3))) mk2[i] = 1;
          for (const c of components(mk2, W, H, true)) if ((hz ? c.x1 - c.x0 : c.y1 - c.y0) + 1 >= Lp && (hz ? c.y1 - c.y0 : c.x1 - c.x0) + 1 <= 6) segs.push(Object.assign(c, { hz }));
        }
        const touches = (sg, e) => { const R = 4; const x = sg.hz ? (e ? sg.x1 : sg.x0) : Math.round((sg.x0 + sg.x1) / 2), y = sg.hz ? Math.round((sg.y0 + sg.y1) / 2) : (e ? sg.y1 : sg.y0); for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && wA[yy * W + xx]) return true; } return false; };
        let n = 0;
        for (let pass = 0; pass < 4; pass++) for (const sg of segs) {
          if (sg.used) continue; const t = (touches(sg, 0) ? 1 : 0) + (touches(sg, 1) ? 1 : 0);
          if (t === 2 || (t === 1 && pass > 0 && segs.some((q) => q.used && q !== sg && q.hz !== sg.hz && Math.max(0, Math.max(q.x0, sg.x0) - Math.min(q.x1, sg.x1)) + Math.max(0, Math.max(q.y0, sg.y0) - Math.min(q.y1, sg.y1)) <= 4))) { sg.used = true; n++; for (const i of sg.cells) wA[i] = 1; }
        }
        if (typeof DT_DEBUG !== 'undefined') console.log('partitions', n, 'of', segs.length);
      };
      const scale = W + H, LC = Math.round(0.07 * maxD), line = new Uint8Array(W * H);
      let nC = 0, nCinB = 0;
      for (let i = 0; i < W * H; i++) if (darkPx[i] && (hr[i] >= LC || vr[i] >= LC) && Math.min(hr[i], vr[i]) <= Tmax) { line[i] = 1; nC++; if (wB[i]) nCinB++; }
      let sketch = null;
      if (lenA < 0.5 * scale && nC / 2 < 0.6 * scale && nB / 8 < 0.6 * scale) { // hand-drawn: strokes wobble and break up, so join them first and measure run length on the thickened line
        const fat = dilPx(darkPx, r), comps = components(fat, W, H, true); fat.fill(0);
        for (const c of comps) if (Math.max(c.x1 - c.x0, c.y1 - c.y0) > 0.1 * maxD) for (const i of c.cells) fat[i] = 1;
        const [fA, fB] = runsOf(fat), er = new Uint8Array(W * H); let n2 = 0;
        for (let i = 0; i < W * H; i++) er[i] = fat[i] ? 0 : 1;
        const gone = dilPx(er, Math.max(1, r - 2));
        const m = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) if (fat[i] && !gone[i] && Math.max(fA[i], fB[i]) >= LC && Math.min(fA[i], fB[i]) <= Tmax) { m[i] = 1; n2++; }
        if (n2 / (2 * 2 + 3) > 0.35 * scale && nC < 0.4 * n2) sketch = m;
      }
      // extent of the drawing, so small drawings on large sheets are judged fairly
      if (typeof DT_DEBUG !== 'undefined') console.log('wallmodes', nA, nB, nC, nCinB, scale, 'lenA', Math.round(lenA), 'T', wallT, 'core', useCore);
      if (lenA >= scale || (lenA >= 0.5 * scale && nA >= 0.8 * nC)) { if (!o._rendered) partitions(); if (useCore || nThin / (nThin + nThick + 1) >= 0.02) { wallPx = wA; useCore = true; } }
      else if (sketch) { isSketch = true; wallPx = sketch; useCore = true; wallStyle = 'thin'; }
      else if (nB / 8 > 0.6 * scale && nCinB >= 0.5 * nC) { wallPx = wB; useCore = true; wallStyle = 'double'; }
      else if (nC / 2 > 0.6 * scale) { wallPx = dilPx(line, 1); useCore = true; wallStyle = 'thin'; }
      else if (nB / 8 > 0.6 * scale) { wallPx = wB; useCore = true; wallStyle = 'double'; }
      else if (useCore) wallPx = wA;
    }
    if (typeof DT_DEBUG !== 'undefined') { p0dbg.wallPx = wallPx; p0dbg.darkPx = darkPx; p0dbg.W = W; p0dbg.H = H; p0dbg.style = wallStyle; }
    // bridged / thin-line modes: keep only wall pixels that belong to the main wall network (drops furniture edges, labels)
    if (useCore && wallStyle !== 'solid') {
      const lab = new Int32Array(W * H), sizes = [0], st = [];
      for (let i0 = 0; i0 < W * H; i0++) {
        if (!wallPx[i0] || lab[i0]) continue;
        const id = sizes.length; let n = 0; lab[i0] = id; st.push(i0);
        while (st.length) { const i = st.pop(), x = i % W, y = (i - x) / W; n++;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (wallPx[j] && !lab[j]) { lab[j] = id; st.push(j); } } }
        sizes.push(n);
      }
      const big = Math.max.apply(null, sizes);
      for (let i = 0; i < W * H; i++) if (wallPx[i] && sizes[lab[i]] < 0.08 * big) wallPx[i] = 0;
    }

    /* pool to a coarse grid (<= ~200 cells on the long side) */
    const k = Math.max(1, Math.ceil(Math.max(W, H) / 200));
    const gw = Math.ceil(W / k), gh = Math.ceil(H / k);
    const dark = new Uint8Array(gw * gh), cls = new Uint8Array(gw * gh), wcell = new Uint8Array(gw * gh), mr = new Uint8Array(gw * gh), mg = new Uint8Array(gw * gh), mb = new Uint8Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      let nd = 0, nc = 0, ng = 0, n = 0, cx = 0, cy = 0, nw = 0, sr = 0, sg = 0, sb = 0;
      for (let py = gy * k; py < Math.min(H, gy * k + k); py++) for (let px = gx * k; px < Math.min(W, gx * k + k); px++) {
        const i = py * W + px, l = lum[i], s = sat[i];
        n++; nw += wallPx[i]; sr += d[i * 4]; sg += d[i * 4 + 1]; sb += d[i * 4 + 2];
        if (s >= 0.25 && l > 0.2 && l < 0.97) { nc++; cx += Math.cos(hue[i]); cy += Math.sin(hue[i]); }
        else if (l < darkThr && s < 0.25) nd++;
        else if (s < 0.2 && l >= darkThr && l < 0.92) ng++;
      }
      const c = gy * gw + gx;
      mr[c] = sr / n; mg[c] = sg / n; mb[c] = sb / n;
      if (nc / n >= 0.5 && !o._rendered) cls[c] = HUES.indexOf(hueName(((Math.atan2(cy, cx) * 180) / Math.PI + 360) % 360)) + 1;
      else if (nd / n >= 0.15) dark[c] = 1;
      else if (!useCore && ng / n >= 0.6) cls[c] = 7;
      if (useCore) wcell[c] = nw / n >= 0.25 ? 1 : 0; else if (!cls[c]) wcell[c] = dark[c];
    }

    /* scale */
    const userScale = !!o.widthM && !o._scaleFrom;
    const widthM = o.widthM || env.widthM;
    const cellM = widthM / gw;
    const wallH = o.wallH || env.wallH;
    const wx = (gx) => (gx - gw / 2) * cellM, wz = (gy) => (gy - gh / 2) * cellM;

    const p = {
      kind: 'floorplan', env: o.env, wallH, grid: { gw, gh, cellM }, widthM, scaleSource: userScale ? 'user' : o._scaleFrom ? 'estimated from doors' : 'assumed',
      cats: DT.newCats(o.env), objects: [], rooms: [], floor: [], views: [], _seq: 0,
    };
    const catOf = (id) => p.cats.find((c) => c.id === id);
    const counters = {};
    function mk(catId, fields) {
      const cat = catOf(catId) || catOf('unclassified');
      counters[cat.id] = (counters[cat.id] || 0) + 1;
      const id = p._seq++;
      const o2 = Object.assign({
        id, uid: env.code + '-' + cat.id.slice(0, 3).toUpperCase() + '-' + DT.pad(id + 1),
        name: cat.single + ' ' + DT.pad(counters[cat.id], 2), catId: cat.id, y0: 0, verified: false, section: '',
      }, fields);
      p.objects.push(o2);
      return o2;
    }

    /* solid dark blobs -> unclassified objects, removed from the wall mask */
    const blobs = [];
    for (const c of components(dark, gw, gh, true)) {
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      if (Math.min(bw, bh) >= 4 && c.area / (bw * bh) >= 0.7 && Math.max(bw, bh) <= 0.35 * Math.max(gw, gh)) {
        if (useCore) { let nw = 0; for (const cell of c.cells) nw += wcell[cell]; if (nw > 0.3 * c.area) continue; }
        blobs.push(c);
        for (const cell of c.cells) { dark[cell] = 0; wcell[cell] = 0; }
      }
    }

    /* outlined shapes: small, fully enclosed, rectangular empty regions (furniture / racks drawn as outlines) */
    const holes = [];
    {
      const nd = new Uint8Array(gw * gh);
      for (let i = 0; i < gw * gh; i++) nd[i] = dark[i] ? 0 : 1;
      for (const c of components(nd, gw, gh, false)) {
        const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
        if (c.x0 <= 0 || c.y0 <= 0 || c.x1 >= gw - 1 || c.y1 >= gh - 1) continue;
        if (bw < 2 || bh < 2 || c.area < 4 || c.area / (bw * bh) < 0.7) continue;
        if (Math.max(bw, bh) > 0.2 * Math.max(gw, gh) || c.area > 0.02 * gw * gh) continue;
        let col = 0;
        for (const cell of c.cells) if (cls[cell]) col++;
        c.skip = col / c.area >= 0.5; // coloured fill is handled by the colour pass
        if (useCore && wallStyle === 'solid') {
          let wb2 = 0, nb2 = 0;
          for (let x = c.x0; x <= c.x1; x++) for (const y of [c.y0 - 1, c.y1 + 1]) { nb2++; if (wcell[y * gw + x] || (wcell[Math.max(0, Math.min(gh - 1, y + (y < c.y0 ? -1 : 1))) * gw + x])) wb2++; }
          for (let y = c.y0; y <= c.y1; y++) for (const x of [c.x0 - 1, c.x1 + 1]) { nb2++; if (wcell[y * gw + x] || wcell[y * gw + Math.max(0, Math.min(gw - 1, x + (x < c.x0 ? -1 : 1)))]) wb2++; }
          if (wb2 >= 0.6 * nb2) continue;
        }
        holes.push(c);
      }
    }

    /* rendered plans: the building is the filled (non-background) area; its outline is the exterior wall, light stretches of it are windows */
    let footprint = null, bandMask = null;
    if (o._rendered) {
      const fill = new Uint8Array(gw * gh);
      for (let c = 0; c < gw * gh; c++) { const mx = Math.max(mr[c], mg[c], mb[c]), mn = Math.min(mr[c], mg[c], mb[c]), l = (0.299 * mr[c] + 0.587 * mg[c] + 0.114 * mb[c]) / 255; fill[c] = l < 0.93 || (mx && (mx - mn) / mx > 0.08) ? 1 : 0; }
      { // cut thin bridges (paths, shrubs, shadows) between the building and its surroundings: erode then grow back
        const r = Math.max(1, Math.round(0.35 / cellM)), er = new Uint8Array(gw * gh);
        const ii = new Int32Array((gw + 1) * (gh + 1));
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) ii[(y + 1) * (gw + 1) + x + 1] = fill[y * gw + x] + ii[y * (gw + 1) + x + 1] + ii[(y + 1) * (gw + 1) + x] - ii[y * (gw + 1) + x];
        const box = (x0, y0, x1, y1) => { x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(gw - 1, x1); y1 = Math.min(gh - 1, y1); return ii[(y1 + 1) * (gw + 1) + x1 + 1] - ii[y0 * (gw + 1) + x1 + 1] - ii[(y1 + 1) * (gw + 1) + x0] + ii[y0 * (gw + 1) + x0]; };
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const n = (Math.min(gw - 1, x + r) - Math.max(0, x - r) + 1) * (Math.min(gh - 1, y + r) - Math.max(0, y - r) + 1); er[y * gw + x] = box(x - r, y - r, x + r, y + r) >= n * 0.9 ? 1 : 0; }
        const ii2 = new Int32Array((gw + 1) * (gh + 1));
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) ii2[(y + 1) * (gw + 1) + x + 1] = er[y * gw + x] + ii2[y * (gw + 1) + x + 1] + ii2[(y + 1) * (gw + 1) + x] - ii2[y * (gw + 1) + x];
        for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(gw - 1, x + r), y1 = Math.min(gh - 1, y + r); fill[y * gw + x] = fill[y * gw + x] && (ii2[(y1 + 1) * (gw + 1) + x1 + 1] - ii2[y0 * (gw + 1) + x1 + 1] - ii2[(y1 + 1) * (gw + 1) + x0] + ii2[y0 * (gw + 1) + x0]) > 0 ? 1 : 0; }
      }
      const cs = components(fill, gw, gh, false).sort((a, b) => b.area - a.area);
      if (cs.length && cs[0].area > 0.12 * gw * gh) {
        const fp = new Uint8Array(gw * gh); for (const c of cs[0].cells) fp[c] = 1;
        const ext = new Uint8Array(gw * gh), st = [];
        const push = (c) => { if (!fp[c] && !ext[c]) { ext[c] = 1; st.push(c); } };
        for (let x = 0; x < gw; x++) { push(x); push((gh - 1) * gw + x); } for (let y = 0; y < gh; y++) { push(y * gw); push(y * gw + gw - 1); }
        while (st.length) { const c = st.pop(), x = c % gw, y = (c - x) / gw; if (x > 0) push(c - 1); if (x < gw - 1) push(c + 1); if (y > 0) push(c - gw); if (y < gh - 1) push(c + gw); }
        footprint = new Uint8Array(gw * gh); let fa = 0; for (let c = 0; c < gw * gh; c++) if (!ext[c]) { footprint[c] = 1; fa++; }
        if (fa > 0.92 * gw * gh) footprint = null; // nothing around the building to tell it apart
      }
      if (footprint) {
        const t = Math.max(1, Math.round(0.14 / cellM)), dist = new Int16Array(gw * gh).fill(-1), q = [];
        for (let c = 0; c < gw * gh; c++) { if (!footprint[c]) continue; const x = c % gw, y = (c - x) / gw; if (x === 0 || y === 0 || x === gw - 1 || y === gh - 1 || !footprint[c - 1] || !footprint[c + 1] || !footprint[c - gw] || !footprint[c + gw]) { dist[c] = 0; q.push(c); } }
        for (let h = 0; h < q.length; h++) { const c = q[h], x = c % gw, y = (c - x) / gw; if (dist[c] >= t - 1) continue; for (const j of [x > 0 ? c - 1 : -1, x < gw - 1 ? c + 1 : -1, y > 0 ? c - gw : -1, y < gh - 1 ? c + gw : -1]) if (j >= 0 && footprint[j] && dist[j] < 0) { dist[j] = dist[c] + 1; q.push(j); } }
        bandMask = new Uint8Array(gw * gh);
        for (let c = 0; c < gw * gh; c++) if (dist[c] >= 0) { wcell[c] = 1; bandMask[c] = 1; }
      }
    }

    /* walls: horizontal runs, then vertical runs on what's left */
    let walls = [];
    const H1 = rectsFromMask(wcell, gw, gh, 5, 1);
    const covered = new Uint8Array(gw * gh);
    for (const r of H1) {
      walls.push(Object.assign({ axis: 'h' }, r));
      for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) covered[y * gw + x] = 1;
    }
    const rem = new Uint8Array(gw * gh); // transposed: index = x*gh + y
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (wcell[y * gw + x] && !covered[y * gw + x]) rem[x * gh + y] = 1;
    for (const r of rectsFromMask(rem, gh, gw, 4, 1)) walls.push({ axis: 'v', x0: r.y0, x1: r.y1, y0: r.x0, y1: r.x1 });
    if (useCore && (wallStyle === 'solid' || isSketch)) {
      const left = wcell.slice(); if (bandMask) for (let i = 0; i < gw * gh; i++) if (bandMask[i]) left[i] = 0;
      for (const w of walls) for (let y = w.y0; y <= w.y1; y++) for (let x = w.x0; x <= w.x1; x++) left[y * gw + x] = 0;
      for (const c of components(left, gw, gh, true)) {
        if (c.area < 3) continue;
        const m = new Uint8Array(gw * gh); for (const cell of c.cells) m[cell] = 1;
        const tall = c.y1 - c.y0 > c.x1 - c.x0;
        if (tall) { const mt = new Uint8Array(gw * gh); for (const cell of c.cells) { const x = cell % gw, y = (cell - x) / gw; mt[x * gh + y] = 1; } for (const r of rectsFromMask(mt, gh, gw, 1, 0)) walls.push({ axis: 'v', x0: r.y0, x1: r.y1, y0: r.x0, y1: r.x1, bit: true }); }
        else for (const r of rectsFromMask(m, gw, gh, 1, 0)) walls.push(Object.assign({ axis: 'h', bit: true }, r));
      }
    }
    // outline strokes of enclosed shapes are not walls
    if (!useCore || (wallStyle !== 'solid' && !isSketch)) walls = walls.filter((w) => !holes.some((h) => w.x0 >= h.x0 - 2 && w.x1 <= h.x1 + 2 && w.y0 >= h.y0 - 2 && w.y1 <= h.y1 + 2));

    // frame borders and detached scraps (scale bars, title-block lines) are not part of the building
    if (useCore && walls.length > 6) {
      walls = walls.filter((w) => !(w.axis === 'h' && (w.y1 >= gh - 2 || w.y0 <= 1) && w.x1 - w.x0 > 0.6 * gw) && !(w.axis === 'v' && (w.x1 >= gw - 2 || w.x0 <= 1) && w.y1 - w.y0 > 0.6 * gh));
      const n = walls.length, par = walls.map((_, i) => i);
      const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const a = walls[i], b = walls[j];
        if (a.x0 <= b.x1 + 2 && b.x0 <= a.x1 + 2 && a.y0 <= b.y1 + 2 && b.y0 <= a.y1 + 2) par[find(i)] = find(j);
      }
      const len = {};
      walls.forEach((w, i) => { const k = find(i); len[k] = (len[k] || 0) + (w.x1 - w.x0 + w.y1 - w.y0 + 2); });
      const best = Math.max.apply(null, Object.values(len)), cb = {}, inB = {};
      walls.forEach((w, i) => {
        const r = cb[find(i)] = cb[find(i)] || { x0: gw, y0: gh, x1: 0, y1: 0, h: 0, v: 0 };
        r.x0 = Math.min(r.x0, w.x0); r.y0 = Math.min(r.y0, w.y0); r.x1 = Math.max(r.x1, w.x1); r.y1 = Math.max(r.y1, w.y1);
        if (w.axis === 'h') r.h += w.x1 - w.x0 + 1; else r.v += w.y1 - w.y0 + 1;
      });
      const bestK = Object.keys(len).find((q) => len[q] === best); inB[bestK] = 1;
      const all = Object.values(cb), ex = Math.max(Math.max(...all.map((r) => r.x1)) - Math.min(...all.map((r) => r.x0)), Math.max(...all.map((r) => r.y1)) - Math.min(...all.map((r) => r.y0)));
      const g = Math.max(6, Math.round((wallStyle === 'solid' ? 0.2 : 0.09) * ex)); // windows, garage fronts and terraces separate parts of one building
      const isLine = (r) => Math.min(r.x1 - r.x0, r.y1 - r.y0) <= 2;
      // link a group to the building through its actual wall pieces, not just its bounding box
      const near = (a, b) => Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1)) + Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
      for (let grow = true; grow;) {
        grow = false;
        const main = walls.filter((w, i) => inB[find(i)]);
        for (const q of Object.keys(cb)) {
          if (inB[q]) continue;
          const mine = walls.filter((w, i) => find(i) === +q);
          const line = isLine(cb[q]), lim = line ? Math.round(0.1 * ex) : g, far = Math.round(0.3 * ex);
          const gr = cb[q], gw2 = gr.x1 - gr.x0, gh2 = gr.y1 - gr.y0, okH = !line || gw2 >= gh2 || Math.max(gw2, gh2) <= 6, okV = !line || gh2 >= gw2 || Math.max(gw2, gh2) <= 6;
          const inLine = (w, m) => (okH && Math.min(w.y1, m.y1) - Math.max(w.y0, m.y0) >= 0 && Math.max(w.x0, m.x0) - Math.min(w.x1, m.x1) <= far && w.y1 - w.y0 <= 8 && m.y1 - m.y0 <= 8) || (okV && Math.min(w.x1, m.x1) - Math.max(w.x0, m.x0) >= 0 && Math.max(w.y0, m.y0) - Math.min(w.y1, m.y1) <= far && w.x1 - w.x0 <= 8 && m.x1 - m.x0 <= 8);
          let ok = mine.some((w) => main.some((m) => near(w, m) <= lim || (wallStyle === 'solid' && inLine(w, m))));
          if (!ok && len[q] >= 0.3 * best && !isLine(cb[q])) ok = true; // a second floor or building on the same sheet
          if (ok) { inB[q] = 1; grow = true; }
        }
      }
      walls = walls.filter((w, i) => inB[find(i)]);
    }

    /* openings = gaps between collinear wall pieces */
    const gMin = Math.max(2, Math.ceil((useCore ? 0.45 : 0.7) / cellM)), gMax = Math.max(gMin + 1, Math.floor(6 / cellM));
    let wb = { x0: gw, y0: gh, x1: 0, y1: 0 };
    for (const w of walls) { wb.x0 = Math.min(wb.x0, w.x0); wb.y0 = Math.min(wb.y0, w.y0); wb.x1 = Math.max(wb.x1, w.x1); wb.y1 = Math.max(wb.y1, w.y1); }
    const hasWalls = walls.length > 0;
    const openings = [];
    {
      const occ0 = new Uint8Array(gw * gh); for (const w of walls) for (let y = w.y0; y <= w.y1; y++) for (let x = w.x0; x <= w.x1; x++) occ0[y * gw + x] = 1;
      const inkThr0 = Math.max(darkThr, Math.min(0.88, bgL - 0.08));
      // share of the gap that has some line drawn along it (window frame, sliding door, garage door)
      const wallNear = dilPx(wallPx, 2);
      const inkAlong = (axis, s0, e, l0, l1) => {
        let hit = 0, n = 0;
        for (let a = s0 * k; a < (e + 1) * k; a++) { n++; let on = 0; for (let l = Math.max(0, (l0 - 1) * k); l < Math.min(axis === 'h' ? H : W, (l1 + 2) * k) && !on; l++) { const i = axis === 'h' ? l * W + a : a * W + l; if (i >= 0 && i < W * H && lum[i] < inkThr0 && !wallNear[i]) on = 1; } hit += on; }
        return n ? hit / n : 0;
      };
      const door = Math.max(gMin, Math.round(1.45 / cellM)), Tc = Math.max(3, Math.ceil((useCore && wallT ? wallT : 2 * k) / k) + 1);
      // free-standing posts (patio, porch, carport): the lines drawn between them are edges of a roof or paving, not walls
      const post = new Uint8Array(gw * gh); for (const c of components(occ0, gw, gh, true)) if (Math.max(c.x1 - c.x0, c.y1 - c.y0) + 1 <= Tc + 1) for (const i of c.cells) post[i] = 1;
      for (const axis of ['h', 'v']) {
        const L = axis === 'h' ? gw : gh, X = axis === 'h' ? gh : gw, at = (q, l) => (axis === 'h' ? l * gw + q : q * gw + l);
        // gaps between wall cells along every scan line; neighbouring lines with the same gap form one band
        let live = []; const bands = [];
        for (let l = 0; l < X; l++) {
          const gaps = []; let last = -1;
          for (let q = 0; q < L; q++) if (occ0[at(q, l)]) { if (last >= 0 && q - last > 1 && q - last - 1 <= gMax) gaps.push([last + 1, q - 1]); last = q; }
          const next = [];
          for (const [s0, e0] of gaps) {
            const m = live.find((q) => !q.hit && Math.abs(q.s - s0) <= 1 && Math.abs(q.e - e0) <= 1);
            if (m) { m.hit = true; m.l1 = l; m.s1 = Math.max(m.s1, s0); m.e1 = Math.min(m.e1, e0); m.s = s0; m.e = e0; next.push(m); } else next.push({ s: s0, e: e0, s1: s0, e1: e0, l0: l, l1: l });
          }
          live.forEach((q) => { if (!next.includes(q)) bands.push(q); }); next.forEach((q) => { q.hit = false; }); live = next;
        }
        bands.push(...live);
        for (const q of bands) {
          const lat = q.l1 - q.l0 + 1, gap = q.e1 - q.s1 + 1; if (gap < 1) continue;
          if (lat > Tc + 2) { // wide bands are rooms and corridors, but a window can run along their outer edge, from one cross wall to the next
            if (useCore && !o._rendered && gap >= gMin && gap * cellM <= 5) for (const e of [0, 1]) {
              const l0 = e ? q.l1 - Tc + 1 : q.l0, l1 = e ? q.l1 : q.l0 + Tc - 1, out = e ? [q.l1 + 1, q.l1 + 2] : [q.l0 - 1, q.l0 - 2];
              let fl = 0; for (let a = q.s1; a <= q.e1; a++) if (out.some((l) => l >= 0 && l < X && occ0[at(a, l)])) fl++;
              if (fl > 0.35 * gap || inkAlong(axis, q.s1, q.e1, l0, l1) < 0.75) continue;
              let two = 0, tt = 0; // window frames are drawn with two or more parallel lines; a single line is the edge of a terrace or paving
              for (let a = q.s1 * k; a < (q.e1 + 1) * k; a++) { tt++; let runs = 0, prev = 0; for (let l = Math.max(0, (l0 - 1) * k); l < Math.min(axis === 'h' ? H : W, (l1 + 2) * k); l++) { const on = lum[axis === 'h' ? l * W + a : a * W + l] < inkThr0 ? 1 : 0; if (on && !prev) runs++; prev = on; } if (runs >= 2) two++; }
              if (two < 0.5 * tt) continue;
              openings.push({ axis, s: q.s1, e: q.e1, l0, l1, ink: 1, weak: true });
            }
            continue;
          }
          if (gap < gMin) { if (gap <= Math.max(2, Math.min(lat, Math.round(0.2 / cellM)))) openings.push({ axis, s: q.s1, e: q.e1, l0: q.l0, l1: q.l1, fill: true }); continue; }
          { let f0 = 0, f1 = 0; for (let a = q.s1; a <= q.e1; a++) { if ((q.l0 > 0 && occ0[at(a, q.l0 - 1)]) || (q.l0 > 1 && occ0[at(a, q.l0 - 2)])) f0++; if ((q.l1 < X - 1 && occ0[at(a, q.l1 + 1)]) || (q.l1 < X - 2 && occ0[at(a, q.l1 + 2)])) f1++; } if (Math.max(f0, f1) > 0.35 * gap) continue; } // a strip beside a parallel wall
          const ink = inkAlong(axis, q.s1, q.e1, q.l0, q.l1);
          if (ink < 0.5 && lat > Tc) continue;
          if (gap > 2 * door) { let ps = 0; for (let l = q.l0; l <= q.l1; l++) { if (q.s1 > 0 && post[at(q.s1 - 1, l)]) ps = 1; if (q.e1 < L - 1 && post[at(q.e1 + 1, l)]) ps = 1; } if (ps) continue; }
          if (!useCore) { if (lat <= Tc + 1) openings.push({ axis, s: q.s1, e: q.e1, l0: q.l0, l1: q.l1, ink }); continue; } // simple block drawings leave doorways and docks blank
          const weak = gap > door && ink < 0.75 && ink >= 0.3 && gap * cellM <= 4.5; // e.g. French doors between side lights: only kept if it turns out to be on the outside
          if (gap > door && !weak && (o._rendered || ink < 0.75)) continue;
          if (weak && o._rendered) continue; // a long empty gap is open plan, not an opening in a wall
          if (lat < 2 && Tc > 4 && ink < 0.5) continue;
          openings.push({ axis, s: q.s1, e: q.e1, l0: q.l0, l1: q.l1, ink, weak });
        }
      }
      // hairline breaks become wall
      for (let i = openings.length - 1; i >= 0; i--) { const q = openings[i]; if (!q.fill) continue; walls.push(q.axis === 'h' ? { axis: 'h', x0: q.s, x1: q.e, y0: q.l0, y1: q.l1, bit: true } : { axis: 'v', x0: q.l0, x1: q.l1, y0: q.s, y1: q.e, bit: true }); openings.splice(i, 1); }
      // overlapping duplicates: keep the first
      for (let i = openings.length - 1; i > 0; i--) { const q = openings[i]; if (openings.some((r, j) => j < i && r.axis === q.axis && r.l0 <= q.l1 + 1 && r.l1 >= q.l0 - 1 && r.s <= q.e && r.e >= q.s)) openings.splice(i, 1); }
    }

    /* rendered plans: stretches of the outline that are light are windows (thin frame lines along them) or open edges (porches, terraces) */
    if (bandMask) {
      const lumC = (c) => (0.299 * mr[c] + 0.587 * mg[c] + 0.114 * mb[c]) / 255, minRun = Math.max(2, Math.round(0.6 / cellM));
      const out = [];
      for (const w of walls) {
        let nb = 0, na = 0; for (let y = w.y0; y <= w.y1; y++) for (let x = w.x0; x <= w.x1; x++) { na++; nb += bandMask[y * gw + x]; }
        if (nb < 0.6 * na) { out.push(w); continue; }
        const h = w.axis === 'h', s0 = h ? w.x0 : w.y0, s1 = h ? w.x1 : w.y1, l0 = h ? w.y0 : w.x0, l1 = h ? w.y1 : w.x1, len = s1 - s0 + 1;
        const light = new Uint8Array(len), framed = new Uint8Array(len);
        for (let a = s0; a <= s1; a++) {
          let sl = 0, n = 0; for (let l = l0; l <= l1; l++) { sl += lumC(h ? l * gw + a : a * gw + l); n++; }
          light[a - s0] = sl / n > 0.5 ? 1 : 0;
          // thin frame line: a darker pixel run across the band at this position
          let dk = 0; for (let pa = a * k; pa < Math.min(h ? W : H, a * k + k); pa++) for (let pl = Math.max(0, (l0 - 1) * k); pl < Math.min(h ? H : W, (l1 + 2) * k); pl++) { if (lum[h ? pl * W + pa : pa * W + pl] < 0.55) { dk = 1; break; } }
          framed[a - s0] = dk;
        }
        let a = 0, piece = s0;
        const keep = (e) => { if (e >= piece) out.push(h ? { axis: 'h', x0: piece, x1: e, y0: w.y0, y1: w.y1 } : { axis: 'v', x0: w.x0, x1: w.x1, y0: piece, y1: e }); };
        while (a < len) {
          if (!light[a]) { a++; continue; }
          const b0 = a; let fr = 0; while (a < len && light[a]) { fr += framed[a]; a++; }
          const run = a - b0;
          if (run < minRun) continue;
          keep(s0 + b0 - 1); piece = s0 + a;
          if (fr >= 0.6 * run) openings.push({ axis: w.axis, s: s0 + b0, e: s0 + a - 1, l0, l1, win: true }); // window
          // otherwise: open edge, no wall
        }
        keep(s1);
      }
      walls = out.filter((w) => (w.x1 - w.x0 + 1) * (w.y1 - w.y0 + 1) >= 2);
    }

    /* floor / rooms */
    const wallMask = new Uint8Array(gw * gh);
    for (const w of walls) for (let y = w.y0; y <= w.y1; y++) for (let x = w.x0; x <= w.x1; x++) wallMask[y * gw + x] = 1;
    const sealed = wallMask.slice();
    for (const op of openings) {
      for (let a = op.s; a <= op.e; a++) for (let l = op.l0; l <= op.l1; l++) sealed[(op.axis === 'h' ? l * gw + a : a * gw + l)] = 1;
    }
    const interior = new Uint8Array(gw * gh);
    let box;
    if (hasWalls) {
      box = { x0: Math.max(0, wb.x0 - 1), y0: Math.max(0, wb.y0 - 1), x1: Math.min(gw - 1, wb.x1 + 1), y1: Math.min(gh - 1, wb.y1 + 1) };
      const ext = new Uint8Array(gw * gh), st = [];
      const push = (x, y) => { const c = y * gw + x; if (!ext[c] && !sealed[c]) { ext[c] = 1; st.push(c); } };
      for (let x = box.x0; x <= box.x1; x++) { push(x, box.y0); push(x, box.y1); }
      for (let y = box.y0; y <= box.y1; y++) { push(box.x0, y); push(box.x1, y); }
      while (st.length) {
        const c = st.pop(), x = c % gw, y = (c - x) / gw;
        if (x > box.x0) push(x - 1, y); if (x < box.x1) push(x + 1, y);
        if (y > box.y0) push(x, y - 1); if (y < box.y1) push(x, y + 1);
      }
      let n = 0;
      for (let y = wb.y0; y <= wb.y1; y++) for (let x = wb.x0; x <= wb.x1; x++) if (!ext[y * gw + x]) { interior[y * gw + x] = 1; n++; }
      const boxA = (wb.x1 - wb.x0 + 1) * (wb.y1 - wb.y0 + 1);
      { // always bridge small gaps where wall pieces meet; bigger gaps only if the floor is still tiny
        // gaps in the outline (open garage fronts, missed doors): close the wall set morphologically and flood again
        const dil = (m, r) => {
          const a = new Uint8Array(gw * gh), b = new Uint8Array(gw * gh);
          for (let y = 0; y < gh; y++) { let last = -1e9; for (let x = 0; x < gw; x++) { if (m[y * gw + x]) last = x; if (x - last <= r) a[y * gw + x] = 1; } last = 1e9; for (let x = gw - 1; x >= 0; x--) { if (m[y * gw + x]) last = x; if (last - x <= r) a[y * gw + x] = 1; } }
          for (let x = 0; x < gw; x++) { let last = -1e9; for (let y = 0; y < gh; y++) { if (a[y * gw + x]) last = y; if (y - last <= r) b[y * gw + x] = 1; } last = 1e9; for (let y = gh - 1; y >= 0; y--) { if (a[y * gw + x]) last = y; if (last - y <= r) b[y * gw + x] = 1; } }
          return b;
        };
        for (const rm of [0.6, 1.2, 2.6]) {
          const r = Math.max(2, Math.ceil(rm / cellM)), thick = dil(sealed, r), ext2 = new Uint8Array(gw * gh), st2 = [];
          const push2 = (x, y) => { const c = y * gw + x; if (!ext2[c] && !thick[c]) { ext2[c] = 1; st2.push(c); } };
          for (let x = 0; x < gw; x++) { push2(x, 0); push2(x, gh - 1); }
          for (let y = 0; y < gh; y++) { push2(0, y); push2(gw - 1, y); }
          while (st2.length) {
            const c = st2.pop(), x = c % gw, y = (c - x) / gw;
            if (x > 0) push2(x - 1, y); if (x < gw - 1) push2(x + 1, y); if (y > 0) push2(x, y - 1); if (y < gh - 1) push2(x, y + 1);
          }
          // footprint = everything the outside cannot reach once gaps are bridged, shrunk back by the same radius
          const outside = dil(ext2, r);
          let n2 = 0;
          const cand = interior.slice();
          for (let y = wb.y0; y <= wb.y1; y++) for (let x = wb.x0; x <= wb.x1; x++) { const i = y * gw + x; if (!outside[i]) cand[i] = 1; }
          for (let i = 0; i < gw * gh; i++) n2 += cand[i];
          if (n2 > n) { interior.set(cand); n = n2; }
          if (n >= 0.3 * boxA && rm >= 0.6) break;
        }
      }
      // a spot with a wall or opening in all four directions is indoors, even where the outline has a gap somewhere
      if (useCore && !footprint) {
        const hit = new Uint8Array(gw * gh), ray = new Uint8Array(gw * gh);
        for (let y = 0; y < gh; y++) { let on = 0; for (let x = 0; x < gw; x++) { const c = y * gw + x; if (sealed[c]) on = 1; hit[c] += on; } on = 0; for (let x = gw - 1; x >= 0; x--) { const c = y * gw + x; if (sealed[c]) on = 1; hit[c] += on; } }
        for (let x = 0; x < gw; x++) { let on = 0; for (let y = 0; y < gh; y++) { const c = y * gw + x; if (sealed[c]) on = 1; hit[c] += on; } on = 0; for (let y = gh - 1; y >= 0; y--) { const c = y * gw + x; if (sealed[c]) on = 1; hit[c] += on; } }
        for (let c = 0; c < gw * gh; c++) ray[c] = hit[c] === 4 ? 1 : 0;
        // strips that look out through a gap: fill when indoors on both sides within ~1.6 m
        const R = Math.max(2, Math.round(1.6 / cellM)), fillLine = (N, M, at) => { for (let b = 0; b < M; b++) { let last = -1e9; for (let a = 0; a < N; a++) { const c = at(a, b); if (ray[c] === 1 || sealed[c]) { if (a - last > 1 && a - last <= R) for (let t = last + 1; t < a; t++) { const c2 = at(t, b); if (hit[c2] === 3) ray[c2] = 2; } last = a; } } } };
        fillLine(gw, gh, (a, b) => b * gw + a); fillLine(gh, gw, (a, b) => a * gw + b);
        // only regions of useful size, so notches outside do not become floor
        const add = new Uint8Array(gw * gh); for (let c = 0; c < gw * gh; c++) if (ray[c] && !interior[c]) add[c] = 1;
        for (const c of components(add, gw, gh, false)) {
          const thinS = Math.min(c.x1 - c.x0, c.y1 - c.y0) + 1 < 1.2 / cellM;
          if (thinS && !c.cells.some((i) => { const x = i % gw; return (x > 0 && interior[i - 1] && !sealed[i - 1]) || (x < gw - 1 && interior[i + 1] && !sealed[i + 1]) || (i >= gw && interior[i - gw] && !sealed[i - gw]) || (i < gw * gh - gw && interior[i + gw] && !sealed[i + gw]); })) continue; // slot between two buildings
          for (const i of c.cells) { interior[i] = 1; n++; }
        }
      }
      // fill enclosed holes in the floor (small rooms whose doors were missed)
      if (!p._leak) {
        const out = new Uint8Array(gw * gh), st3 = [];
        const push3 = (x, y) => { const c = y * gw + x; if (!out[c] && !interior[c]) { out[c] = 1; st3.push(c); } };
        for (let x = wb.x0; x <= wb.x1; x++) { push3(x, wb.y0); push3(x, wb.y1); }
        for (let y = wb.y0; y <= wb.y1; y++) { push3(wb.x0, y); push3(wb.x1, y); }
        while (st3.length) {
          const c = st3.pop(), x = c % gw, y = (c - x) / gw;
          if (x > wb.x0) push3(x - 1, y); if (x < wb.x1) push3(x + 1, y); if (y > wb.y0) push3(x, y - 1); if (y < wb.y1) push3(x, y + 1);
        }
        for (let y = wb.y0; y <= wb.y1; y++) for (let x = wb.x0; x <= wb.x1; x++) { const c = y * gw + x; if (!out[c] && !interior[c]) { interior[c] = 1; n++; } }
      }
      if (n < 0.05 * (wb.x1 - wb.x0 + 1) * (wb.y1 - wb.y0 + 1)) { // outline leaks: treat the whole wall bounding box as floor
        interior.fill(0);
        for (let y = wb.y0; y <= wb.y1; y++) for (let x = wb.x0; x <= wb.x1; x++) interior[y * gw + x] = 1;
        p._leak = true;
      }
    } else {
      for (let i = 0; i < gw * gh; i++) interior[i] = 1;
    }
    if (footprint && hasWalls) for (let c = 0; c < gw * gh; c++) if (footprint[c]) interior[c] = 1;
    if (useCore && hasWalls && !p._leak) for (let i = openings.length - 1; i >= 0; i--) { // openings with open ground on both sides (patio edges, dimension marks) are not part of the house
      const q = openings[i]; let n1 = 0, n2 = 0, n = 0;
      for (let a = q.s; a <= q.e; a++) { n++; const f = (l) => (l < 0 || l >= (q.axis === 'h' ? gh : gw) ? 0 : interior[q.axis === 'h' ? l * gw + a : a * gw + l]); n1 += f(q.l0 - 2); n2 += f(q.l1 + 2); }
      if ((n1 < 0.5 * n && n2 < 0.5 * n) || (q.weak && n1 >= 0.5 * n && n2 >= 0.5 * n)) {
        const both = n1 >= 0.5 * n; openings.splice(i, 1); for (let a = q.s; a <= q.e; a++) for (let l = q.l0; l <= q.l1; l++) { const c = q.axis === 'h' ? l * gw + a : a * gw + l; sealed[c] = 0; if (!both) interior[c] = 0; } }
      else if (!o._rendered && n1 >= 0.5 * n && n2 >= 0.5 * n && n >= 8) { // indoors: a long, unbroken, wall-dark line is a slim partition rather than an opening
        let hit = 0, tot = 0; for (let a = q.s * k; a < (q.e + 1) * k; a++) { tot++; let on = 0; for (let l = q.l0 * k; l < (q.l1 + 1) * k && !on; l++) if (lum[q.axis === 'h' ? l * W + a : a * W + l] < Math.min(0.75, darkThr + 0.1)) on = 1; hit += on; }
        if (hit >= 0.88 * tot) { openings.splice(i, 1); const l = Math.round((q.l0 + q.l1) / 2), w = q.axis === 'h' ? { axis: 'h', x0: q.s, x1: q.e, y0: l, y1: l } : { axis: 'v', x0: l, x1: l, y0: q.s, y1: q.e }; walls.push(w); for (let y = w.y0; y <= w.y1; y++) for (let x = w.x0; x <= w.x1; x++) wallMask[y * gw + x] = 1; }
      }
    }
    if (o._rendered) { // the picture's own floor colours, used to pick and tint floor materials per room
      const b = new Uint8Array(gw * gh * 3); for (let c = 0; c < gw * gh; c++) { b[c * 3] = mr[c]; b[c * 3 + 1] = mg[c]; b[c * 3 + 2] = mb[c]; }
      let str = ''; for (let i = 0; i < b.length; i += 8192) str += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
      p.floorTint = { w: gw, h: gh, data: typeof btoa === 'function' ? btoa(str) : Buffer.from(b).toString('base64') };
    }
    p.floor = rectsFromMask(interior, gw, gh, 1, 0).map((r) => [r.x0, r.y0, r.x1, r.y1]);

    const roomMask = new Uint8Array(gw * gh);
    for (let i = 0; i < gw * gh; i++) roomMask[i] = interior[i] && !sealed[i] ? 1 : 0;
    const comps = components(roomMask, gw, gh, false).filter((c) => c.area >= 10 && c.area * cellM * cellM >= 1);
    comps.sort((a, b) => (a.y0 - b.y0) || (a.x0 - b.x0));
    const roomOfCell = new Int16Array(gw * gh).fill(-1);
    const LET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    comps.forEach((c, i) => {
      for (const cell of c.cells) roomOfCell[cell] = i;
      let sx = 0, sy = 0;
      for (const cell of c.cells) { sx += cell % gw; sy += Math.floor(cell / gw); }
      p.rooms.push({
        id: 'r' + (i + 1), name: env.sec + ' ' + (env.letters ? LET[i % 26] + (i >= 26 ? Math.floor(i / 26) : '') : i + 1),
        x0: wx(c.x0), z0: wz(c.y0), x1: wx(c.x1 + 1), z1: wz(c.y1 + 1),
        area: Math.round(c.area * cellM * cellM * 10) / 10, cx: wx(sx / c.area + 0.5), cz: wz(sy / c.area + 0.5),
      });
    });
    const sectionAt = (cx, cy) => {
      const ix = Math.max(0, Math.min(gw - 1, Math.floor(cx))), iy = Math.max(0, Math.min(gh - 1, Math.floor(cy)));
      const r = roomOfCell[iy * gw + ix];
      return r >= 0 ? p.rooms[r].name : '';
    };

    /* wall objects */
    for (const w of walls) {
      const len = (w.axis === 'h' ? w.x1 - w.x0 + 1 : w.y1 - w.y0 + 1) * cellM;
      const th = Math.max(0.12, (w.axis === 'h' ? w.y1 - w.y0 + 1 : w.x1 - w.x0 + 1) * cellM);
      const cx = (w.x0 + w.x1 + 1) / 2, cy = (w.y0 + w.y1 + 1) / 2;
      mk('structure', {
        type: 'wall', axis: w.axis, x: wx(cx), z: wz(cy), w: w.axis === 'h' ? len : th, d: w.axis === 'h' ? th : len, h: wallH,
        prov: { fp: 'plan', h: 'estimated' }, basis: 'wall-run', conf: 0.8, section: '',
      });
    }
    p.objects.forEach((q) => { if (q.type === 'wall') q.name = 'Wall ' + DT.pad(q.id + 1, 2); });

    /* openings objects */
    const onEdge = (op) => hasWalls && (op.axis === 'h'
      ? (op.l0 - wb.y0 <= 3 || wb.y1 - op.l1 <= 3) : (op.l0 - wb.x0 <= 3 || wb.x1 - op.l1 <= 3));
    for (const op of openings) {
      const ow = (op.e - op.s + 1) * cellM, th = Math.max(0.12, (op.l1 - op.l0 + 1) * cellM), edge = onEdge(op);
      let sub = 'door', nm = 'Door';
      if (op.win) { sub = 'window'; nm = 'Window'; } else
      if (env.code === 'WH' || env.code === 'FC') { if (edge && ow >= 2.4) { sub = 'dock'; nm = 'Dock door'; } else if (ow <= 1.3) { sub = 'door'; nm = 'Door'; } else { sub = 'wide'; nm = 'Wide opening'; } }
      else if (ow <= 1.3) { sub = 'door'; nm = 'Door'; }
      else if (edge && ow <= 3.2) { sub = 'window'; nm = 'Window'; }
      else { sub = 'wide'; nm = 'Wide opening'; }
      const along = (op.s + op.e + 1) / 2, lat = (op.l0 + op.l1 + 1) / 2;
      const cx = op.axis === 'h' ? along : lat, cy = op.axis === 'h' ? lat : along;
      const q = mk('openings', {
        type: 'opening', sub, axis: op.axis, ow, x: wx(cx), z: wz(cy), w: op.axis === 'h' ? ow : th, d: op.axis === 'h' ? th : ow,
        h: sub === 'window' ? 1.2 : sub === 'dock' ? Math.min(wallH, 4) : Math.min(wallH, 2.1),
        prov: { fp: 'plan', h: 'estimated' }, basis: 'wall-gap', conf: 0.55, section: sectionAt(cx, cy),
      });
      q.name = nm + ' ' + DT.pad(counters.openings, 2);
    }

    /* text labels: rows of separate marks of similar height */
    const textBoxes = [];
    if (useCore) {
      const ink = new Uint8Array(W * H), thr = Math.max(darkThr, Math.min(0.8, bgL - 0.15)); for (let i = 0; i < W * H; i++) if (lum[i] < thr && !wallPx[i]) ink[i] = 1;
      const hm = Math.max(8, Math.round(0.032 * maxD)), gl = components(ink, W, H, true).map((c) => ({ x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, h: c.y1 - c.y0 + 1, w: c.x1 - c.x0 + 1, f: c.area / ((c.y1 - c.y0 + 1) * (c.x1 - c.x0 + 1)) })).filter((c) => c.h >= 4 && c.h <= hm && (c.w <= 1.7 * c.h || (c.w <= 5 * c.h && c.f > 0.3))).sort((a, b) => a.x0 - b.x0);
      const used = new Uint8Array(gl.length);
      for (let i = 0; i < gl.length; i++) {
        if (used[i]) continue; const ch = [i]; let cur = gl[i];
        for (let j = i + 1; j < gl.length; j++) {
          const b = gl[j]; if (used[j] || b.x0 > cur.x1 + 1.1 * cur.h + 2) { if (b.x0 > cur.x1 + 1.1 * hm + 2) break; continue; }
          const hx = Math.max(cur.h, b.h), hn = Math.min(cur.h, b.h); if (hn < 0.5 * hx || Math.abs((cur.y0 + cur.y1) - (b.y0 + b.y1)) > 0.9 * hx || b.x0 < cur.x1 - 1) continue;
          ch.push(j); cur = b;
        }
        const wide = ch.reduce((q, j) => q + gl[j].w, 0);
        if (wide < 0.28 * ch.reduce((q, j) => q + gl[j].h, 0)) continue; // rows of thin lines are stair treads, not letters
        if (ch.length >= 4 || (ch.length >= 2 && wide > 3 * gl[i].h) || (ch.length === 3 && gl[i].h <= 0.02 * maxD)) { ch.forEach((j) => { used[j] = 1; }); textBoxes.push({ x0: Math.min(...ch.map((j) => gl[j].x0)), x1: Math.max(...ch.map((j) => gl[j].x1)), y0: Math.min(...ch.map((j) => gl[j].y0)), y1: Math.max(...ch.map((j) => gl[j].y1)), n: ch.length }); }
      }
    }
    { // tall stacks of rows are dashed stair or tile lines, not labels
      const n = textBoxes.length, par = textBoxes.map((_, i) => i), find = (i) => { while (par[i] !== i) i = par[i]; return i; };
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const a = textBoxes[i], b = textBoxes[j], h = Math.max(a.y1 - a.y0, b.y1 - b.y0); if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0 && Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1) <= h) par[find(i)] = find(j); }
      const cnt = {}; for (let i = 0; i < n; i++) cnt[find(i)] = (cnt[find(i)] || 0) + 1;
      for (let i = n - 1; i >= 0; i--) if (cnt[find(i)] >= 5) textBoxes[i].drop = true;
      for (let i = n - 1; i >= 0; i--) if (textBoxes[i].drop) textBoxes.splice(i, 1);
    }
    if (typeof DT_DEBUG !== 'undefined') console.log('text', JSON.stringify(textBoxes));
    const isText = (x0, y0, x1, y1) => { let a = 0; for (const t of textBoxes) a += Math.max(0, Math.min(x1, t.x1 + 2) - Math.max(x0, t.x0 - 2)) * Math.max(0, Math.min(y1, t.y1 + 2) - Math.max(y0, t.y0 - 2)); return a > 0.35 * (x1 - x0) * (y1 - y0); };

    /* drawn symbols (beds, cars, sofas, tables, stairs, bath fixtures): thin-line clusters inside the building */
    const symbols = [];
    if (useCore && hasWalls) {
      const mpp = cellM / k;
      const bx0 = Math.max(0, (wb.x0 - 1) * k), by0 = Math.max(0, (wb.y0 - 1) * k), bx1 = Math.min(W - 1, (wb.x1 + 2) * k), by1 = Math.min(H - 1, (wb.y1 + 2) * k);
      // wall pixels grown a little, so wall edges and door swings attached to walls don't seed symbols
      const near = new Uint8Array(W * H), R = 3;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wallPx[y * W + x]) {
        for (let dy = -R; dy <= R; dy++) { const yy = y + dy; if (yy < 0 || yy >= H) continue; for (let dx = -R; dx <= R; dx++) { const xx = x + dx; if (xx >= 0 && xx < W) near[yy * W + xx] = 1; } }
      }
      const thin = new Uint8Array(W * H);
      const inkThr = Math.max(darkThr, Math.min(0.88, bgL - 0.1));
      for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) { const i = y * W + x; if (lum[i] < inkThr && sat[i] < 0.25 && !near[i]) thin[i] = 1; }
      for (const t of textBoxes) for (let y = Math.max(0, t.y0 - 1); y <= Math.min(H - 1, t.y1 + 1); y++) for (let x = Math.max(0, t.x0 - 1); x <= Math.min(W - 1, t.x1 + 1); x++) thin[y * W + x] = 0;
      // drop text: glyphs are small separate strokes
      const glyphMax = Math.max(6, Math.round(0.24 / mpp));
      {
        const seen = new Uint8Array(W * H), stk = [], pts = [];
        for (let y0 = by0; y0 <= by1; y0++) for (let x0 = bx0; x0 <= bx1; x0++) {
          const i0 = y0 * W + x0;
          if (!thin[i0] || seen[i0]) continue;
          seen[i0] = 1; stk.push(i0); pts.length = 0;
          let mx0 = x0, mx1 = x0, my0 = y0, my1 = y0;
          while (stk.length) {
            const i = stk.pop(), x = i % W, y = (i - x) / W; pts.push(i);
            if (x < mx0) mx0 = x; if (x > mx1) mx1 = x; if (y < my0) my0 = y; if (y > my1) my1 = y;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx, yy = y + dy;
              if (xx < bx0 || xx > bx1 || yy < by0 || yy > by1) continue;
              const j = yy * W + xx;
              if (thin[j] && !seen[j]) { seen[j] = 1; stk.push(j); }
            }
          }
          const cw = mx1 - mx0 + 1, ch = my1 - my0 + 1;
          let nDark = 0;
          for (const i of pts) if (darkPx[i]) nDark++;
          const fl = pts.length / (cw * ch), texty = fl > 0.2 && ((ch >= 4 && ch < glyphMax + 2 && cw > ch) || (cw >= 4 && cw < glyphMax + 2 && ch > cw && nDark > 0.6 * pts.length)); // one row (or dark column) of letters
          if (Math.max(cw, ch) < glyphMax || texty) for (const i of pts) thin[i] = 0;
        }
      }
      // join strokes of one symbol: dilate by D px
      const D = 2;
      const tmp = new Uint8Array(W * H), dil = new Uint8Array(W * H);
      for (let y = by0; y <= by1; y++) { let last = -1e9; for (let x = bx0; x <= bx1; x++) { if (thin[y * W + x]) last = x; if (x - last <= D) tmp[y * W + x] = 1; } last = 1e9; for (let x = bx1; x >= bx0; x--) { if (thin[y * W + x]) last = x; if (last - x <= D) tmp[y * W + x] = 1; } }
      for (let x = bx0; x <= bx1; x++) { let last = -1e9; for (let y = by0; y <= by1; y++) { if (tmp[y * W + x]) last = y; if (y - last <= D) dil[y * W + x] = 1; } last = 1e9; for (let y = by1; y >= by0; y--) { if (tmp[y * W + x]) last = y; if (last - y <= D) dil[y * W + x] = 1; } }
      if (typeof DT_DEBUG !== "undefined") symbols._thin = thin;
      const lab = new Int32Array(W * H), st = [];
      let nl = 0;
      for (let y0 = by0; y0 <= by1; y0++) for (let x0 = bx0; x0 <= bx1; x0++) {
        const i0 = y0 * W + x0;
        if (!dil[i0] || lab[i0]) continue;
        nl++; lab[i0] = nl; st.push(i0);
        const c = { x0: W, y0: H, x1: 0, y1: 0, px: 0, pts: [] };
        while (st.length) {
          const i = st.pop(), x = i % W, y = (i - x) / W;
          if (thin[i]) { c.px++; c.pts.push(i); if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y; }
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < bx0 || xx > bx1 || yy < by0 || yy > by1) continue;
            const j = yy * W + xx;
            if (dil[j] && !lab[j]) { lab[j] = nl; st.push(j); }
          }
        }
        if (!c.px) continue;
        const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1, Lm = Math.max(bw, bh) * mpp, Sm = Math.min(bw, bh) * mpp;
        if (Lm < 0.35 || Lm > 7 || Sm < 0.2) continue;
        // longest straight stroke and number of separate pieces inside the cluster
        const set = new Uint8Array(bw * bh);
        for (const i of c.pts) { const x = i % W, y = (i - x) / W; set[(y - c.y0) * bw + (x - c.x0)] = 1; }
        let run = 0;
        for (let y = 0; y < bh; y++) { let r = 0; for (let x = 0; x < bw; x++) { r = set[y * bw + x] ? r + 1 : 0; if (r > run) run = r; } }
        for (let x = 0; x < bw; x++) { let r = 0; for (let y = 0; y < bh; y++) { r = set[y * bw + x] ? r + 1 : 0; if (r > run) run = r; } }
        const pieces = components(set, bw, bh, true).filter((q) => q.area >= 3).length;
        // parallel-line count across the middle (stairs)
        const cross = (horiz) => {
          let best = 0;
          for (let f = 0.3; f <= 0.71; f += 0.2) {
            const pos = []; let prev = 0;
            const N = horiz ? bw : bh;
            for (let t = 0; t < N; t++) { const v = horiz ? set[Math.floor(bh * f) * bw + t] : set[t * bw + Math.floor(bw * f)]; if (v && !prev) pos.push(t); prev = v; }
            if (pos.length < 5) { best = Math.max(best, pos.length > 2 ? 1 : 0); continue; }
            const gaps = pos.slice(1).map((v, i) => v - pos[i]), m = gaps.reduce((a, b) => a + b, 0) / gaps.length;
            const cv = Math.sqrt(gaps.reduce((a, b) => a + (b - m) * (b - m), 0) / gaps.length) / m;
            if (cv < 0.35) best = Math.max(best, pos.length);
          }
          return best;
        };
        // door swing: a quarter circle centred on one corner plus the door leaf along an edge
        let swing = 0;
        if (Math.max(bw, bh) / Math.min(bw, bh) < 1.4) {
          const r = Math.max(bw, bh), tot = c.px;
          for (const [qx, qy] of [[0, 0], [bw - 1, 0], [0, bh - 1], [bw - 1, bh - 1]]) {
            for (const leafX of [true, false]) {
              let n = 0;
              for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
                if (!set[y * bw + x]) continue;
                const dd = Math.hypot(x - qx, y - qy) / r;
                if ((dd > 0.8 && dd < 1.12) || (leafX ? Math.abs(x - qx) <= 2 : Math.abs(y - qy) <= 2)) n++;
              }
              swing = Math.max(swing, n / tot);
            }
          }
        }
        c.feat = { swing, Lm, Sm, ar: Lm / Sm, fill: c.px / (bw * bh), run: run / Math.max(bw, bh), pieces, lines: Math.max(cross(true), cross(false)) };
        delete c.pts;
        symbols.push(c);
      }
    }
    p._wb = wb; p._k = k; p._dbgThin = typeof DT_DEBUG !== "undefined" ? symbols._thin : null;
    const bW = (wb.x1 - wb.x0 + 1) * cellM;
    const kindOf = (f) => {
      let K = null;
      if (f.Lm >= 3.4 && f.Lm <= 5.8 && f.ar >= 2.0 && f.ar <= 3.4 && f.Sm >= 1.2 && f.fill >= 0.025) K = 'car';
      else if (f.ar >= 3.2 && f.Sm >= 0.35 && f.Sm <= 0.9 && f.Lm <= 6 && f.fill >= 0.03 && f.lines < 6) K = 'counter';
      else if (f.Lm > Math.max(4.5, 0.3 * bW) || f.fill < 0.025 || (f.Lm > 2.6 && f.fill < 0.05) || (f.Lm > 3 && f.fill < 0.1)) K = 'skip'; // area outlines (patios, rugs, merged clutter)
      else if (f.swing > 0.68 && f.Lm < 1.3) K = 'skip'; // door swing arc
      else if (f.Sm <= 0.26) K = 'skip'; // window marks and thin wall details
      else if (f.lines >= 6 && f.Lm >= 1.6 && f.Sm >= 0.7) K = 'stairs';
      else if (f.lines >= 6) K = 'wardrobe'; // hanging rail / shelves
      else if (f.lines >= 4 && f.ar < 1.35 && f.Lm >= 0.7 && f.Lm <= 1.5) K = 'shower';
      else if (f.Lm >= 2.4 && f.ar >= 2.0 && f.ar <= 3.4 && f.Sm >= 0.9) K = 'car';
      else if (f.Lm >= 1.3 && f.Lm < 2.4 && f.ar >= 1.6 && f.ar <= 2.6 && f.Sm >= 0.6 && f.Sm <= 1.25 && f.pieces >= 2) K = 'bathtub';
      else if (f.Lm >= 1.05 && f.Lm <= 2.8 && f.ar <= 1.6 && f.Sm >= 0.9) K = 'bed';
      else if (f.Lm >= 0.8 && f.ar >= 3.2 && f.Sm < 0.6) K = 'counter';
      else if (f.Lm >= 1.0 && f.Lm <= 3.4 && f.ar >= 1.9 && f.Sm >= 0.3 && f.Sm < 1.05) K = 'sofa';
      else if (f.Lm >= 0.75 && f.Lm <= 2.4 && f.ar < 1.9 && f.Sm >= 0.5) K = 'table';
      else if (f.Lm < 0.95) K = f.ar >= 1.25 && f.ar <= 2.2 && f.Sm >= 0.3 ? 'toilet' : 'sink';
      else K = 'furniture';
      return K;
    };
    for (const c of symbols) {
      c.kind = kindOf(c.feat);
    }
    // context: tubs sit next to toilets / basins; tub-sized shapes elsewhere are sofas or tables, and vice versa
    {
      const cen = (c) => { const m = c.feat.Lm / Math.max(c.x1 - c.x0 + 1, c.y1 - c.y0 + 1); return { x: (c.x0 + c.x1) / 2 * m, y: (c.y0 + c.y1) / 2 * m, hx: (c.x1 - c.x0) / 2 * m, hy: (c.y1 - c.y0) / 2 * m }; };
      const wet = symbols.filter((c) => c.kind === 'toilet' || c.kind === 'sink' || c.kind === 'shower').map(cen);
      // same room = close by with no wall on the straight line between the two
      const pxc = (c) => [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2];
      const clear = (a, b) => { const n = 24; for (let t = 1; t < n; t++) { const x = a[0] + (b[0] - a[0]) * t / n, y = a[1] + (b[1] - a[1]) * t / n, gx = Math.floor(x / k), gy = Math.floor(y / k); if (gx >= 0 && gy >= 0 && gx < gw && gy < gh && wallMask[gy * gw + gx]) return false; } return true; };
      const wetS = symbols.filter((c) => c.kind === 'toilet' || c.kind === 'sink' || c.kind === 'shower');
      const nearWet = (c) => { const a = cen(c); return wetS.some((q) => { const b = cen(q); return Math.max(0, Math.abs(a.x - b.x) - a.hx - b.hx) < 2.4 && Math.max(0, Math.abs(a.y - b.y) - a.hy - b.hy) < 2.4 && clear(pxc(c), pxc(q)); }); };
      for (const c of symbols) {
        const f = c.feat;
        if (c.kind === 'bathtub' && !nearWet(c)) c.kind = f.ar >= 1.9 ? 'sofa' : 'table';
        else if ((c.kind === 'bed' || c.kind === 'table' || c.kind === 'sofa' || c.kind === 'furniture') && f.Lm >= 1.3 && f.Lm <= 2.1 && f.Sm >= 0.6 && f.Sm <= 1.15 && nearWet(c)) c.kind = 'bathtub';
      }
    }
    // exterior gaps: a door if a door swing is drawn beside it, otherwise a window (real houses have no open holes in the facade)
    if (hasWalls && !p._leak) {
      const outsideAt = (gx, gy) => { gx = Math.floor(gx); gy = Math.floor(gy); return gx < 0 || gy < 0 || gx >= gw || gy >= gh || !interior[gy * gw + gx]; };
      const arcs = symbols.filter((c) => c.feat && c.feat.swing > 0.6);
      p.objects.forEach((q) => {
        if (q.type !== 'opening' || q.sub === 'dock') return;
        const cx = q.x / cellM + gw / 2, cy = q.z / cellM + gh / 2, off = (Math.min(q.w, q.d) / 2) / cellM + 2;
        const ext = q.axis === 'h' ? (outsideAt(cx, cy - off) || outsideAt(cx, cy + off)) : (outsideAt(cx - off, cy) || outsideAt(cx + off, cy));
        if (!ext) return;
        const px = cx * k, py = cy * k, r = (q.ow / cellM) * k * 0.5 + 3 * k;
        const door = arcs.some((c) => c.x0 - r <= px && c.x1 + r >= px && c.y0 - r <= py && c.y1 + r >= py && Math.max(c.x1 - c.x0, c.y1 - c.y0) <= q.ow / cellM * k * 1.6);
        const nsub = door && q.ow <= 1.4 ? 'door' : (q.ow <= 3.4 || (o._rendered && q.ow <= 7)) ? 'window' : 'wide';
        if (nsub !== q.sub) { q.sub = nsub; q.h = nsub === 'window' ? 1.2 : Math.min(wallH, 2.1); q.name = (nsub === 'door' ? 'Door ' : nsub === 'window' ? 'Window ' : 'Wide opening ') + q.name.split(' ').pop(); }
        q.exterior = true;
      });
    }
    const sealedShare = (r) => { let n = 0, t = 0; for (let y = r[1]; y <= r[3]; y++) for (let x = r[0]; x <= r[2]; x++) { t++; n += sealed[Math.min(gh - 1, y) * gw + Math.min(gw - 1, x)]; } return t ? n / t : 0; };
    if (useCore) for (const c of symbols) { // window frames or wall edges stuck to one side of a symbol are trimmed off
      if (c.kind === 'skip') continue;
      const share = (x0, y0, x1, y1) => { let n = 0, t = 0; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { t++; n += sealed[Math.min(gh - 1, y) * gw + Math.min(gw - 1, x)]; } return t ? n / t : 0; };
      let a = Math.floor(c.x0 / k), b = Math.floor(c.y0 / k), e = Math.floor(c.x1 / k), f = Math.floor(c.y1 / k); const o0 = [a, b, e, f];
const cut = (r1, r2) => r1() > 0.6 || r2() > 0.6;
      while (f > b + 1 && cut(() => share(a, f, e, f), () => share(a, f - 1, e, f - 1))) f--; while (f > b + 1 && cut(() => share(a, b, e, b), () => share(a, b + 1, e, b + 1))) b++;
      while (e > a + 1 && cut(() => share(e, b, e, f), () => share(e - 1, b, e - 1, f))) e--; while (e > a + 1 && cut(() => share(a, b, a, f), () => share(a + 1, b, a + 1, f))) a++;
      const A0 = (o0[2] - o0[0] + 1) * (o0[3] - o0[1] + 1), A1 = (e - a + 1) * (f - b + 1);
      if (A1 < 0.45 * A0) { if (sealedShare(o0) > 0.5) c.kind = 'skip'; continue; } // a window or wall detail, not a thing in the room
      if (a > o0[0]) c.x0 = a * k; if (b > o0[1]) c.y0 = b * k; if (e < o0[2]) c.x1 = (e + 1) * k - 1; if (f < o0[3]) c.y1 = (f + 1) * k - 1;
    }
    if (useCore) for (const c of symbols) {
      if (c.kind === 'skip') continue; const was = c.kind;
      const f = c.feat, x0 = c.x0 / k - 2, x1 = c.x1 / k + 2, y0 = c.y0 / k - 2, y1 = c.y1 / k + 2, sz = Math.max(c.x1 - c.x0, c.y1 - c.y0) / k;
      if (c.kind === 'furniture' && f.Lm > 2.4 && f.Sm > 1.3) { c.kind = 'skip'; continue; } // several things merged into one patch
      if (f.Sm > 3 && c.kind !== 'car') { c.kind = 'skip'; continue; } // paving or tile patterns
      { let nw = 0, n = 0; for (let y = Math.ceil(c.y0 / k) + 1; y < Math.floor(c.y1 / k); y++) for (let x = Math.ceil(c.x0 / k) + 1; x < Math.floor(c.x1 / k); x++) { n++; nw += wallMask[y * gw + x]; } if (n > 6 && nw > 0.045 * n) { c.kind = 'skip'; continue; } } // spans a wall: several things merged
      if (f.fill < 0.24 && f.ar < 2.3 && openings.some((q) => { const len = q.e - q.s + 1, a = q.axis === 'h' ? [q.s, q.e, q.l0, q.l1] : [q.l0, q.l1, q.s, q.e]; return a[0] <= x1 && a[1] >= x0 && a[2] <= y1 && a[3] >= y0 && sz >= 0.55 * len && sz <= 1.4 * len; })) c.kind = 'skip'; // door leaf and swing beside its doorway
    }
    // a car stands free; a long shape with its long side against a wall is a counter or cabinet
    const againstWall = (gx0, gy0, gx1, gy1) => { const hz = gx1 - gx0 >= gy1 - gy0; let best = 0; for (const e of [0, 1]) { let n = 0, t = 0; const a0 = Math.floor(hz ? gx0 : gy0), a1 = Math.ceil(hz ? gx1 : gy1); for (let a = a0; a < a1; a++) { t++; for (let d2 = 0; d2 <= 2; d2++) { const l = Math.floor(e ? (hz ? gy1 : gx1) + d2 : (hz ? gy0 : gx0) - 1 - d2), x = hz ? a : l, y = hz ? l : a; if (x >= 0 && y >= 0 && x < gw && y < gh && sealed[y * gw + x]) { n++; break; } } } best = Math.max(best, t ? n / t : 0); } return best > 0.6; };
    if (hasWalls) for (const c of symbols) if (c.kind === 'car' && c.feat.Sm < 1.1 && againstWall(c.x0 / k, c.y0 / k, (c.x1 + 1) / k, (c.y1 + 1) / k)) c.kind = 'counter';
    // sparse line work in a car-sized area is usually wardrobe doors; drawn cars are denser, or full car length
    for (const c of symbols) if (c.kind === 'car' && c.feat.fill < 0.15 && (c.feat.Lm < 3.4 || c.feat.Lm > 5.4 || c.feat.fill < 0.04 || c.feat.Sm > 2.05)) c.kind = c.feat.Lm < 3.4 && c.feat.Sm < 1.3 ? 'wardrobe' : 'skip';
    p._sym = symbols.map((c) => Object.assign({ gx: ((c.x0 + c.x1) / 2 / k) | 0, gy: ((c.y0 + c.y1) / 2 / k) | 0, b: [c.x0, c.y0, c.x1, c.y1], kind: c.kind }, c.feat));
    const KINDS = DT.KINDS;
    const symGrid = [];
    for (const c of symbols) {
      if (c.kind === 'skip') continue;
      const K = KINDS[c.kind], gx0 = c.x0 / k, gy0 = c.y0 / k, gx1 = (c.x1 + 1) / k, gy1 = (c.y1 + 1) / k;
      const cx = (gx0 + gx1) / 2, cy = (gy0 + gy1) / 2;
      if (hasWalls && !p._leak && !interior[Math.min(gh - 1, Math.floor(cy)) * gw + Math.min(gw - 1, Math.floor(cx))]) continue; // outside the building (steps, landscaping, legend)
      const catId = catOf(K.cat) ? K.cat : catOf('furniture') ? 'furniture' : 'unclassified';
      const o2 = mk(catId, {
        type: 'box', kind: c.kind, x: wx(cx), z: wz(cy), w: (gx1 - gx0) * cellM, d: (gy1 - gy0) * cellM,
        h: c.kind === 'stairs' ? wallH : K.h, prov: { fp: 'plan', h: 'estimated' }, basis: 'plan-symbol', conf: c.kind === 'furniture' || c.kind === 'fixture' || c.kind === 'sink' ? 0.35 : 0.55,
        section: sectionAt(cx, cy),
      });
      counters['k_' + c.kind] = (counters['k_' + c.kind] || 0) + 1;
      o2.name = K.name + ' ' + DT.pad(counters['k_' + c.kind], 2);
      symGrid.push({ x0: gx0, y0: gy0, x1: gx1, y1: gy1 });
    }

    /* rendered plans: furniture is drawn as shaded pictures, so find areas whose colour differs from the room's floor */
    if (o._rendered && hasWalls) {
      const taken = new Uint8Array(gw * gh);
      for (let c = 0; c < gw * gh; c++) if (wallMask[c] || sealed[c]) taken[c] = 1;
      symGrid.forEach((r) => { for (let y = Math.floor(r.y0); y < Math.ceil(r.y1); y++) for (let x = Math.floor(r.x0); x < Math.ceil(r.x1); x++) if (x >= 0 && y >= 0 && x < gw && y < gh) taken[y * gw + x] = 1; });
      const fgn = new Uint8Array(gw * gh);
      const roomCells = components(roomMask, gw, gh, false).filter((c) => c.area >= 20);
      for (const rm of roomCells) {
        const med = (arr) => { const v = rm.cells.map((c) => arr[c]).sort((a, b) => a - b); return v[v.length >> 1]; };
        const fr = med(mr), fg = med(mg), fb = med(mb), dist = (c) => Math.abs(mr[c] - fr) + Math.abs(mg[c] - fg) + Math.abs(mb[c] - fb);
        const ds = rm.cells.map(dist).sort((a, b) => a - b), T = Math.max(48, ds[Math.floor(ds.length * 0.5)] * 3.5);
        for (const c of rm.cells) if (!taken[c] && dist(c) > T) fgn[c] = 1;
      }
      for (const c of components(fgn, gw, gh, true)) {
        const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1, Lm = Math.max(bw, bh) * cellM, Sm = Math.min(bw, bh) * cellM, fill = c.area / (bw * bh);
        if (c.area * cellM * cellM < 0.1 || Sm < 0.22 || Lm > 5.5 || fill < 0.35) continue;
        // text labels: short, wide, made of many dark strokes
        let dk = 0, tot = 0, sl = 0, ss = 0;
        for (let y = c.y0 * k; y < Math.min(H, (c.y1 + 1) * k); y++) for (let x = c.x0 * k; x < Math.min(W, (c.x1 + 1) * k); x++) { const i = y * W + x; tot++; dk += darkPx[i]; sl += lum[i]; ss += sat[i]; }
        const dr = dk / Math.max(1, tot), ml = sl / Math.max(1, tot), ms = ss / Math.max(1, tot);
        if (Sm < 0.55 && Lm / Sm > 1.8 && dr > 0.06) continue;
        let kind = kindOf({ Lm, Sm, ar: Lm / Sm, fill: Math.max(0.2, fill * 0.4), lines: 0, swing: 0, pieces: 1 });
        if (kind === 'sofa' && ml > 0.8 && ms < 0.1 && Sm < 1.0) { // white tub-shaped item: a bathtub only if a toilet or basin is near
          const near = p.objects.some((q) => (q.kind === 'toilet' || q.kind === 'sink') && Math.abs(q.x - wx((c.x0 + c.x1 + 1) / 2)) < 3 && Math.abs(q.z - wz((c.y0 + c.y1 + 1) / 2)) < 3); if (near) kind = 'bathtub'; }
        if (kind === 'skip') continue;
        if (kind === 'bed' && ms > 0.3 && ml < 0.6) kind = 'table'; // wooden top, not bedding
        if ((kind === 'table' || kind === 'furniture') && ml > 0.78 && ms < 0.12 && Lm < 1.0) kind = 'toilet';
        if (kind === 'car' && Sm < 1.6 && againstWall(c.x0, c.y0, c.x1 + 1, c.y1 + 1)) kind = 'counter';
        if (kind === 'car' && Lm < 3.6) kind = 'bed';
        const K = KINDS[kind] || KINDS.furniture, gx0 = c.x0, gy0 = c.y0, gx1 = c.x1 + 1, gy1 = c.y1 + 1, cx = (gx0 + gx1) / 2, cy = (gy0 + gy1) / 2;
        const catId = catOf(K.cat) ? K.cat : catOf('furniture') ? 'furniture' : 'unclassified';
        const o2 = mk(catId, { type: 'box', kind, x: wx(cx), z: wz(cy), w: (gx1 - gx0) * cellM, d: (gy1 - gy0) * cellM, h: kind === 'stairs' ? wallH : K.h, prov: { fp: 'plan', h: 'estimated' }, basis: 'plan-region', conf: 0.4, section: sectionAt(cx, cy) });
        counters['k_' + kind] = (counters['k_' + kind] || 0) + 1; o2.name = K.name + ' ' + DT.pad(counters['k_' + kind], 2);
        symGrid.push({ x0: gx0, y0: gy0, x1: gx1, y1: gy1 });
      }
    }

    // garage doors: wide outside openings of a room with a car in it
    if (env.code !== 'WH' && env.code !== 'FC') {
      const cellOf = (q) => Math.max(0, Math.min(gh - 1, Math.floor(q.z / cellM + gh / 2))) * gw + Math.max(0, Math.min(gw - 1, Math.floor(q.x / cellM + gw / 2)));
      const garages = new Set(p.objects.filter((q) => q.kind === 'car').map((q) => roomOfCell[cellOf(q)]).filter((r) => r >= 0));
      if (garages.size) p.objects.forEach((q) => {
        if (q.type !== 'opening' || !q.exterior || q.ow < 1.35) return;
        const off = Math.min(q.w, q.d) / 2 + 3 * cellM, a = q.axis === 'h' ? [{ x: q.x, z: q.z - off }, { x: q.x, z: q.z + off }] : [{ x: q.x - off, z: q.z }, { x: q.x + off, z: q.z }];
        if (a.some((t) => garages.has(roomOfCell[cellOf(t)]))) { q.sub = 'dock'; q.h = Math.min(wallH, 2.4); q.name = 'Garage door ' + q.name.split(' ').pop(); }
      });
    }

    /* objects outside the building footprint (title blocks, dimension boxes, notes) are ignored */
    const inside = (cx, cy) => !hasWalls || (cx >= wb.x0 - 2 && cx <= wb.x1 + 3 && cy >= wb.y0 - 2 && cy <= wb.y1 + 3);

    /* outlined shapes -> unclassified objects; rows of near-identical shapes (stair treads, grids) become one object */
    {
      const hs = holes.filter((h) => !h.skip), par = hs.map((_, i) => i);
      const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
      for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) {
        const a = hs[i], b = hs[j];
        if (Math.abs((a.x1 - a.x0) - (b.x1 - b.x0)) > 1 || Math.abs((a.y1 - a.y0) - (b.y1 - b.y0)) > 1) continue;
        const gx = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1) - 1), gy = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1) - 1);
        if (gx <= 3 && gy <= 3) par[find(i)] = find(j);
      }
      const groups = {};
      hs.forEach((h, i) => { (groups[find(i)] = groups[find(i)] || []).push(h); });
      Object.keys(groups).forEach((k) => {
        const gr = groups[k], pattern = gr.length >= 4;
        const items = pattern ? [{ x0: Math.min.apply(null, gr.map((h) => h.x0)), x1: Math.max.apply(null, gr.map((h) => h.x1)), y0: Math.min.apply(null, gr.map((h) => h.y0)), y1: Math.max.apply(null, gr.map((h) => h.y1)), pattern: true }] : gr;
        items.forEach((c) => {
          const cx = (c.x0 + c.x1 + 1) / 2, cy = (c.y0 + c.y1 + 1) / 2, cat = catOf('unclassified');
          if (!inside(cx, cy) || isText(c.x0 * k, c.y0 * k, (c.x1 + 1) * k, (c.y1 + 1) * k) || (useCore && !interior[Math.min(gh - 1, Math.floor(cy)) * gw + Math.min(gw - 1, Math.floor(cx))]) || symGrid.some((r) => cx >= r.x0 - 1 && cx <= r.x1 + 1 && cy >= r.y0 - 1 && cy <= r.y1 + 1)) return;
          if (useCore) { // floor tiles, or marks spread over several rooms, are not one object
            let nw = 0, n = 0; for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) { n++; nw += wallMask[y * gw + x]; }
            if (nw > 0.03 * n || Math.min(c.x1 - c.x0, c.y1 - c.y0) * cellM > 1.9) return;
          }
          const o2 = mk('unclassified', {
            type: 'box', x: wx(cx), z: wz(cy), w: (c.x1 - c.x0 + 2) * cellM, d: (c.y1 - c.y0 + 2) * cellM, h: c.pattern ? 0.3 : o.env === 'house' ? Math.min(cat.h, 0.9) : cat.h,
            prov: { fp: 'plan', h: 'estimated' }, basis: c.pattern ? 'plan-pattern' : 'plan-outline', conf: 0.4, section: sectionAt(cx, cy),
          });
          if (c.pattern) o2.name = 'Repeating pattern ' + DT.pad(counters.unclassified, 2);
        });
      });
    }

    /* colour-coded regions -> objects */
    const total = gw * gh;
    for (let ci = 1; ci <= 7; ci++) {
      const mask = new Uint8Array(total);
      let any = false;
      for (let i = 0; i < total; i++) if (cls[i] === ci) { mask[i] = 1; any = true; }
      if (!any) continue;
      const hn = HUES[ci - 1];
      const cat = p.cats.find((c) => c.hue === hn) || catOf('unclassified');
      for (const r of rectsFromMask(mask, gw, gh, 2, 1)) {
        const bw = r.x1 - r.x0 + 1, bh = r.y1 - r.y0 + 1;
        if (bw * bh < 4 || Math.min(bw, bh) < 2) continue;
        if (bw * bh > (hn === 'grey' ? 0.12 : 0.4) * total) continue;
        const cx = (r.x0 + r.x1 + 1) / 2, cy = (r.y0 + r.y1 + 1) / 2;
        if (!inside(cx, cy)) continue;
        mk(cat.id, {
          type: cat.zone ? 'zone' : 'box', x: wx(cx), z: wz(cy), w: bw * cellM, d: bh * cellM, h: cat.h,
          prov: { fp: 'plan', h: 'estimated' }, basis: 'plan-colour:' + hn, conf: hn === 'grey' ? 0.5 : 0.7, section: sectionAt(cx, cy),
        });
      }
    }
    for (const c of blobs) {
      const cx = (c.x0 + c.x1 + 1) / 2, cy = (c.y0 + c.y1 + 1) / 2, cat = catOf('unclassified');
      if (!inside(cx, cy)) continue;
      mk('unclassified', {
        type: 'box', x: wx(cx), z: wz(cy), w: (c.x1 - c.x0 + 1) * cellM, d: (c.y1 - c.y0 + 1) * cellM, h: cat.h,
        prov: { fp: 'plan', h: 'estimated' }, basis: 'plan-solid', conf: 0.4, section: sectionAt(cx, cy),
      });
    }

    /* spawn = centroid of the biggest room */
    const big = p.rooms.slice().sort((a, b) => b.area - a.area)[0];
    p.spawn = big ? { x: big.cx, z: big.cz } : { x: 0, z: 0 };
    // move to the most open floor spot (farthest from walls and furniture) and face the longest free view
    {
      const occ = new Uint8Array(gw * gh), dist = new Int32Array(gw * gh).fill(-1), q = [];
      for (const o of p.objects) {
        if (o.type === 'opening' || o.type === 'zone') continue;
        const x0 = Math.floor((o.x - o.w / 2) / cellM + gw / 2), x1 = Math.ceil((o.x + o.w / 2) / cellM + gw / 2), y0 = Math.floor((o.z - o.d / 2) / cellM + gh / 2), y1 = Math.ceil((o.z + o.d / 2) / cellM + gh / 2);
        for (let y = Math.max(0, y0); y < Math.min(gh, y1); y++) for (let x = Math.max(0, x0); x < Math.min(gw, x1); x++) occ[y * gw + x] = 1;
      }
      for (let i = 0; i < gw * gh; i++) { const x = i % gw, y = (i - x) / gw; if (occ[i] || !interior[i] || x === 0 || y === 0 || x === gw - 1 || y === gh - 1) { dist[i] = 0; q.push(i); } }
      for (let h = 0; h < q.length; h++) {
        const c = q[h], x = c % gw, y = (c - x) / gw;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue; const j = yy * gw + xx; if (dist[j] < 0) { dist[j] = dist[c] + 1; q.push(j); } }
      }
      let bi = -1, bd = 0;
      for (let i = 0; i < gw * gh; i++) if (dist[i] > bd) { bd = dist[i]; bi = i; }
      if (bi >= 0 && bd * cellM >= 0.4) {
        const sx = bi % gw, sy = (bi - sx) / gw;
        let best = 0, yaw = 0;
        for (let a = 0; a < 16; a++) {
          const ang = a / 16 * Math.PI * 2, ux = Math.cos(ang), uz = Math.sin(ang);
          let t = 0; while (t < 400) { const x = Math.round(sx + ux * t), y = Math.round(sy + uz * t); if (x < 0 || y < 0 || x >= gw || y >= gh || dist[y * gw + x] === 0) break; t++; }
          if (t > best) { best = t; yaw = Math.atan2(-ux, -uz); }
        }
        p.spawn = { x: wx(sx + 0.5), z: wz(sy + 0.5), yaw };
      }
    }

    p.assumptions = [
      (o._scaleFrom === 'doors' ? 'Scale was estimated from ' + o._doorCount + ' door swings on the drawing (doors taken as about 0.85 m wide): the image is about ' + widthM + ' m across. Enter the real width on the upload page for exact dimensions.' : userScale ? 'Scale: you supplied an image width of ' + widthM + ' m, so footprints are scaled from that value (still not a surveyed measurement).'
        : 'Scale is assumed: the image width is taken as ' + widthM + ' m (cells ≈ ' + Math.round(cellM * 100) + ' cm). Enter the real width on the upload page to correct every dimension.'),
      'Wall and ceiling height are assumed to be ' + wallH + ' m — a plan has no height information.',
      'Object heights come from category defaults, not measurement.',
      'Outlined shapes (closed rectangles) are listed as unclassified objects; coloured fills are categorised by colour. Categories are inferred from fill colour on the plan (e.g. blue → ' + (p.cats.find((c) => c.hue === 'blue') || { name: 'Unclassified objects' }).name + '); the system does not visually recognise what an object is. Rename or recategorise anything that is wrong.',
      'Doors, windows and dock doors are inferred from gaps in wall lines; sill and head heights are standard assumptions.',
      'Textures and lighting are procedural, not taken from the image.',
    ];
    (o._notes || []).forEach((n) => p.assumptions.push(n));
    if (p._leak) p.assumptions.push('The outer wall outline is not closed, so the whole wall bounding box was used as floor and room detection is approximate.');
    if (wallStyle === 'double') p.assumptions.push('Walls are drawn as pairs of thin lines or hatching; the space between the lines was filled to find them.');
    if (wallStyle === 'thin') p.assumptions.push('Walls are drawn as single thin lines; long straight lines were taken as walls, so very long furniture edges may be mistaken for walls.');
    if (useCore) p.assumptions.push('This looks like a technical drawing, so only long, heavy strokes were treated as walls. Thin-line drawings inside the building (beds, cars, sofas, tables, stairs, fixtures) were recognised from their size and shape only; names are best guesses, so rename anything that is wrong.');
    if (inverted) p.assumptions.push('Light-on-dark (blueprint style) input was detected and inverted before analysis.');
    if (!hasWalls) p.assumptions.push('No wall lines were found; the entire image area is treated as floor.');
    p.report = {
      walls: walls.length, openings: openings.length, rooms: p.rooms.length,
      objects: p.objects.filter((q) => q.type === 'box' || q.type === 'zone').length, inverted, darkThr: Math.round(darkThr * 100) / 100,
    };
    return p;
  }

  /* ---------- single photograph -> estimated shell ---------- */
  /* ---------- angled 3D views and building drawings (not top-down plans) ---------- */
  function orientStats(img) {
    const d = img.data, W0 = img.width, H0 = img.height, st = Math.max(1, Math.round(Math.max(W0, H0) / 500)), W = Math.ceil(W0 / st), H = Math.ceil(H0 / st), gr = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (Math.min(H0 - 1, y * st) * W0 + Math.min(W0 - 1, x * st)) * 4; gr[y * W + x] = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255; }
    const hist = new Float64Array(180); let tot = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x, gx = (gr[i - W + 1] + 2 * gr[i + 1] + gr[i + W + 1]) - (gr[i - W - 1] + 2 * gr[i - 1] + gr[i + W - 1]), gy = (gr[i + W - 1] + 2 * gr[i + W] + gr[i + W + 1]) - (gr[i - W - 1] + 2 * gr[i - W] + gr[i - W + 1]);
      const m = Math.hypot(gx, gy); if (m < 0.25) continue;
      hist[Math.round(Math.atan2(gy, gx) * 180 / Math.PI + 450) % 180] += m; tot += m;
    }
    tot = tot || 1;
    const near = (a, c, w) => { const dd = Math.abs(((a - c) % 180 + 180) % 180); return Math.min(dd, 180 - dd) <= w; };
    const sm = new Float64Array(180); for (let a = 0; a < 180; a++) for (let q = -2; q <= 2; q++) sm[a] += hist[(a + q + 180) % 180];
    let axis = 0, vert = 0; for (let a = 0; a < 180; a++) { if (near(a, 0, 3) || near(a, 90, 3)) axis += hist[a]; if (near(a, 90, 3)) vert += hist[a]; }
    const peaks = []; for (let a = 0; a < 180; a++) { if (near(a, 0, 6) || near(a, 90, 6)) continue; if (sm[a] >= sm[(a + 1) % 180] && sm[a] > sm[(a + 179) % 180]) peaks.push([a, sm[a] / tot]); }
    peaks.sort((x, y) => y[1] - x[1]);
    const dirs = []; for (const pk of peaks) if (!dirs.some((q) => near(pk[0], q[0], 12))) dirs.push(pk);
    let hor = 0, obl = 0; for (let a = 0; a < 180; a++) { if (near(a, 0, 3)) hor += hist[a]; else if (dirs.slice(0, 2).some((q) => near(a, q[0], 4))) obl += hist[a]; }
    return { axis: axis / tot, vert: vert / tot, hor: hor / tot, obl: obl / tot, dirs: dirs.slice(0, 3), total: tot };
  }

  /* unskew an angled view onto its ground plane and read the main lines: boundary, inner walls, trusses, doors */
  function readRectified(img, os, inkTest) {
    const W = img.width, H = img.height, d = img.data;
    const th1 = os.dirs[0][0], th2 = os.dirs[1] ? os.dirs[1][0] : 0;
    const U = (t) => [Math.cos(t * Math.PI / 180), Math.sin(t * Math.PI / 180)], u1 = U(th1), u2 = U(th2), n1 = [-u1[1], u1[0]], n2 = [-u2[1], u2[0]];
    const v1 = [], v2 = [];
    for (let y = Math.floor(H * 0.01); y < H * 0.99; y += 2) for (let x = Math.floor(W * 0.01); x < W * 0.99; x += 2) if (inkTest((y * W + x) * 4)) { v1.push(x * n1[0] + y * n1[1]); v2.push(x * n2[0] + y * n2[1]); }
    if (v1.length < 200) return null;
    v1.sort((a, b) => a - b); v2.sort((a, b) => a - b);
    const q = (v, f) => v[Math.floor(v.length * f)];
    const a0 = q(v1, 0.002), a1 = q(v1, 0.998), b0 = q(v2, 0.002), b1 = q(v2, 0.998);
    const det = n1[0] * n2[1] - n1[1] * n2[0]; if (Math.abs(det) < 0.2) return null;
    const X = (a, b) => [(a * n2[1] - n1[1] * b) / det, (n1[0] * b - a * n2[0]) / det];
    const C0 = X(a0, b0), C1 = X(a0, b1), C3 = X(a1, b0); // x axis runs along u2... from C0 to C1, y axis from C0 to C3
    const RW = 700, RH = 700, R = new Float32Array(RW * RH);
    for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) {
      const u = x / (RW - 1), v = y / (RH - 1), px = Math.round(C0[0] + u * (C1[0] - C0[0]) + v * (C3[0] - C0[0])), py = Math.round(C0[1] + u * (C1[1] - C0[1]) + v * (C3[1] - C0[1]));
      R[y * RW + x] = px < 0 || py < 0 || px >= W || py >= H ? 0 : inkTest((py * W + px) * 4) ? 1 : 0;
    }
    // straight lines within a few degrees of the two ground axes (Hough)
    const angs = []; for (let a = -6; a <= 6; a += 1.5) { angs.push({ t: a * Math.PI / 180, h: true }); angs.push({ t: (90 + a) * Math.PI / 180, h: false }); }
    const Rmax = Math.ceil(Math.hypot(RW, RH)), res = 2, nr = Math.ceil(2 * Rmax / res), cs = angs.map((g2) => [Math.cos(g2.t + Math.PI / 2), Math.sin(g2.t + Math.PI / 2)]), acc = angs.map(() => new Uint32Array(nr));
    for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) if (R[y * RW + x]) for (let k2 = 0; k2 < angs.length; k2++) acc[k2][Math.floor((x * cs[k2][0] + y * cs[k2][1] + Rmax) / res)]++;
    const cand = [];
    for (let k2 = 0; k2 < angs.length; k2++) for (let i = 1; i < nr - 1; i++) { const v = acc[k2][i]; if (v >= 0.3 * RW && v >= acc[k2][i - 1] && v >= acc[k2][i + 1]) cand.push({ k: k2, r: i * res - Rmax + res / 2, sc: v / RW, h: angs[k2].h }); }
    cand.sort((a, b) => b.sc - a.sc);
    const lines = [];
    for (const c of cand) {
      if (lines.length > 80) break;
      const g2 = angs[c.k], dx = Math.cos(g2.t), dy = Math.sin(g2.t), n = cs[c.k], p0 = [n[0] * c.r, n[1] * c.r];
      let best = [0, -1], cur = null, gap = 0;
      for (let s2 = -Rmax; s2 <= Rmax; s2++) {
        const x = Math.round(p0[0] + dx * s2), y = Math.round(p0[1] + dy * s2); if (x < 0 || y < 0 || x >= RW || y >= RH) continue;
        let on = 0; for (let o2 = -2; o2 <= 2 && !on; o2++) { const xx = x + Math.round(n[0] * o2), yy = y + Math.round(n[1] * o2); if (xx >= 0 && yy >= 0 && xx < RW && yy < RH && R[yy * RW + xx]) on = 1; }
        if (on) { if (!cur) cur = [s2, s2]; cur[1] = s2; gap = 0; } else if (cur && ++gap > RW * 0.03) { if (cur[1] - cur[0] > best[1] - best[0]) best = cur; cur = null; gap = 0; }
      }
      if (cur && cur[1] - cur[0] > best[1] - best[0]) best = cur;
      const A = [p0[0] + dx * best[0], p0[1] + dy * best[0]], B = [p0[0] + dx * best[1], p0[1] + dy * best[1]], len = (best[1] - best[0]) / RW;
      if (len < 0.25) continue;
      const pos = c.h ? (A[1] + B[1]) / 2 / RH : (A[0] + B[0]) / 2 / RW, s0 = c.h ? Math.min(A[0], B[0]) / RW : Math.min(A[1], B[1]) / RH, s1 = c.h ? Math.max(A[0], B[0]) / RW : Math.max(A[1], B[1]) / RH;
      if (lines.some((l) => l.h === c.h && Math.abs(l.pos - pos) < 0.012)) continue;
      lines.push({ h: c.h, pos, s0, s1, w: c.sc * len });
    }
    // group lines into bands (a wall drawn with several parallel strokes, hatching, a truss)
    const bands = { h: [], v: [] };
    for (const key of ['h', 'v']) {
      const ls = lines.filter((l) => l.h === (key === 'h')).sort((a, b) => a.pos - b.pos);
      for (const l of ls) { const last = bands[key][bands[key].length - 1]; if (last && l.pos - last.p1 < 0.042 && l.pos - last.p0 < 0.05) { last.p1 = l.pos; last.w += l.w; last.s0 = Math.min(last.s0, l.s0); last.s1 = Math.max(last.s1, l.s1); last.n++; } else bands[key].push({ p0: l.pos, p1: l.pos, w: l.w, s0: l.s0, s1: l.s1, n: 1 }); }
      bands[key].forEach((b) => { b.pos = (b.p0 + b.p1) / 2; });
    }
    // doors: compact dark blocks lying along the outline
    const doors = [];
    { const seen = new Uint8Array(RW * RH), dk = (i) => { const u = (i % RW) / (RW - 1), v = Math.floor(i / RW) / (RH - 1); const px = Math.round(C0[0] + u * (C1[0] - C0[0]) + v * (C3[0] - C0[0])), py = Math.round(C0[1] + u * (C1[1] - C0[1]) + v * (C3[1] - C0[1])); if (px < 0 || py < 0 || px >= W || py >= H) return 0; const j = (py * W + px) * 4; return (d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114) < 75 ? 1 : 0; };
      const dmask = new Uint8Array(RW * RH); for (let i = 0; i < RW * RH; i += 1) dmask[i] = dk(i);
      for (const c of components(dmask, RW, RH, true)) {
        const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1, L2 = Math.max(bw, bh), S2 = Math.min(bw, bh);
        if (L2 < RW * 0.035 || L2 > RW * 0.2 || c.area / (bw * bh) < 0.3 || L2 / S2 < 1.6) continue;
        const cx = (c.x0 + c.x1) / 2 / RW, cy = (c.y0 + c.y1) / 2 / RH, along = bw >= bh;
        const dist = along ? Math.min(cy, 1 - cy) : Math.min(cx, 1 - cx); if (dist > 0.16) continue;
        doors.push(along ? { side: cy < 0.5 ? 'top' : 'bottom', pos: cx, w: bw / RW } : { side: cx < 0.5 ? 'left' : 'right', pos: cy, w: bh / RH });
      }
    }
    if (typeof DT_DEBUG !== "undefined") console.log("rect", JSON.stringify(bands), JSON.stringify(doors));
    return { bands, doors, lines };
  }

  function perspectiveToModel(img, o, os) {
    const W = img.width, H = img.height, d = img.data;
    // building silhouette: ink that differs from the paper/background colour
    const bins = new Map(); for (let i = 0; i < W * H * 4; i += 16) { const k2 = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4); bins.set(k2, (bins.get(k2) || 0) + 1); }
    let bk = 0, bv = 0; bins.forEach((v, k2) => { if (v > bv) { bv = v; bk = k2; } });
    const br = ((bk >> 8) & 15) * 16 + 8, bgc = ((bk >> 4) & 15) * 16 + 8, bb = (bk & 15) * 16 + 8;
    const pts = [], st = Math.max(1, Math.round(Math.max(W, H) / 400));
    for (let y = 0; y < H; y += st) for (let x = 0; x < W; x += st) { const i = (y * W + x) * 4; if (Math.abs(d[i] - br) + Math.abs(d[i + 1] - bgc) + Math.abs(d[i + 2] - bb) > 90) pts.push([x, y]); }
    // ignore a thin frame/border at the very edge of the image
    const inner = pts.filter((q) => q[0] > W * 0.01 && q[0] < W * 0.99 && q[1] > H * 0.01 && q[1] < H * 0.99);
    // convex hull (monotone chain)
    const P = inner.length > 20 ? inner : [[W * 0.2, H * 0.2], [W * 0.8, H * 0.2], [W * 0.8, H * 0.8], [W * 0.2, H * 0.8]];
    P.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (O, A, B) => (A[0] - O[0]) * (B[1] - O[1]) - (A[1] - O[1]) * (B[0] - O[0]);
    const lo = [], up = []; for (const q of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = P.length - 1; i >= 0; i--) { const q = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    const hull = lo.slice(0, -1).concat(up.slice(0, -1));
    const ext = (n) => { let mn = 1e9, mx = -1e9; for (const q of hull) { const v = q[0] * n[0] + q[1] * n[1]; if (v < mn) mn = v; if (v > mx) mx = v; } return mx - mn; };
    // two ground directions from the dominant slanted edges; vertical is straight up in the image
    const th1 = os.dirs[0] ? os.dirs[0][0] : 25, th2 = os.dirs[1] ? os.dirs[1][0] : 0;
    const U = (t) => [Math.cos(t * Math.PI / 180), Math.sin(t * Math.PI / 180)], u1 = U(th1), u2 = U(th2), v = [0, -1];
    const nrm = (u) => [-u[1], u[0]], n1 = nrm(u1), n2 = nrm(u2), n3 = [1, 0];
    const dot = (a, b) => Math.abs(a[0] * b[0] + a[1] * b[1]);
    // silhouette extents of an a x b x h box:  E1 = b|u2.n1| + h|v.n1|,  E2 = a|u1.n2| + h|v.n2|,  E3 = a|u1.n3| + b|u2.n3|
    const E1 = ext(n1), E2 = ext(n2), E3 = ext(n3);
    const M = [[0, dot(u2, n1), dot(v, n1)], [dot(u1, n2), 0, dot(v, n2)], [dot(u1, n3), dot(u2, n3), 0]], Y = [E1, E2, E3];
    const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det3(M); let a = 1, b = 0.6, h = 0.15;
    if (Math.abs(D) > 1e-6) { const col = (j) => M.map((r, i) => r.map((x, k) => (k === j ? Y[i] : x))); a = det3(col(0)) / D; b = det3(col(1)) / D; h = det3(col(2)) / D; }
    if (!(a > 0) || !(b > 0)) { a = Math.max(E2, E3) ; b = Math.min(E1, E3) * 0.6; }
    h = Math.max(0, h);
    const L0 = Math.max(a, b), S0 = Math.max(0.15 * L0, Math.min(a, b)), hr = os.vert < 0.08 ? 0 : h / L0; // almost no vertical edges: seen from high above, height cannot be measured
    // dense line work inside the outline (frames, trusses, racking) suggests an industrial building
    let inkIn = 0; { let area = 0; for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) area += (hull[j][0] + hull[i][0]) * (hull[j][1] - hull[i][1]); area = Math.abs(area / 2) / (st * st); inkIn = inner.length / Math.max(1, area); }
    // what kind of building: long and low = shed / warehouse; compact = house
    let envId = o.env && o.env !== 'auto' ? o.env : (inkIn > 0.12 || (hr && hr < 0.2 && L0 / S0 > 1.3) || (!hr && L0 / S0 > 1.6) ? 'warehouse' : 'house');
    if (typeof DT_DEBUG !== 'undefined') console.log('view3d', { a, b, h, hr, inkIn, ratio: L0 / S0 });
    const env = DT.ENVS[envId] || DT.ENVS.generic, shed = envId === 'warehouse' || envId === 'factory';
    const Lm = o.widthM || (shed ? 60 : envId === 'house' ? 12 : 20), Sm2 = Math.round(Lm * (S0 / L0) * 10) / 10;
    const wallH = o.wallH || (shed ? (hr ? Math.max(6, Math.min(12, Math.round(hr * Lm * 2) / 2)) : 8) : 2.8);
    const cellM = 0.25, gw = Math.ceil(Lm / cellM) + 16, gh = Math.ceil(Sm2 / cellM) + 16;
    const p = {
      kind: 'floorplan', env: envId, wallH, grid: { gw, gh, cellM }, widthM: gw * cellM, scaleSource: o.widthM ? 'user' : 'assumed', from3d: true,
      cats: DT.newCats(envId), objects: [], rooms: [], floor: [[8, 8, gw - 9, gh - 9]], views: [], _seq: 0,
    };
    const counters = {};
    const mk = (catId, f) => { const cat = p.cats.find((c) => c.id === catId) || p.cats.find((c) => c.id === 'unclassified'); counters[cat.id] = (counters[cat.id] || 0) + 1; const id = p._seq++; const ob = Object.assign({ id, uid: env.code + '-' + cat.id.slice(0, 3).toUpperCase() + '-' + DT.pad(id + 1), name: cat.single + ' ' + DT.pad(counters[cat.id], 2), catId: cat.id, y0: 0, verified: false, section: 'Main space', prov: { fp: 'estimated', h: 'estimated' }, conf: 0.3 }, f); p.objects.push(ob); return ob; };
    const x0 = -Lm / 2, x1 = Lm / 2, z0 = -Sm2 / 2, z1 = Sm2 / 2, t = shed ? 0.3 : 0.22;
    // read the picture itself: inner walls, trusses and doors on the unskewed ground plane
    let feat = null;
    try {
      // heavy strokes carry the structure; pick the darkest ~6% of the picture as ink
      const hist = new Uint32Array(256); let nn = 0; for (let i = 0; i < W * H * 4; i += 8) { hist[(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0]++; nn++; }
      let acc2 = 0, thr = 60; for (let v2 = 0; v2 < 256; v2++) { acc2 += hist[v2]; if (acc2 > nn * 0.06) { thr = Math.max(40, Math.min(140, v2)); break; } }
      feat = readRectified(img, os, (i) => (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) < thr);
    } catch (er) { feat = null; }
    // the long side of the building runs along the picture's second ground axis when b (along u2) is the longer one
    const longX = a >= b; // rectified x runs along u1 (the side of length a)
    const toXZ = (rx, ry) => longX ? [x0 + rx * Lm, z0 + ry * Sm2] : [x0 + ry * Lm, z0 + rx * Sm2];
    let innerWalls = [], trussSet = null, picDoors = [];
    if (feat) {
      let maxW = 0; for (const key of ['h', 'v']) feat.bands[key].forEach((bd) => { if (bd.pos > 0.07 && bd.pos < 0.93) maxW = Math.max(maxW, bd.w); });
      for (const key of ['h', 'v']) {
        const inner = feat.bands[key].filter((bd) => bd.pos > 0.07 && bd.pos < 0.93 && bd.s1 - bd.s0 > 0.25);
        const mo = Math.max(0, ...inner.map((bd) => bd.w)), isStrong = (bd) => bd.w >= 0.45 * mo && bd.w >= 0.22 * maxW && bd.s1 - bd.s0 > 0.4;
        let strong = inner.filter(isStrong); const rest = inner.filter((bd) => !isStrong(bd));
        // neighbouring heavy bands are one thick wall drawn with several strokes
        strong.sort((x, y) => x.pos - y.pos); const merged = [];
        for (const bd of strong) { const m2 = merged[merged.length - 1]; if (m2 && bd.pos - m2.pos < 0.1) { m2.pos = (m2.pos * m2.w + bd.pos * bd.w) / (m2.w + bd.w); m2.w += bd.w; m2.s0 = Math.min(m2.s0, bd.s0); m2.s1 = Math.max(m2.s1, bd.s1); } else merged.push(Object.assign({}, bd)); }
        strong = merged;
        const sp = rest.map((bd) => bd.pos), gaps = sp.slice(1).map((v, i) => v - sp[i]), mg = gaps.reduce((x, y) => x + y, 0) / Math.max(1, gaps.length);
        const cv = gaps.length ? Math.sqrt(gaps.reduce((x, y) => x + (y - mg) * (y - mg), 0) / gaps.length) / mg : 9;
        if (typeof DT_DEBUG !== "undefined") console.log("bands", key, JSON.stringify(inner.map((bd) => [+bd.pos.toFixed(3), +bd.w.toFixed(2), +(bd.s1 - bd.s0).toFixed(2)])), "maxW", maxW.toFixed(2), "cv", cv.toFixed(2));
        if (rest.length >= 4 && cv < 0.5 && (!trussSet || rest.length > trussSet.pos.length)) trussSet = { key, pos: sp, s0: Math.min.apply(null, rest.map((bd) => bd.s0)), s1: Math.max.apply(null, rest.map((bd) => bd.s1)) };
        strong.sort((x, y) => y.w - x.w).slice(0, 3).forEach((bd) => innerWalls.push({ key, pos: bd.pos, s0: Math.max(0, bd.s0), s1: Math.min(1, bd.s1), w: bd.w }));
      }
      picDoors = feat.doors;
      if (inkIn < 0.12) { innerWalls = []; trussSet = shed ? trussSet : null; } // outside views only show roofs and facades, not interior walls
    }
    // openings along each side, then walls between them
    const sides = [
      { axis: 'h', z: z0, a0: x0, a1: x1, long: true }, { axis: 'h', z: z1, a0: x0, a1: x1, long: true },
      { axis: 'v', x: x0, a0: z0, a1: z1, long: false }, { axis: 'v', x: x1, a0: z0, a1: z1, long: false },
    ];
    const bay = shed ? Math.max(5, Math.min(9, Lm / Math.max(1, Math.round(Lm / 7)))) : 3;
    for (const sd of sides) {
      const len = sd.a1 - sd.a0, ops = [];
      const sideName = (() => { // which side of the unskewed picture this is
        const mid = sd.axis === 'h' ? (sd.z === z0 ? 0 : 1) : (sd.x === x0 ? 0 : 1);
        if (longX) return sd.axis === 'h' ? (mid ? 'bottom' : 'top') : (mid ? 'right' : 'left');
        return sd.axis === 'h' ? (mid ? 'right' : 'left') : (mid ? 'bottom' : 'top');
      })();
      const fromPic = picDoors.filter((q) => q.side === sideName);
      if (fromPic.length) {
        fromPic.forEach((q) => { const c = sd.a0 + q.pos * len, w = Math.max(1, Math.min(6, q.w * len)); ops.push({ c, w, sub: w >= 2.2 && shed ? 'dock' : 'door' }); });
        // keep them apart
        ops.sort((p1, p2) => p1.c - p2.c); for (let i = ops.length - 1; i > 0; i--) if (ops[i].c - ops[i].w / 2 < ops[i - 1].c + ops[i - 1].w / 2 + 0.6) ops.splice(i, 1);
      } else if (shed && sd.long) { const nb = Math.round(len / bay); for (let i = 0; i < nb; i++) { const c = sd.a0 + (i + 0.5) * len / nb; ops.push({ c, w: Math.min(4, len / nb - 1.5), sub: i % 3 === 1 ? 'door' : 'dock' }); if (i % 3 === 1) ops[ops.length - 1].w = 1.0; } }
      else if (shed) { ops.push({ c: sd.a0 + len * 0.3, w: 1.0, sub: 'door' }); ops.push({ c: sd.a0 + len * 0.7, w: Math.min(5, len * 0.25), sub: 'dock' }); }
      else if (sd.long) { const n = Math.max(2, Math.floor(len / 3)); for (let i = 0; i < n; i++) { const c = sd.a0 + (i + 0.5) * len / n; ops.push({ c, w: sd.z === z1 && i === Math.floor(n / 2) ? 1.0 : 1.2, sub: sd.z === z1 && i === Math.floor(n / 2) ? 'door' : 'window' }); } }
      else { ops.push({ c: (sd.a0 + sd.a1) / 2, w: 1.2, sub: 'window' }); }
      ops.sort((p1, p2) => p1.c - p2.c);
      let cur = sd.a0;
      const wall = (s0, s1) => { if (s1 - s0 < 0.1) return; const mid = (s0 + s1) / 2, l = s1 - s0 + (s0 === sd.a0 || s1 === sd.a1 ? t : 0); mk('structure', { type: 'wall', axis: sd.axis, x: sd.axis === 'h' ? mid : sd.x, z: sd.axis === 'h' ? sd.z : mid, w: sd.axis === 'h' ? l : t, d: sd.axis === 'h' ? t : l, h: wallH, basis: 'template' }); };
      for (const op of ops) {
        wall(cur, op.c - op.w / 2); cur = op.c + op.w / 2;
        const q = mk('openings', { type: 'opening', sub: op.sub, axis: sd.axis, ow: op.w, x: sd.axis === 'h' ? op.c : sd.x, z: sd.axis === 'h' ? sd.z : op.c, w: sd.axis === 'h' ? op.w : t, d: sd.axis === 'h' ? t : op.w, h: op.sub === 'window' ? 1.2 : op.sub === 'dock' ? Math.min(wallH, 4.5) : 2.1, basis: 'template', exterior: true });
        q.name = ({ dock: 'Dock door ', door: 'Door ', window: 'Window ' })[op.sub] + DT.pad(counters.openings, 2);
      }
      wall(cur, sd.a1);
    }
    p.objects.forEach((q) => { if (q.type === 'wall') q.name = 'Wall ' + DT.pad(q.id + 1, 2); });
    // inner walls seen in the picture (e.g. between a tall hall and a lower strip of rooms), with wide openings so every part can be walked
    innerWalls.forEach((iw, wi) => {
      const along = (iw.key === 'h') === longX; // wall runs along the building's length
      const A = toXZ(iw.key === 'h' ? iw.s0 : iw.pos, iw.key === 'h' ? iw.pos : iw.s0), B = toXZ(iw.key === 'h' ? iw.s1 : iw.pos, iw.key === 'h' ? iw.pos : iw.s1);
      const axis = Math.abs(A[0] - B[0]) >= Math.abs(A[1] - B[1]) ? 'h' : 'v', fixed = axis === 'h' ? (A[1] + B[1]) / 2 : (A[0] + B[0]) / 2;
      let s0 = axis === 'h' ? Math.min(A[0], B[0]) : Math.min(A[1], B[1]), s1 = axis === 'h' ? Math.max(A[0], B[0]) : Math.max(A[1], B[1]);
      const lim0 = axis === 'h' ? x0 : z0, lim1 = axis === 'h' ? x1 : z1; if (s0 - lim0 < 2) s0 = lim0; if (lim1 - s1 < 2) s1 = lim1;
      const len = s1 - s0, nOpen = Math.max(1, Math.round(len / 15)), ow = shed ? 4 : 1;
      let cur = s0;
      for (let k3 = 0; k3 <= nOpen; k3++) {
        const c = k3 < nOpen ? s0 + (k3 + 0.5) * len / nOpen : s1 + 99, e = k3 < nOpen ? c - ow / 2 : s1;
        if (e - cur > 0.2) { const mid = (cur + e) / 2; mk('structure', { type: 'wall', axis, x: axis === 'h' ? mid : fixed, z: axis === 'h' ? fixed : mid, w: axis === 'h' ? e - cur : 0.25, d: axis === 'h' ? 0.25 : e - cur, h: wallH, basis: 'picture-line', name: 'Inner wall ' + (wi + 1) }); }
        if (k3 < nOpen) { const qo = mk('openings', { type: 'opening', sub: shed ? 'wide' : 'door', axis, ow, x: axis === 'h' ? c : fixed, z: axis === 'h' ? fixed : c, w: axis === 'h' ? ow : 0.25, d: axis === 'h' ? 0.25 : ow, h: Math.min(wallH, shed ? 4.5 : 2.1), basis: 'template' }); qo.name = 'Opening ' + DT.pad(counters.openings, 2); cur = c + ow / 2; }
      }
    });
    if (shed && trussSet) {
      // trusses where the picture shows them, columns at their ends
      trussSet.pos.forEach((tp, i) => {
        const A = toXZ(trussSet.key === 'h' ? trussSet.s0 : tp, trussSet.key === 'h' ? tp : trussSet.s0), B = toXZ(trussSet.key === 'h' ? trussSet.s1 : tp, trussSet.key === 'h' ? tp : trussSet.s1);
        const cx = (A[0] + B[0]) / 2, cz = (A[1] + B[1]) / 2, alongX = Math.abs(A[0] - B[0]) > Math.abs(A[1] - B[1]), span = Math.max(4, Math.hypot(A[0] - B[0], A[1] - B[1]));
        const dep = Math.min(2.2, span * 0.07 + 0.8);
        const tr = mk('structure', { type: 'box', kind: 'truss', x: cx, z: cz, w: alongX ? span : 0.3, d: alongX ? 0.3 : span, h: dep, y0: wallH - dep, basis: 'picture-line' }); tr.name = 'Roof truss ' + DT.pad(i + 1, 2);
        [A, B].forEach((E, j) => { const c = mk('structure', { type: 'box', kind: 'column', x: Math.max(x0 + 0.35, Math.min(x1 - 0.35, E[0])), z: Math.max(z0 + 0.35, Math.min(z1 - 0.35, E[1])), w: 0.35, d: 0.35, h: wallH, basis: 'picture-line' }); c.name = 'Column ' + DT.pad(i + 1, 2) + 'AB'[j]; });
      });
      const zs2 = trussSet.pos.length; if (zs2) { const A = toXZ(0, 0), span = Sm2; for (let zz = z0 + 1.5; zz < z1 - 1; zz += 3) { const bm = mk('structure', { type: 'box', kind: 'beam', x: 0, z: zz, w: Lm, d: 0.15, h: 0.2, y0: wallH - 0.2, basis: 'template' }); bm.name = 'Roof purlin ' + DT.pad(counters.structure, 2); } }
    } else if (shed) {
      // steel frame: a roof truss over each bay line, columns along the walls (and a middle row on wide spans)
      const nb = Math.round(Lm / bay), span = Sm2;
      for (let i = 0; i <= nb; i++) {
        const x = x0 + i * Lm / nb;
        const tr = mk('structure', { type: 'box', kind: 'truss', x, z: 0, w: 0.3, d: span, h: Math.min(2.2, span * 0.07 + 0.8), y0: wallH - Math.min(2.2, span * 0.07 + 0.8), basis: 'template' }); tr.name = 'Roof truss ' + DT.pad(i + 1, 2);
        const zs = [z0 + 0.35, z1 - 0.35]; if (span > 26) zs.push(0);
        if (i === 0) for (let zz = z0 + 1.5; zz < z1 - 1; zz += 3) { const bm = mk('structure', { type: 'box', kind: 'beam', x: 0, z: zz, w: Lm, d: 0.15, h: 0.2, y0: wallH - 0.2, basis: 'template' }); bm.name = 'Roof purlin ' + DT.pad(counters.structure, 2); }
        zs.forEach((z, j) => { const c = mk('structure', { type: 'box', kind: 'column', x: Math.max(x0 + 0.35, Math.min(x1 - 0.35, x)), z, w: 0.35, d: 0.35, h: wallH, basis: 'template' }); c.name = 'Column ' + DT.pad(i + 1, 2) + String.fromCharCode(65 + j); });
      }
    }
    p.rooms.push({ id: 'r1', name: shed ? 'Main hall' : 'Main space', x0, z0, x1, z1, area: Math.round(Lm * Sm2), cx: 0, cz: 0 });
    p.spawn = { x: x0 + Math.min(6, Lm * 0.2), z: shed && Sm2 > 26 ? Sm2 * 0.25 : 0, yaw: -Math.PI / 2 };
    if (trussSet && trussSet.pos.length >= 2) { // start in the middle of the hall, between two trusses, looking along it
      const mid = Math.floor(trussSet.pos.length / 2), tp = (trussSet.pos[mid - 1] + trussSet.pos[mid]) / 2, sm = (trussSet.s0 + trussSet.s1) / 2;
      const E = toXZ(trussSet.key === 'h' ? sm : tp, trussSet.key === 'h' ? tp : sm); p.spawn = { x: E[0], z: E[1], yaw: Math.abs(E[0]) > Math.abs(E[1]) ? (E[0] > 0 ? Math.PI / 2 : -Math.PI / 2) : (E[1] > 0 ? 0 : Math.PI) };
    }
    p.readFromPicture = !!(feat && (picDoors.length || innerWalls.length || trussSet));
    const nOp = p.objects.filter((q) => q.type === 'opening').length, nW = p.objects.filter((q) => q.type === 'wall').length;
    p.assumptions = [
      'This picture is an angled 3D view or perspective drawing, not a plan seen from above, so exact walls, rooms and objects cannot be read from it.',
      'The overall shape was measured from the outline of the building in the picture (proportions about ' + (L0 / L0).toFixed(1) + ' : ' + (S0 / L0).toFixed(2) + ' for length : width' + (hr ? ' : ' + hr.toFixed(2) + ' height' : '; the view is from too high above to measure height') + ') and rebuilt as a standard ' + (shed ? 'steel-framed warehouse' : 'house') + '.',
      'Size is assumed: ' + Lm + ' m × ' + Sm2 + ' m with ' + wallH + ' m walls' + (o.widthM ? ' (length from the width you entered).' : '. Enter the real length as "Real width" on the upload page to rescale.'),
      (feat && (picDoors.length || innerWalls.length || trussSet) ? 'From the picture: ' + [picDoors.length ? picDoors.length + ' doors along the outline' : '', innerWalls.length ? innerWalls.length + ' inner wall line' + (innerWalls.length > 1 ? 's' : '') : '', trussSet ? trussSet.pos.length + ' roof trusses' : ''].filter(Boolean).join(', ') + '. Anything not seen there uses a typical layout.' : 'Doors, windows' + (shed ? ', columns and roof trusses' : '') + ' are placed in a typical pattern.') + ' Positions are approximate because the picture is seen at an angle; move, delete or add items to match the real building.',
      'For an exact model, upload a floor plan seen from directly above.',
    ];
    p.report = { walls: nW, openings: nOp, rooms: 1, objects: p.objects.filter((q) => q.type === 'box').length, from3d: true };
    return p;
  }

  function photoToModel(img, o) {
    const env = DT.ENVS[o.env] || DT.ENVS.generic;
    const { data, width: W, height: H } = img;
    const avg = (fx0, fy0, fx1, fy1) => {
      let r = 0, gg = 0, b = 0, n = 0;
      for (let y = Math.floor(fy0 * H); y < Math.floor(fy1 * H); y += 2) for (let x = Math.floor(fx0 * W); x < Math.floor(fx1 * W); x += 2) {
        const i = (y * W + x) * 4; r += data[i]; gg += data[i + 1]; b += data[i + 2]; n++;
      }
      n = n || 1;
      const hex = (v) => ('0' + Math.round(v / n).toString(16)).slice(-2);
      return '#' + hex(r) + hex(gg) + hex(b);
    };
    const roomW = o.widthM || 6, roomD = Math.round(roomW * 1.2 * 10) / 10, wallH = o.wallH || 2.8, cellM = 0.1;
    const gw = Math.round(roomW / cellM), gh = Math.round(roomD / cellM);
    const aspect = W / H;
    let pw = roomW, ph = roomW / aspect;
    if (ph > wallH) { ph = wallH; pw = wallH * aspect; }
    const p = {
      kind: 'photo', env: o.env, wallH, grid: { gw, gh, cellM }, widthM: roomW, scaleSource: o.widthM ? 'user' : 'assumed',
      cats: DT.newCats(o.env), objects: [], rooms: [], floor: [[0, 0, gw - 1, gh - 1]], views: [], _seq: 0,
      photo: { wall: avg(0.1, 0.3, 0.9, 0.6), floor: avg(0.1, 0.8, 0.9, 0.98), ceil: avg(0.1, 0.02, 0.9, 0.15), pw, ph },
    };
    const wallObj = (name, x, z, w, d, basis) => {
      const id = p._seq++;
      p.objects.push({
        id, uid: env.code + '-STR-' + DT.pad(id + 1), name, catId: 'structure', type: 'wall', axis: w > d ? 'h' : 'v', x, z, y0: 0, w, d, h: wallH,
        prov: { fp: 'estimated', h: 'estimated' }, basis, conf: 0.2, verified: false, section: 'Room (estimated)',
      });
    };
    wallObj('Back wall (photo plane)', 0, -roomD / 2, roomW, 0.12, 'photo-shell');
    wallObj('Left wall (estimated)', -roomW / 2, 0, 0.12, roomD, 'photo-shell');
    wallObj('Right wall (estimated)', roomW / 2, 0, 0.12, roomD, 'photo-shell');
    p.rooms.push({ id: 'r1', name: 'Room (estimated)', x0: -roomW / 2, z0: -roomD / 2, x1: roomW / 2, z1: roomD / 2, area: Math.round(roomW * roomD * 10) / 10, cx: 0, cz: 0 });
    p.spawn = { x: 0, z: roomD / 2 - 1 };
    p.assumptions = [
      'A single photograph cannot give true depth, hidden surfaces or real dimensions. The room below is an AI-generated estimate, not a reconstruction.',
      'Room size is assumed: ' + roomW + ' m wide × ' + roomD + ' m deep × ' + wallH + ' m high' + (o.widthM ? ' (width supplied by you).' : '.'),
      'The photo is projected flat onto the far wall; floor, side walls and ceiling take their colours from regions of the photo.',
      'The front wall is left open so the space can be entered. No objects are auto-detected in photo mode — use “Add object” to place and label items yourself.',
      'For true image-to-3D (depth estimation + segmentation) this step can be replaced with a server-side model; see the Pipeline note in the project info.',
    ];
    p.report = { walls: 3, openings: 0, rooms: 1, objects: 0 };
    return p;
  }

  /** Main entry: returns {project, cls}. */
  function run(img, o) {
    let cls = classify(img);
    if (cls.kind === 'photo' && cls.metrics.flat > 0.6 && cls.metrics.sat < 0.3 && cls.metrics.lum > 0.45 && (!o.kind || o.kind === 'auto')) {
      // could be a photographed or scanned drawing: judge again after evening out the paper
      const c2 = classify(normalize(img).img);
      if (c2.kind === 'floorplan') cls = Object.assign(c2, { conf: Math.min(c2.conf, 0.8) });
    }
    const kind = !o.kind || o.kind === 'auto' ? cls.kind : o.kind;
    let project;
    if (kind === 'floorplan' && o.kind !== 'floorplan') {
      // an angled 3D view / perspective drawing of a building: few straight-across or straight-up edges, strong slanted ones
      const os = orientStats(img);
      if (os.dirs.length && os.dirs[0][1] > 0.03 && (os.axis < 0.3 || (os.obl > 0.12 && os.obl > 1.6 * os.hor))) {
        project = perspectiveToModel(img, o, os); project.envAuto = !o.env || o.env === 'auto';
        project.report.detected = { kind: 'view3d', conf: Math.min(0.9, 0.6 + (0.3 - os.axis)), used: 'view3d', forced: false };
        return { project, cls };
      }
    }
    if (kind === 'floorplan') {
      const rendered = cls.metrics.flat < 0.7 && cls.metrics.sat > 0.12; // colourful, textured "rendered" plan rather than line art
      const nm = normalize(img, rendered); img = nm.img; o = Object.assign({}, o, { _notes: nm.notes, _rendered: rendered });
      if (!o.widthM) {
        // no scale given: measure door swings (doors are ~0.85 m wide almost everywhere) and rescale
        const envId = o.env && o.env !== 'auto' ? o.env : 'house';
        const base = (DT.ENVS[envId] || DT.ENVS.generic).widthM;
        const p0 = planToModel(img, Object.assign({}, o, { env: envId, widthM: base }));
        const arcs = (p0._sym || []).filter((q) => q.swing > 0.68 && q.Lm / q.Sm < 1.4).map((q) => q.Lm).sort((a, b) => a - b);
        if (arcs.length >= 2) {
          const med = arcs[Math.floor(arcs.length / 2)], q1 = arcs[Math.floor(arcs.length / 4)], q3 = arcs[Math.floor(arcs.length * 3 / 4)];
          const f = 0.85 / Math.min(q3, med * 1.35); // room doors set the scale; closet doors are narrower
          if ((q3 - q1) / med < 0.6 && f > 0.3 && f < 3) {
            o = Object.assign({}, o, { widthM: Math.round(base * f * 10) / 10, _scaleFrom: 'doors', _doorCount: arcs.length });
          }
        }
      }
    }
    if (!o.env || o.env === 'auto') {
      if (kind === 'floorplan') {
        // try as a home first: beds, toilets, tubs, sofas or cars mean a home; coloured blocks mean storage; otherwise generic
        project = planToModel(img, Object.assign({}, o, { env: 'house' }));
        const home = project.objects.filter((q) => ['bed', 'toilet', 'bathtub', 'shower', 'sofa', 'car', 'sink'].indexOf(q.kind) >= 0).length;
        const coloured = project.objects.filter((q) => (q.basis || '').indexOf('plan-colour') === 0).length;
        if (home < 2 && !(coloured >= 4 && project.rooms.length >= 3)) project = planToModel(img, Object.assign({}, o, { env: coloured >= 4 ? 'warehouse' : 'generic' }));
      } else project = photoToModel(img, Object.assign({}, o, { env: 'generic' }));
      project.envAuto = true;
    } else project = kind === 'floorplan' ? planToModel(img, o) : photoToModel(img, o);
    project.report.detected = { kind: cls.kind, conf: cls.conf, used: kind, forced: !!o.kind && o.kind !== 'auto' };
    return { project, cls };
  }

  DT.analysis = { _dbg: p0dbg, run, classify, rectsFromMask, components, orientStats };
})(typeof window !== 'undefined' ? window : globalThis);
