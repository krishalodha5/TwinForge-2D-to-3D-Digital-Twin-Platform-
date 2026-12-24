/* Environment presets: category sets, colours, defaults. */
(function (g) {
  'use strict';
  const DT = (g.DT = g.DT || {});

  const C = (id, name, color, look, h, hue, x) =>
    Object.assign({ id, name, single: name, color, look, h, hue }, x || {});

  const FIXED = () => [
    { id: 'structure', name: 'Walls & structure', single: 'Wall', color: '#94a3b8', look: 'wall', h: 0, fixed: true },
    { id: 'openings', name: 'Doors & windows', single: 'Opening', color: '#22d3ee', look: 'opening', h: 0, fixed: true },
    { id: 'unclassified', name: 'Unclassified objects', single: 'Unclassified object', color: '#f472b6', look: 'generic', h: 1.2, fixed: true },
  ];

  /* 3D models for recognised plan symbols */
  DT.KINDS = {
    car: { cat: 'vehicle', name: 'Car', h: 1.45 }, bed: { cat: 'furniture', name: 'Bed', h: 0.55 }, sofa: { cat: 'furniture', name: 'Sofa', h: 0.85 },
    table: { cat: 'furniture', name: 'Table', h: 0.75 }, stairs: { cat: 'structure', name: 'Staircase', h: 0 }, counter: { cat: 'cabinet', name: 'Counter / cabinets', h: 0.9 },
    wardrobe: { cat: 'cabinet', name: 'Wardrobe / closet', h: 2.1 }, bathtub: { cat: 'fixture', name: 'Bathtub', h: 0.55 }, shower: { cat: 'fixture', name: 'Shower', h: 2.0 },
    toilet: { cat: 'fixture', name: 'Toilet', h: 0.75 }, sink: { cat: 'fixture', name: 'Sink / vanity', h: 0.85 },
    column: { cat: 'structure', name: 'Steel column', h: 8 }, truss: { cat: 'structure', name: 'Roof truss', h: 1.6 }, beam: { cat: 'structure', name: 'Roof beam', h: 0.2 },
    fixture: { cat: 'fixture', name: 'Fixture', h: 0.8 }, furniture: { cat: 'furniture', name: 'Furniture item', h: 0.8 },
    chair: { cat: 'furniture', name: 'Chair', h: 0.9 }, desk: { cat: 'desk', name: 'Desk', h: 0.75 },
    rack: { cat: 'container', name: 'Shelving / racking', h: 2.4 }, plant: { cat: 'decor', name: 'Plant', h: 1.1 },
  };

  DT.ENVS = {
    warehouse: {
      label: 'Warehouse / storage', code: 'WH', wallH: 6, widthM: 48, sec: 'Section', letters: true,
      floor: '#7d8590', wall: '#c9ced6',
      cats: [
        C('container', 'Storage containers', '#3b82f6', 'container', 2.6, 'blue', { single: 'Storage container', occ: 1 }),
        C('finished', 'Finished products', '#22c55e', 'pallet', 1.6, 'green', { single: 'Finished-goods pallet', occ: 1 }),
        C('raw', 'Raw materials', '#eab308', 'sacks', 1.4, 'yellow', { single: 'Raw-material stack', occ: 1 }),
        C('machinery', 'Machinery & equipment', '#f97316', 'machine', 2.2, 'orange', { single: 'Machine / equipment' }),
        C('loading', 'Loading / unloading areas', '#a855f7', 'zone-loading', 0.04, 'purple', { single: 'Loading area', zone: 1 }),
        C('restricted', 'Restricted areas', '#ef4444', 'zone-restricted', 1.2, 'red', { single: 'Restricted area', zone: 1 }),
        C('empty', 'Empty storage spaces', '#9ca3af', 'zone-empty', 0.04, 'grey', { single: 'Empty storage space', zone: 1, avail: 1 }),
      ],
    },
    factory: {
      label: 'Factory / production', code: 'FC', wallH: 7, widthM: 60, sec: 'Zone', letters: true,
      floor: '#7b828c', wall: '#c4cad3',
      cats: [
        C('machinery', 'Machinery', '#f97316', 'machine', 2.4, 'orange', { single: 'Machine' }),
        C('line', 'Production lines', '#3b82f6', 'machine', 1.8, 'blue', { single: 'Production line' }),
        C('raw', 'Raw materials', '#eab308', 'sacks', 1.4, 'yellow', { single: 'Raw-material stack' }),
        C('finished', 'Finished products', '#22c55e', 'pallet', 1.6, 'green', { single: 'Finished-goods pallet' }),
        C('loading', 'Loading / unloading areas', '#a855f7', 'zone-loading', 0.04, 'purple', { single: 'Loading area', zone: 1 }),
        C('restricted', 'Restricted / safety zones', '#ef4444', 'zone-restricted', 1.2, 'red', { single: 'Restricted zone', zone: 1 }),
        C('empty', 'Unused floor space', '#9ca3af', 'zone-empty', 0.04, 'grey', { single: 'Unused space', zone: 1, avail: 1 }),
      ],
    },
    house: {
      label: 'House / apartment', code: 'HM', wallH: 2.8, widthM: 18, sec: 'Room', letters: false,
      floor: '#b08968', wall: '#e6e1d8',
      cats: [
        C('furniture', 'Furniture', '#6366f1', 'furniture', 0.8, 'blue', { single: 'Furniture item' }),
        C('appliance', 'Appliances', '#14b8a6', 'appliance', 1.0, 'green', { single: 'Appliance' }),
        C('cabinet', 'Cabinets & storage', '#eab308', 'cabinet', 1.9, 'yellow', { single: 'Cabinet' }),
        C('fixture', 'Bath & kitchen fixtures', '#d946ef', 'fixture', 0.9, 'purple', { single: 'Fixture' }),
        C('decor', 'Decor & misc.', '#f97316', 'generic', 0.5, 'orange', { single: 'Decor item' }),
        C('rug', 'Rugs & open floor areas', '#9ca3af', 'zone-empty', 0.03, 'grey', { single: 'Floor area', zone: 1, avail: 1 }),
        C('vehicle', 'Vehicles', '#0ea5e9', 'vehicle', 1.45, null, { single: 'Vehicle' }),
      ],
    },
    office: {
      label: 'Office / commercial', code: 'OF', wallH: 3, widthM: 30, sec: 'Room', letters: false,
      floor: '#7c8da6', wall: '#e3e7ee',
      cats: [
        C('desk', 'Workstations', '#3b82f6', 'furniture', 0.75, 'blue', { single: 'Workstation' }),
        C('meeting', 'Meeting areas', '#22c55e', 'furniture', 0.75, 'green', { single: 'Meeting table' }),
        C('equipment', 'Office equipment', '#f97316', 'machine', 1.2, 'orange', { single: 'Equipment' }),
        C('storage', 'Storage & filing', '#eab308', 'cabinet', 1.8, 'yellow', { single: 'Storage unit' }),
        C('facility', 'Facilities', '#a855f7', 'fixture', 1.0, 'purple', { single: 'Facility' }),
        C('restricted', 'Restricted rooms', '#ef4444', 'zone-restricted', 1.2, 'red', { single: 'Restricted area', zone: 1 }),
        C('empty', 'Unused space', '#9ca3af', 'zone-empty', 0.03, 'grey', { single: 'Unused space', zone: 1, avail: 1 }),
      ],
    },
    generic: {
      label: 'Other / generic building', code: 'GN', wallH: 3, widthM: 20, sec: 'Area', letters: true,
      floor: '#8a93a3', wall: '#d5dae2',
      cats: [
        C('a', 'Type A objects', '#3b82f6', 'generic', 1.2, 'blue', { single: 'Type A object' }),
        C('b', 'Type B objects', '#22c55e', 'generic', 1.2, 'green', { single: 'Type B object' }),
        C('c', 'Type C objects', '#eab308', 'generic', 1.2, 'yellow', { single: 'Type C object' }),
        C('d', 'Type D objects', '#f97316', 'generic', 1.2, 'orange', { single: 'Type D object' }),
        C('e', 'Zone E', '#a855f7', 'zone-loading', 0.04, 'purple', { single: 'Zone E', zone: 1 }),
        C('f', 'Zone F', '#ef4444', 'zone-restricted', 1.2, 'red', { single: 'Zone F', zone: 1 }),
        C('empty', 'Unused space', '#9ca3af', 'zone-empty', 0.03, 'grey', { single: 'Unused space', zone: 1, avail: 1 }),
      ],
    },
  };

  /** Fresh, editable category list for a project of the given environment. */
  DT.newCats = (env) => (DT.ENVS[env] || DT.ENVS.generic).cats.map((c) => Object.assign({}, c)).concat(FIXED());

  DT.pad = (n, l) => String(n).padStart(l || 4, '0');
  DT.fmt = (n, d) => (Math.round(n * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d)).toString();
})(typeof window !== 'undefined' ? window : globalThis);
