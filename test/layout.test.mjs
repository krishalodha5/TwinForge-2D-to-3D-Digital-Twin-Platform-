// Offline checks for js/layout.js (no API calls). Run: npm test
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
require('../js/presets.js');
require('../js/layout.js');
const DT = globalThis.DT;
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

// a 10 m x 8 m house drawn at 50 px per metre with a slanted bay wall, an interior partition and openings
const S = 50;
const house = {
  input_type: 'floor_plan', environment: 'house', title: 'Test house', summary: '', units: 'px', metres_per_unit: 1 / S, scale_basis: 'door widths',
  wall_height_m: 2.7,
  walls: [
    { x1: 100, y1: 100, x2: 600, y2: 100, thickness: 10, exterior: true },   // 0 top
    { x1: 600, y1: 100, x2: 600, y2: 350, thickness: 10, exterior: true },   // 1 right upper
    { x1: 600, y1: 350, x2: 550, y2: 500, thickness: 10, exterior: true },   // 2 slanted bay
    { x1: 550, y1: 500, x2: 100, y2: 500, thickness: 10, exterior: true },   // 3 bottom
    { x1: 100, y1: 500, x2: 102, y2: 103, thickness: 10, exterior: true },   // 4 left (slightly off-axis, endpoint off by 3 px)
    { x1: 350, y1: 104, x2: 350, y2: 500, thickness: 6, exterior: false },   // 5 partition with T-junctions
    { x1: 350, y1: 100, x2: 350, y2: 300, thickness: 6, exterior: false },   // 6 duplicate overlapping the partition
  ],
  openings: [
    { type: 'door', wall_index: 3, x: 220, y: 500, width: 45 },
    { type: 'window', wall_index: 0, x: 480, y: 100, width: 75 },
    { type: 'door', wall_index: 5, x: 350, y: 420, width: 42 },
    { type: 'window', wall_index: 2, x: 575, y: 425, width: 40 },
    { type: 'door', wall_index: 0, x: 900, y: 900, width: 40 },              // nowhere near a wall
  ],
  rooms: [
    { name: 'Living room', type: 'living', polygon: [{ x: 100, y: 100 }, { x: 350, y: 100 }, { x: 350, y: 500 }, { x: 100, y: 500 }] },
    { name: 'Kitchen', type: 'kitchen', polygon: [{ x: 350, y: 100 }, { x: 600, y: 100 }, { x: 600, y: 350 }, { x: 550, y: 500 }, { x: 350, y: 500 }] },
  ],
  objects: [
    { label: 'Sofa', category: 'furniture', model: 'sofa', x: 220, y: 300, width: 110, depth: 45, rotation_deg: 90, height_m: 0.85, elevation_m: 0, confidence: 0.9 },
    { label: 'Refrigerator', category: 'appliance', model: 'generic', x: 570, y: 130, width: 40, depth: 35, rotation_deg: 0, height_m: 1.8, elevation_m: 0, confidence: 0.8 },
    { label: 'Armchair', category: 'furniture', model: 'chair', x: 160, y: 160, width: 40, depth: 40, rotation_deg: 45, height_m: 0, elevation_m: 0, confidence: 0.7 },
    { label: 'Office desk', category: 'desk', model: 'desk', x: 450, y: 300, width: 70, depth: 35, rotation_deg: 0, height_m: 0.75, elevation_m: 0, confidence: 0.6 },
  ],
  notes: ['Bay window angle estimated.'],
};

test('px layout -> project with walls, openings, rooms and objects', () => {
  const p = DT.layout.toProject(JSON.parse(JSON.stringify(house)), { imageW: 700, imageH: 600, model: 'claude-test', source: 'image' });
  const walls = p.objects.filter((o) => o.type === 'wall'), ops = p.objects.filter((o) => o.type === 'opening'), items = p.objects.filter((o) => o.type === 'box');
  assert.equal(p.env, 'house');
  assert.equal(p.wallH, 2.7);
  assert.equal(ops.length, 4, 'four openings land on walls, the stray one is dropped');
  assert.ok(p.assumptions.some((a) => /1 door\/window/.test(a)));
  assert.deepEqual(ops.map((o) => o.sub).sort(), ['door', 'door', 'window', 'window']);
  // the duplicate partition was merged: exactly one vertical interior wall line at x = 350 px (two pieces around its door)
  const inner = walls.filter((w) => !w.exterior);
  assert.equal(inner.length, 2, 'partition split into two pieces by its door');
  assert.ok(inner.every((w) => w.axis === 'v'));
  // the slanted wall is rotated, the near-vertical left wall was straightened
  const slanted = walls.filter((w) => w.axis === 'r');
  assert.ok(slanted.length >= 1 && slanted.every((w) => typeof w.rot === 'number' && Math.abs(w.rot) > 0.5));
  assert.ok(ops.some((o) => o.axis === 'r'), 'window in the bay wall follows its angle');
  // wall pieces + openings cover the top wall: 10 m + thickness, window 1.5 m
  const top = walls.filter((w) => w.axis === 'h' && Math.abs(w.z - walls.find((q) => q.exterior && q.axis === 'h').z) < 1e-6);
  const topLen = top.reduce((a, w) => a + w.w, 0) + ops.filter((o) => o.sub === 'window' && o.axis === 'h').reduce((a, o) => a + o.w, 0);
  assert.ok(Math.abs(topLen - 10.2) < 0.05, 'top wall length ' + topLen);
  // rooms, sections and floor
  assert.equal(p.rooms.length, 2);
  assert.equal(p.rooms.find((r) => r.name === 'Kitchen').ftype, 'kitchen');
  assert.ok(Math.abs(p.rooms.find((r) => r.name === 'Living room').area - 40) < 0.5);
  assert.equal(items.find((o) => o.label === 'Refrigerator').section, 'Kitchen');
  assert.equal(items.find((o) => o.label === 'Sofa').section, 'Living room');
  assert.ok(p.floor.length > 0);
  // objects: identified names, rotation handling, heights, categories
  const sofa = items.find((o) => o.label === 'Sofa');
  assert.equal(sofa.kind, 'sofa'); assert.ok(Math.abs(sofa.w - 0.9) < 1e-6 && Math.abs(sofa.d - 2.2) < 1e-6, '90 degrees swaps width and depth');
  assert.ok(!sofa.rot);
  const chair = items.find((o) => o.label === 'Armchair');
  assert.ok(Math.abs(chair.rot + Math.PI / 4) < 1e-3, '45 degrees clockwise -> rot -pi/4');
  assert.equal(chair.h, DT.KINDS.chair.h, 'missing height falls back to the model height');
  assert.ok(p.cats.some((c) => c.id === 'desk'), 'office category used in a house is added to the project');
  assert.match(sofa.uid, /^HM-FUR-\d{4}$/); assert.equal(sofa.name, 'Sofa 01');
  // world is centred and the grid covers it
  const { gw, gh, cellM } = p.grid;
  p.objects.forEach((o) => { assert.ok(Math.abs(o.x) < gw * cellM / 2 && Math.abs(o.z) < gh * cellM / 2); });
  // spawn is on the floor and clear of walls
  const sx = Math.floor(p.spawn.x / cellM + gw / 2), sy = Math.floor(p.spawn.z / cellM + gh / 2);
  assert.ok(p.floor.some((r) => sx >= r[0] && sx <= r[2] && sy >= r[1] && sy <= r[3]), 'spawn on the floor');
  walls.forEach((w) => { const cs = DT.layout.corners(w); const xs = cs.map((c) => c[0]), zs = cs.map((c) => c[1]); if (!w.rot) assert.ok(!(p.spawn.x > Math.min(...xs) && p.spawn.x < Math.max(...xs) && p.spawn.z > Math.min(...zs) && p.spawn.z < Math.max(...zs)), 'spawn inside a wall'); });
  // overlay rectangle matches the image extent in metres
  assert.ok(Math.abs(p.overlay.x1 - p.overlay.x0 - 14) < 1e-6 && Math.abs(p.overlay.z1 - p.overlay.z0 - 12) < 1e-6);
  assert.equal(p.report.walls, walls.length);
});

test('user width overrides the AI scale', () => {
  const p = DT.layout.toProject(JSON.parse(JSON.stringify(house)), { imageW: 700, imageH: 600, widthM: 28, source: 'image' });
  assert.equal(p.scaleSource, 'user');
  assert.ok(Math.abs(p.rooms.find((r) => r.name === 'Living room').area - 160) < 2, 'twice the scale, four times the area');
});

test('text layout in metres without rooms gets sections from enclosed areas', () => {
  const L = {
    input_type: 'text_description', environment: 'office', title: 'Small office', summary: 'Two rooms', units: 'm', metres_per_unit: 1, scale_basis: '', wall_height_m: 0,
    walls: [
      { x1: 0, y1: 0, x2: 12, y2: 0, thickness: 0.2, exterior: true }, { x1: 12, y1: 0, x2: 12, y2: 8, thickness: 0.2, exterior: true },
      { x1: 12, y1: 8, x2: 0, y2: 8, thickness: 0.2, exterior: true }, { x1: 0, y1: 8, x2: 0, y2: 0, thickness: 0.2, exterior: true },
      { x1: 6, y1: 0, x2: 6, y2: 8, thickness: 0.12, exterior: false },
    ],
    openings: [{ type: 'double_door', wall_index: 2, x: 3, y: 8, width: 1.6 }, { type: 'door', wall_index: 4, x: 6, y: 5, width: 0.9 }],
    rooms: [],
    objects: [{ label: 'Meeting table', category: 'meeting', model: 'table', x: 9, y: 4, width: 3, depth: 1.2, rotation_deg: 0, height_m: 0.75, elevation_m: 0, confidence: 1 },
      { label: 'Pallet racking', category: 'container', model: 'rack', x: 3, y: 1, width: 4, depth: 0.6, rotation_deg: 0, height_m: 2.2, elevation_m: 0, confidence: 1 }],
    notes: [],
  };
  const p = DT.layout.toProject(L, { source: 'text' });
  assert.equal(p.env, 'office'); assert.equal(p.wallH, DT.ENVS.office.wallH);
  assert.equal(p.rooms.length, 2);
  assert.ok(p.rooms.every((r) => r.area > 40 && r.area < 50));
  assert.equal(p.objects.filter((o) => o.type === 'opening').length, 2);
  const rack = p.objects.find((o) => o.label === 'Pallet racking');
  assert.ok(p.cats.some((c) => c.id === rack.catId), 'rack keeps a category that exists in the project');
  assert.equal(rack.basis, 'ai-design');
  assert.ok(!p.overlay, 'no image overlay for text input');
});

test('unenclosed geometry still gets a floor', () => {
  const p = DT.layout.toProject({ units: 'm', metres_per_unit: 1, environment: 'warehouse', walls: [{ x1: 0, y1: 0, x2: 20, y2: 0, thickness: 0.3, exterior: true }],
    openings: [], rooms: [], objects: [{ label: 'Container', category: 'container', model: 'generic', x: 5, y: 5, width: 6, depth: 2.4, rotation_deg: 0, height_m: 2.6, elevation_m: 0, confidence: 1 }], notes: [] }, {});
  assert.ok(p.floor.length > 0);
  assert.ok(p.assumptions.some((a) => /bounding box/.test(a)));
  assert.equal(p.objects.find((o) => o.label === 'Container').type, 'box');
});

test('empty and malformed layouts do not throw', () => {
  const p = DT.layout.toProject({}, {});
  assert.ok(p.grid.gw > 0 && p.floor.length > 0);
  const q = DT.layout.toProject({ units: 'px', metres_per_unit: 'x', walls: [{ x1: 'a' }, null].filter(Boolean), objects: [{ x: 1 }], rooms: [{ polygon: [{ x: 1, y: 1 }] }] }, { imageW: 100, imageH: 100 });
  assert.equal(q.objects.length, 0);
});

test('resizedSize matches the API resize rules', () => {
  assert.deepEqual(DT.layout.resizedSize(1000, 640), [1000, 640]);
  assert.deepEqual(DT.layout.resizedSize(1920, 1080, 1568, 1568), [1456, 819]);
  assert.deepEqual(DT.layout.resizedSize(1075, 1520, 1568, 1568), [924, 1307]);
  const [w, h] = DT.layout.resizedSize(6000, 4000);
  assert.ok(Math.ceil(w / 28) * Math.ceil(h / 28) <= 4784 && w <= 2576);
});

console.log('\n' + passed + ' tests passed');
