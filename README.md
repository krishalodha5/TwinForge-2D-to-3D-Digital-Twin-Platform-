# TwinForge-2D-to-3D-Digital-Twin-Platform-
Convert uploaded floor plans and photos into a navigable 3D scene

TwinForge turns **any input** (a floor plan, hand sketch, site plan, photograph, 3D render, elevation, PDF drawing, SVG, or just a written description) into an explorable 3D model with proper walls, doors, windows, rooms and identified, categorised objects. You can walk through it in first person, click any object for its ID and dimensions, and filter by category.

## How it works

```
input (image / PDF / SVG / text)
   │
   ▼
server.mjs ── POST /api/analyze ──► Claude (claude-opus-5-5, vision + structured JSON output)
   │                                   returns a layout: wall centre-lines, openings on walls,
   │                                   room polygons, identified objects with categories
   ▼
js/layout.js  cleans the geometry (joins corners, straightens near-straight walls, merges duplicates,
              cuts doors/windows into their walls), rasterises floors, assigns rooms, IDs and spawn
   ▼
js/scene.js   renders it with three.js (angled walls, rotated objects, per-room floor materials, 3D models
              for beds, sofas, tables, chairs, desks, racking, toilets, showers, cars, stairs…)
```

Without the server (opening `index.html` directly or on static hosting), the app falls back to the original **offline analyser** (`js/analysis.js`), which uses classical computer vision in the browser.

## Run it

Requires Node.js 18 or later.

```bash
npm install
ant auth login      # or set ANTHROPIC_API_KEY
npm start           # http://localhost:3000
```

Credentials: the simplest option is `ant auth login` (browser sign-in to a Claude Console account, no key to copy). Alternatively, set an API key from the Claude Console in `ANTHROPIC_API_KEY`. The server checks the credentials when it starts and again on each health check, so signing in later works without a restart.

| Environment variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Interface to bind. Local only by default, because every request spends your Claude credits. |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Model used for layout extraction |
| `CLAUDE_EFFORT` | `high` | `low` / `medium` / `high` / `xhigh` / `max`: more effort is slower but more accurate on complex drawings |
| `CORS_ORIGIN` | (none) | Set to a site's origin to let that site call the API from a browser |

`npm test` runs offline checks of the layout converter (no API calls).

## API

### `POST /api/analyze`

Send **any one** of these:

```bash
# an image file (PNG, JPEG, WebP, GIF) – options in the query string
curl -X POST "http://localhost:3000/api/analyze?env=house&widthM=14" \
     -H "Content-Type: image/png" --data-binary @plan.png

# a PDF drawing or an SVG
curl -X POST http://localhost:3000/api/analyze -H "Content-Type: application/pdf" --data-binary @plan.pdf
curl -X POST http://localhost:3000/api/analyze -H "Content-Type: image/svg+xml" --data-binary @plan.svg

# just a description
curl -X POST http://localhost:3000/api/analyze -H "Content-Type: text/plain" \
     --data "Office, 30 x 18 m: open-plan desks for 40, 3 meeting rooms, kitchen, 2 WCs, reception"

# JSON (image as a data URL or base64, plus optional notes and options)
curl -X POST http://localhost:3000/api/analyze -H "Content-Type: application/json" \
     -d '{"image":"data:image/jpeg;base64,...","text":"ground floor only","env":"auto","wallH":3}'
```

| Option | Meaning |
|---|---|
| `text` | Description of the space (enough on its own), or notes about the image |
| `env` | `house`, `office`, `warehouse`, `factory`, `generic`; omit to let Claude decide |
| `widthM` | Real width of the whole image in metres (overrides the scale Claude reads from the drawing) |
| `wallH` | Wall / ceiling height in metres |
| `format` | `both` (default), `layout` or `project` |
| `stream=1` | Query flag: stream NDJSON progress lines, then `{"type":"result",…}` |

Response:

```jsonc
{
  "layout":  { "input_type": "floor_plan", "environment": "house", "units": "px", "metres_per_unit": 0.02,
               "walls": [...], "openings": [...], "rooms": [...], "objects": [...], "notes": [...] },
  "project": { "grid": {...}, "floor": [...], "rooms": [...], "objects": [...], "cats": [...], "spawn": {...},
               "assumptions": [...] },          // load directly into the viewer
  "meta":    { "model": "claude-opus-5-5", "usage": {...}, "ms": 41234 }
}
```

`GET /api/schema` returns the JSON schema Claude's layout follows; `GET /api/health` reports whether Claude is available.

A typical floor plan takes from 30 seconds to a couple of minutes. Requests use adaptive thinking, structured outputs (the reply always matches the schema) and server-side refusal fallbacks (`fallbacks: "default"`).

## What is measured and what is estimated

Plans give reliable footprints, but not heights: wall heights come from the drawing if shown, otherwise from typical values. Scale comes from your width if given, otherwise from dimension labels or standard object sizes, and the project says which. Photos, renders and text descriptions produce the AI's best reconstruction or design, and every project lists its assumptions in **Info**.
