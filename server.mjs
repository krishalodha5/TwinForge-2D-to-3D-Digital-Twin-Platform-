/*
 * TwinForge server: serves the web app and exposes a Claude-powered layout API.
 *
 *   GET  /api/health            -> { ok, ai, model }
 *   POST /api/analyze           -> { layout, project, meta }
 *
 * POST /api/analyze accepts any of:
 *   - JSON  { image?: "data:image/png;base64,..." | "<base64>", mediaType?, pdf?: "<base64>", svg?: "<svg…>",
 *             text?: "describe the space or add notes", env?, widthM?, wallH?, format?: "layout"|"project"|"both" }
 *   - a raw body with Content-Type image/png | image/jpeg | image/webp | image/gif | application/pdf |
 *     image/svg+xml | text/plain, and the options in the query string (?env=house&widthM=14&text=...)
 * Add ?stream=1 to receive NDJSON progress lines ({type:"status"}) followed by {type:"result"} or {type:"error"}.
 *
 * Credentials: `ant auth login` or ANTHROPIC_API_KEY (the SDK picks either up automatically).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Anthropic from '@anthropic-ai/sdk';
import { imageSize } from 'image-size';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
require('./js/presets.js'); // classic browser scripts that attach to globalThis.DT
require('./js/layout.js');
const DT = globalThis.DT;

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1'; // local only by default: every request spends your Claude credits
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.CLAUDE_EFFORT || 'high';
const CORS_ORIGIN = process.env.CORS_ORIGIN || ''; // e.g. "https://my-app.example" to let another site call the API
const MAX_BODY = 40 * 1024 * 1024;

/* Credentials are resolved lazily by the SDK, so verify them with a free Models API call and re-check after a failure
   (an `ant auth login` or a new key then works without restarting the server). */
let client = null, clientError = 'not checked yet', checkedAt = 0, checking = null;
const NO_CREDS = 'Run `ant auth login` or set ANTHROPIC_API_KEY, then try again.';
function checkCredentials(force) {
  if (checking) return checking;
  if (client && !force) return Promise.resolve(true);
  if (!force && Date.now() - checkedAt < 10000) return Promise.resolve(!!client);
  checking = (async () => {
    try {
      const c = new Anthropic();
      await c.models.retrieve(MODEL);
      client = c; clientError = null;
    } catch (e) {
      client = null;
      clientError = e instanceof Anthropic.AuthenticationError ? 'the API rejected the credentials. ' + NO_CREDS
        : e instanceof Anthropic.NotFoundError ? 'model ' + MODEL + ' is not available to this account (set CLAUDE_MODEL).'
          : e instanceof Anthropic.APIConnectionError ? 'could not reach the Claude API (' + e.message + ').'
            : e instanceof Anthropic.APIError ? 'Claude API error ' + e.status + ': ' + e.message
              : 'no credentials found. ' + NO_CREDS;
    }
    checkedAt = Date.now(); checking = null;
    return !!client;
  })();
  return checking;
}

/* ---------------- schema of what Claude returns ---------------- */
const ENV_IDS = Object.keys(DT.ENVS);
const CAT_IDS = DT.layout.allCategoryIds();
const num = { type: 'number' };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const LAYOUT_SCHEMA = obj({
  input_type: { type: 'string', enum: ['floor_plan', 'hand_sketch', 'site_plan', 'photo_interior', 'photo_exterior', 'elevation_or_section', 'perspective_render', 'text_description', 'other'] },
  environment: { type: 'string', enum: ENV_IDS },
  title: { type: 'string' },
  summary: { type: 'string' },
  units: { type: 'string', enum: ['px', 'm'] },
  metres_per_unit: num,
  scale_basis: { type: 'string' },
  wall_height_m: num,
  walls: { type: 'array', items: obj({ x1: num, y1: num, x2: num, y2: num, thickness: num, exterior: { type: 'boolean' } }) },
  openings: { type: 'array', items: obj({ type: { type: 'string', enum: DT.layout.OPENING_TYPES }, wall_index: { type: 'integer' }, x: num, y: num, width: num }) },
  rooms: { type: 'array', items: obj({ name: { type: 'string' }, type: { type: 'string', enum: DT.layout.ROOM_TYPES }, polygon: { type: 'array', items: obj({ x: num, y: num }) } }) },
  objects: {
    type: 'array',
    items: obj({
      label: { type: 'string' }, category: { type: 'string', enum: CAT_IDS }, model: { type: 'string', enum: DT.layout.MODELS },
      x: num, y: num, width: num, depth: num, rotation_deg: num, height_m: num, elevation_m: num, confidence: num,
    }),
  },
  notes: { type: 'array', items: { type: 'string' } },
});

const catTable = ENV_IDS.map((k) => {
  const e = DT.ENVS[k];
  return '- ' + k + ' (' + e.label + '): ' + e.cats.filter((c) => !/^[a-f]$/.test(c.id)).map((c) => c.id + ' = ' + c.name + (c.zone ? ' [floor zone]' : '')).join('; ');
}).join('\n');

const SYSTEM = `You are an architectural analyst for a digital-twin platform. You turn any input (a floor plan, hand sketch, site plan, photograph, elevation, 3D render, PDF drawing, SVG source or a plain-language description) into a precise plan-view layout that is extruded into an explorable 3D model. Accuracy of the geometry matters more than anything else: walls must meet at corners, doors and windows must sit on the walls they belong to, and every object must be where it is in the input.

Coordinate system: plan view, x to the right, y downwards. When you are given an image of a plan (floor plan, sketch, site plan, or a PDF/SVG you can measure), use units "px": absolute pixel coordinates in the image exactly as you see it, origin at its top-left corner. For photographs, elevations, perspective renders and text descriptions, use units "m": a plan you reconstruct in metres, origin at the top-left of the building or room.

Scale (metres_per_unit): with units "px", work out the metres per pixel. Prefer, in order: a scale the user states; dimension annotations or a scale bar on the drawing (measure the annotated span in pixels); standard sizes (interior doors about 0.8 to 0.9 m, beds about 2 m long, a car about 4.5 m by 1.8 m, a parking bay 2.5 m wide, a pallet 1.2 m by 0.8 m, kitchen counters 0.6 m deep). Say which one you used in scale_basis. With units "m", metres_per_unit is 1.

Walls: one straight segment per wall run, along the wall's centre-line, split at every corner and junction so that segments share endpoints exactly (a T-junction ends on the other wall's centre-line). Include every exterior and interior wall, including thin partitions. Do not draw walls across door or window openings: model the wall as continuous and put the opening on it. thickness is in the same units as the coordinates. exterior is true for the building envelope.

Openings: doors, windows, garage/dock doors, sliding doors and open archways. x, y is the centre of the opening on the host wall's centre-line, width is the clear width along the wall, wall_index is the index of the host wall in your walls array. Recognise doors by swing arcs or gaps, windows by thin parallel lines or glazing marks in exterior walls.

Rooms: every enclosed space, plus clearly bounded open areas, as a polygon (clockwise) following the wall centre-lines. Use the label written in the input as the name when there is one; otherwise name it by use ("Bedroom 2", "Kitchen"). Pick the closest room type.

Objects: identify every piece of furniture, fixture, appliance, vehicle, machine, rack, container, pallet, stair and marked zone in the input. label is a short plain name ("Double bed", "Refrigerator", "Forklift", "Pallet racking"). category comes from the environment's list below; use another environment's category only when none fits. model selects a 3D model when one matches (rack = shelving or pallet racking, desk = work desk, generic = none of the listed models). x, y is the footprint centre; width is the size along the object's own long side and depth across it, and rotation_deg is the clockwise angle of that long side from the +x axis (0 for an object whose long side runs left-right, 90 for top-bottom). height_m is a realistic height in metres, elevation_m is the height of its base above the floor (0 unless it is wall-mounted or on a mezzanine). confidence is 0 to 1. Report only objects that are drawn, labelled or visible; for a text description, furnish the spaces sensibly for the use described.

Photographs and renders: reconstruct the room or building in plan from perspective cues and typical object sizes, include walls that close the space even where they are out of frame, and say in notes what is inferred. Elevations and sections: infer the footprint from the drawing. Text descriptions: design a realistic, buildable layout that matches every requirement stated (room count, sizes, adjacencies), with standard clearances and door widths.

environment is the building type: house (homes, apartments), office (offices, shops, clinics, schools), warehouse (storage, distribution, garages with racking), factory (production), generic (anything else). Categories by environment:
${catTable}

wall_height_m: from the input if shown (sections, elevations, notes), otherwise typical for the building type. notes: short remarks on anything ambiguous, illegible or inferred. title is a short name for the project; summary is one or two sentences.`;

/* ---------------- request parsing ---------------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(Object.assign(new Error('Request body is larger than 40 MB.'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
function sniffImage(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.slice(0, 3).toString() === 'GIF') return 'image/gif';
  if (buf.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  return null;
}
function fromDataUrl(s) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(s);
  if (!m) return { buf: Buffer.from(s, 'base64'), type: null };
  return { buf: m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])), type: m[1] };
}
async function parseInput(req, url) {
  const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const body = await readBody(req);
  const q = Object.fromEntries(url.searchParams);
  let input = { text: q.text || '', env: q.env, widthM: q.widthM, wallH: q.wallH, format: q.format };
  if (ct === 'application/json') {
    let j; try { j = JSON.parse(body.toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Body is not valid JSON.'), { status: 400 }); }
    input = Object.assign(input, { text: j.text || input.text, env: j.env || input.env, widthM: j.widthM ?? input.widthM, wallH: j.wallH ?? input.wallH, format: j.format || input.format });
    if (j.image) { const d = fromDataUrl(j.image); input.file = d.buf; input.type = j.mediaType || d.type || sniffImage(d.buf); }
    else if (j.pdf) { const d = fromDataUrl(j.pdf); input.file = d.buf; input.type = 'application/pdf'; }
    else if (j.svg) { input.file = Buffer.from(j.svg, 'utf8'); input.type = 'image/svg+xml'; }
  } else if (body.length) {
    input.file = body;
    input.type = ct === 'text/plain' ? 'text/plain' : ct === 'image/svg+xml' ? 'image/svg+xml' : sniffImage(body) || ct;
  }
  if (input.type === 'text/plain') { input.text = (input.text ? input.text + '\n\n' : '') + input.file.toString('utf8'); input.file = null; input.type = null; }
  if (input.type === 'image/jpg') input.type = 'image/jpeg';
  if (input.file && !IMAGE_TYPES.includes(input.type) && input.type !== 'application/pdf' && input.type !== 'image/svg+xml') {
    throw Object.assign(new Error('Unsupported input type "' + (input.type || 'unknown') + '". Send PNG, JPEG, WebP, GIF, PDF, SVG or text.'), { status: 415 });
  }
  if (!input.file && !String(input.text || '').trim()) throw Object.assign(new Error('Send an image, PDF, SVG or a text description.'), { status: 400 });
  const numOrNull = (v) => { const n = parseFloat(v); return isFinite(n) && n > 0 ? n : null; };
  input.widthM = numOrNull(input.widthM); input.wallH = numOrNull(input.wallH);
  input.env = ENV_IDS.includes(input.env) ? input.env : null;
  input.format = ['layout', 'project', 'both'].includes(input.format) ? input.format : 'both';
  return input;
}

/* ---------------- Claude call ---------------- */
async function analyze(input, onStatus) {
  if (!(await checkCredentials())) throw Object.assign(new Error('Claude is not available on the server: ' + clientError), { status: 503 });
  const content = [];
  const say = [];
  let imageW = null, imageH = null, source = 'text';
  if (input.file && IMAGE_TYPES.includes(input.type)) {
    let dim;
    try { dim = imageSize(new Uint8Array(input.file)); } catch { throw Object.assign(new Error('The image could not be read. Send a valid PNG, JPEG, WebP or GIF.'), { status: 400 }); }
    const [rw, rh] = DT.layout.resizedSize(dim.width, dim.height);
    imageW = rw; imageH = rh; source = 'image';
    content.push({ type: 'image', source: { type: 'base64', media_type: input.type, data: input.file.toString('base64') } });
    say.push('The image is ' + rw + ' × ' + rh + ' pixels as you see it. If it is a plan, give coordinates in these pixels (units "px").');
    if (input.widthM) say.push('Scale given by the user: the full image width (' + rw + ' px) is ' + input.widthM + ' m, so metres_per_unit is ' + (input.widthM / rw).toPrecision(6) + '.');
  } else if (input.type === 'application/pdf') {
    source = 'pdf';
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: input.file.toString('base64') } });
    say.push('The input is a PDF drawing. Page pixel coordinates are not reliable for PDFs, so use units "m" with metres_per_unit 1: read the dimensions on the drawing (or use standard sizes) and place everything in metres. If it has several pages, use the main floor plan.');
    if (input.widthM) say.push('The user says the drawing is ' + input.widthM + ' m wide overall.');
  } else if (input.type === 'image/svg+xml') {
    source = 'svg';
    content.push({ type: 'text', text: '<svg_source>\n' + input.file.toString('utf8').slice(0, 400000) + '\n</svg_source>' });
    say.push('The input is SVG source code of a drawing. Use units "px" in the SVG user coordinate system (after applying any transforms), and work out metres_per_unit from dimensions or standard sizes.');
    if (input.widthM) say.push('The user says the drawing is ' + input.widthM + ' m wide overall.');
  } else {
    say.push('There is no image: design the layout from the description below. Use units "m" and metres_per_unit 1, and set input_type to "text_description".');
  }
  if (input.env) say.push('The building type is fixed by the user: environment must be "' + input.env + '".');
  if (input.wallH) say.push('Wall height given by the user: ' + input.wallH + ' m.');
  if (String(input.text || '').trim()) say.push((source === 'text' ? 'Description' : 'Notes from the user') + ':\n<user_input>\n' + String(input.text).trim().slice(0, 20000) + '\n</user_input>');
  say.push('Return the complete layout.');
  content.push({ type: 'text', text: say.join('\n\n') });

  onStatus && onStatus('Claude is reading the ' + (source === 'text' ? 'description' : source === 'image' ? 'image' : source.toUpperCase()) + '…');
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // a refused request is retried server-side on the model Anthropic recommends for that category
    thinking: { type: 'adaptive' },
    output_config: { effort: EFFORT, format: { type: 'json_schema', schema: LAYOUT_SCHEMA } },
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content }],
  });
  let chars = 0, last = 0;
  stream.on('text', (d) => {
    chars += d.length;
    const now = Date.now();
    if (onStatus && now - last > 700) { last = now; onStatus('Writing the layout… ' + Math.round(chars / 1024) + ' KB'); }
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw Object.assign(new Error('Claude declined this input' + (msg.stop_details && msg.stop_details.explanation ? ': ' + msg.stop_details.explanation : '.')), { status: 422 });
  if (msg.stop_reason === 'max_tokens') throw Object.assign(new Error('The layout was too large to finish in one response. Try a crop of one floor or a simpler drawing.'), { status: 422 });
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let layout;
  try { layout = JSON.parse(text); } catch { throw Object.assign(new Error('Claude returned output that is not valid JSON.'), { status: 502 }); }
  onStatus && onStatus('Building the 3D model…');
  const project = DT.layout.toProject(layout, { env: input.env, widthM: input.widthM, wallH: input.wallH, imageW, imageH, model: msg.model, source });
  return {
    layout: input.format === 'project' ? undefined : layout,
    project: input.format === 'layout' ? undefined : project,
    meta: { model: msg.model, stop_reason: msg.stop_reason, usage: msg.usage, image: imageW ? { width: imageW, height: imageH } : null, source },
  };
}

/* ---------------- HTTP ---------------- */
const STATIC = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  if (!(pathname === '/index.html' || pathname.startsWith('/js/') || pathname.startsWith('/css/') || pathname.startsWith('/assets/'))) return false;
  const file = path.normalize(path.join(here, decodeURIComponent(pathname)));
  if (!file.startsWith(here + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  res.writeHead(200, { 'Content-Type': STATIC[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
  return true;
}
const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };

function errorInfo(e) {
  if (e instanceof Anthropic.AuthenticationError) { client = null; checkedAt = 0; return { status: 503, message: 'The Claude API rejected the server\'s credentials. ' + NO_CREDS }; }
  if (e instanceof Anthropic.RateLimitError) return { status: 429, message: 'Claude API rate limit reached; try again in a minute.' };
  if (e instanceof Anthropic.BadRequestError) return { status: 400, message: 'The Claude API rejected the request: ' + e.message };
  if (e instanceof Anthropic.APIError) return { status: 502, message: 'Claude API error' + (e.status ? ' ' + e.status : '') + ': ' + e.message };
  return { status: e.status || 500, message: e.message || 'Unknown error' };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (CORS_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  }
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') { const ai = await checkCredentials(); return json(res, 200, { ok: true, ai, model: MODEL, effort: EFFORT, error: ai ? undefined : clientError }); }
    if (req.method === 'GET' && url.pathname === '/api/schema') return json(res, 200, LAYOUT_SCHEMA);
    if (req.method === 'POST' && url.pathname === '/api/analyze') {
      const input = await parseInput(req, url);
      const started = Date.now();
      if (url.searchParams.get('stream') === '1') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
        const line = (o) => res.write(JSON.stringify(o) + '\n');
        try {
          const out = await analyze(input, (m) => line({ type: 'status', message: m }));
          out.meta.ms = Date.now() - started;
          line(Object.assign({ type: 'result' }, out));
        } catch (e) { const info = errorInfo(e); console.error('[analyze]', info.message); line({ type: 'error', status: info.status, error: info.message }); }
        return res.end();
      }
      const out = await analyze(input);
      out.meta.ms = Date.now() - started;
      return json(res, 200, out);
    }
    if (req.method === 'GET' && serveStatic(res, url.pathname)) return;
    json(res, 404, { error: 'Not found' });
  } catch (e) {
    const info = errorInfo(e);
    console.error('[' + req.method + ' ' + url.pathname + ']', info.message);
    if (!res.headersSent) json(res, info.status, { error: info.message });
    else res.end();
  }
});
server.requestTimeout = 0; // analysis of a large plan can take a few minutes
server.listen(PORT, HOST, () => {
  console.log('TwinForge running at http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT);
  checkCredentials(true).then((ok) => console.log(ok ? 'Claude layout API ready (model ' + MODEL + ', effort ' + EFFORT + ').'
    : 'Claude is not available yet: ' + clientError + '\nThe app still works with the offline analyser.'));
});
