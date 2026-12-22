/* Procedurally drawn sample floor plans (fillRect only, so they also run against a mock context in tests). */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});

  const INK = '#151515';
  const COL = { blue: '#3b82f6', green: '#22c55e', yellow: '#eab308', orange: '#f97316', purple: '#a855f7', red: '#ef4444', grey: '#d1d5db' };

  function draw(kind, ctx) {
    const R = (c, x, y, w, h) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); };
    const wall = (x, y, w, h) => R(INK, x, y, w, h);
    if (kind === 'warehouse') {
      const S = { w: 1000, h: 640, widthM: 60, env: 'warehouse', name: 'Sample warehouse' };
      R('#ffffff', 0, 0, S.w, S.h);
      // outer walls (bottom wall has three dock-door gaps)
      wall(16, 16, 968, 8); wall(16, 16, 8, 608); wall(976, 16, 8, 608);
      [[16, 300], [390, 470], [560, 640], [730, 984]].forEach((s) => wall(s[0], 616, s[1] - s[0], 8));
      // office block (top-left) with two doors
      wall(240, 16, 8, 74); wall(240, 108, 8, 100); wall(16, 200, 84, 8); wall(116, 200, 132, 8);
      // restricted zone
      R(COL.red, 780, 40, 180, 120);
      // storage containers
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) R(COL.blue, 60 + c * 120, 260 + r * 70, 100, 40);
      // finished products (pallets)
      for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) R(COL.green, 620 + c * 40, 230 + r * 40, 24, 24);
      // raw materials
      for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) R(COL.yellow, 620 + c * 70, 380 + r * 70, 40, 40);
      // machinery
      R(COL.orange, 40, 500, 110, 60); R(COL.orange, 170, 500, 110, 60);
      // loading area by the docks
      R(COL.purple, 300, 545, 430, 60);
      // empty bays
      R(COL.grey, 830, 230, 120, 40); R(COL.grey, 830, 290, 120, 40); R(COL.grey, 830, 350, 120, 40);
      return S;
    }
    if (kind === 'office') {
      const S = { w: 900, h: 600, widthM: 30, env: 'office', name: 'Sample office (line drawing)' };
      R('#ffffff', 0, 0, S.w, S.h);
      wall(20, 20, 860, 6); wall(20, 574, 860, 6); wall(20, 20, 6, 560); wall(874, 20, 6, 560);
      wall(440, 26, 6, 200); wall(440, 290, 6, 284);                       // partition with a door gap
      const box = (x, y, w, h) => { wall(x, y, w, 3); wall(x, y + h - 3, w, 3); wall(x, y, 3, h); wall(x + w - 3, y, 3, h); };
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) box(60 + c * 120, 70 + r * 100, 90, 50); // desks
      box(500, 80, 280, 110); box(500, 400, 60, 120); box(600, 400, 60, 120); box(700, 440, 120, 80);
      return S;
    }
    // house
    const S = { w: 800, h: 560, widthM: 14, env: 'house', name: 'Sample house' };
    R('#ffffff', 0, 0, S.w, S.h);
    // outer walls with window and entrance gaps
    wall(20, 20, 100, 6); wall(220, 20, 560, 6);                       // top (window gap 120-220)
    wall(20, 534, 310, 6); wall(381, 534, 399, 6);                     // bottom (front door gap 330-381)
    wall(20, 20, 6, 280); wall(20, 400, 6, 140);                       // left (window gap 300-400)
    wall(774, 20, 6, 220); wall(774, 340, 6, 200);                     // right (window gap 240-340)
    // interior
    wall(397, 20, 6, 80); wall(397, 151, 6, 249); wall(397, 451, 6, 89); // central partition (two doors)
    wall(20, 337, 130, 6); wall(201, 337, 200, 6);                      // bedroom / living (door gap 150-201)
    wall(403, 337, 157, 6); wall(611, 337, 169, 6);                     // kitchen / bath (door gap 560-611)
    // fixtures & furniture
    R(COL.grey, 60, 360, 180, 50);                                      // rug
    R(COL.blue, 60, 60, 140, 180); R(COL.blue, 220, 60, 40, 40);        // bed + bedside
    R(COL.yellow, 300, 32, 90, 40);                                     // wardrobe
    R(COL.blue, 60, 430, 180, 70); R(COL.yellow, 100, 505, 100, 25);    // sofa + TV unit
    R(COL.green, 730, 32, 40, 50); R(COL.green, 640, 32, 60, 50);       // fridge + stove
    R(COL.blue, 520, 180, 120, 80);                                     // dining table
    R(COL.purple, 700, 360, 70, 150); R(COL.purple, 430, 480, 40, 40); R(COL.purple, 600, 500, 50, 30); // tub, toilet, sink
    return S;
  }

  DT.samples = {
    list: { warehouse: 'Sample warehouse plan', house: 'Sample house plan', office: 'Sample line-drawn office' },
    draw,
    /** Browser: returns {canvas, meta}. */
    canvas(kind) {
      const meta = draw(kind, { fillRect() {}, set fillStyle(v) {} });
      const c = document.createElement('canvas');
      c.width = meta.w; c.height = meta.h;
      draw(kind, c.getContext('2d'));
      return { canvas: c, meta };
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
