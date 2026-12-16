# Rework Plan — Grid, Content, Bindings

Status: **Phases 0–7 done** (see §12.1). Branch: `working/inspiring-einstein-nc4ogm`.

This document describes the redirection of Dither Studio from a set of fixed output modes
(ASCII, pixel, vector, print) into one general tool:

> **An image is sampled on a grid. Every cell becomes a small record of values. Each cell
> draws a piece of content, and the user links sampled values to properties of that
> content.**

Pixelate, ASCII, halftone, mosaic and engraving are not features anymore. They are
*recipes*: a grid, a content type, and a few links.

| look | grid | content | links |
|---|---|---|---|
| Pixelate | square | filled square | color ← cell color |
| ASCII | rect (monospace aspect) | glyph set | glyph ← brightness |
| Halftone | square, rotated 45° | circle | size ← darkness |
| Color halftone | 3 layers, different angles | circle | size ← cyan / magenta / yellow amount |
| Mosaic | square | image set | image ← nearest color |
| Engraving | brick | line | thickness ← darkness, angle ← edge direction |
| Pointillism | scatter | circle, scale 1.8 | color ← cell color, rotation ← random |

---

## 1. Goals and non-goals

### Goals

1. **One pipeline, four ideas:** Source → Grid → Samples → Content + Bindings → Render.
   Each stage is independent, so you can change one without touching the others.
2. **Anything can be cell content**: solid shapes, glyphs, image sets. Content may be
   larger than its cell and overlap its neighbors.
3. **Links can be anything from trivial to expressive.** "Size follows brightness" takes
   one click. "Size is brightness times saturation, posterized to 4 steps, dithered"
   takes a few more, and nobody has to write code to get there.
4. **Grid shapes come from presets** (square, hex, brick, radial…), each tunable.
5. **Dithering stays**, and works as an operation on sampled values.
6. **Layers are in the data model from day one.** The first UI shows one layer.
7. **Live performance:** changing a link redraws at interactive rates up to ~100k cells.
   Export works up to ~1M cells.

### Non-goals (for now)

- 3D model source, synth wave field, particles: **parked**.
- Vector beam mode, PRINT / CMYK separation, Fast CMYK: **parked**. A color halftone can be
  built from layers, and press-accurate separation can come back later as an export.
- CRT post-processing (glow, chroma, scanlines): **parked**.
- Video and animation: **later**. The design must not block them (see §11).
- Node-graph editor: **not planned**. Bindings use a linear "chain" UI (§6), which covers
  the need without the learning curve of a graph editor.

---

## 2. Vocabulary

Words used in the UI and in code, so users and code read the same.

| term | meaning |
|---|---|
| **Source** | The input image, with crop and framing. |
| **Grid** | How the canvas is divided into cells. Built from a *preset* plus parameters. |
| **Cell** | One grid element: a center, a size, a rotation, a footprint polygon, and a logical (row, col) address. |
| **Channel** | A value read for every cell: brightness, hue, red, edge strength, position… Raw channels come from sampling. *Derived channels* are user-named formulas. |
| **Content** | What gets drawn in each cell: a shape, a glyph from a set, an image from a set. |
| **Property** | A drawable attribute of the content: size, rotation, color, opacity, offset, choice… |
| **Link** (binding) | What drives a property: a constant, or a channel passed through a chain of steps. |
| **Step** | One operation in a link's chain: invert, curve, steps, dither, combine, randomize… |
| **Knob** | A user-defined slider whose value can be used in any formula. |
| **Layer** | One grid + one content + its links, composited onto the canvas. |
| **Recipe** | A saved layer or project configuration: "Halftone", "ASCII", "Mosaic". |

---

## 3. Pipeline overview

```
 ┌──────────┐   ┌────────┐   ┌──────────┐   ┌────────────┐   ┌──────────┐   ┌──────────┐
 │  Source  │──►│ Adjust │──►│ Sampling │──►│  Channels  │──►│ Bindings │──►│ Instances│──► Render (WebGL2)
 │ image +  │   │ (image │   │ grid ×   │   │ raw +      │   │ per prop │   │ per cell │──► Export PNG
 │ framing  │   │ level) │   │ footprint│   │ derived    │   │ chains   │   │ SoA bufs │──► Export SVG
 └──────────┘   └────────┘   └──────────┘   └────────────┘   └──────────┘   └──────────┘
       ▲             ▲            ▲  ▲             ▲               ▲              ▲
     file         tone,         grid  sampling   formulas,       links,        content,
     crop         filters       spec  mode       dither          knobs         draw order
```

Each stage is a **pure function of its inputs plus a cache**. The engine keeps a key
(hash of the relevant config) for each stage and re-runs only the stages whose inputs
changed:

| user changes… | re-runs from |
|---|---|
| source file, crop, framing | Source |
| tone, levels, blur | Adjust |
| grid preset, cell size, angle, jitter | Sampling |
| a derived channel's formula, a dither setting | Channels (only that channel and what depends on it) |
| a link, a knob | Bindings (only affected properties) |
| content color constant, draw order, blend | Instances |
| zoom / pan of the viewport | Render only |

The two hot paths are dragging a knob and editing a link. These must never re-sample the
image.

---

## 4. Stages in detail

### 4.1 Source

- Input: an image (PNG, JPG, WebP, GIF first frame, AVIF). Drag-drop, paste, file picker.
- **Reused:** media loading, crop marquee (`CropOverlay.tsx`), `computeMediaFraming` and
  the normalized-crop logic from `mediaRenderer.ts`. These are proven code and fit as is.
- The decoded image is kept at full resolution as an `ImageBitmap`. A **working copy** is
  made at most `2048` px on the long edge for interactive work (a summed-area table of a
  4096 px image takes about 540 MB; 2048 px takes about 135 MB). Export may use up to `4096` px, as linear-light `Float32Array` RGBA. Sampling
  reads from the working copy. Export can read the full-resolution image if a cell is
  smaller than one working pixel.

**Output canvas.** The output has its own size: `outputWidth × outputHeight`, with the
source's aspect after the crop by default. Grid and content are measured in **output
units** (pixels of the output at 1×). The source is mapped onto the output by the framing
transform. Output size changes do not move cells relative to the image.

### 4.2 Adjust (image level)

Tone and spatial controls applied to the working image **before** sampling:

- exposure / contrast, tone curve, levels (+ auto levels), shadows / highlights, invert
- denoise, blur, sharpen
- saturation, channel mixer

**Why before sampling and not on cells:** in the old pipeline these ran on the grid buffer,
which only worked because the grid was always a rectangle. Here the grid can be hex,
radial or scattered. Doing them on the image keeps them independent from the grid, and
they keep the same meaning when the user switches presets.

**Reused:** the maths from `rasterEngine.ts` steps 2–3, and `autoLevels.ts`. These are
written for one channel on a `cols × rows` buffer, so they work on an image buffer
unchanged. The UI from `ImageAdjustControls.tsx` (curve editor, levels with histogram).

**Cost:** pointwise ops on a 4096 px image are ~16M pixels. Do them on the GPU as a
fragment-shader pass over the working texture (tone curve as a 256-texel LUT texture).
Spatial filters run on a lower-resolution copy when the cell size is large (a blur radius
smaller than a cell is invisible). CPU fallback reuses the existing code.

### 4.3 Grid

A grid preset generates a **cell list**. All presets produce the same structure, so nothing
downstream knows which preset was used.

**Presets (v1):**

| preset | description | parameters |
|---|---|---|
| `square` | regular square cells | size |
| `rect` | rectangular cells | size, aspect (presets: 1:1, monospace ≈ 0.6, 2:1) |
| `hex` | hexagons, pointy or flat top | size, orientation |
| `brick` | rows shifted by a fraction | size, aspect, shift (0–1) |
| `diamond` | square grid rotated 45° | size |
| `triangle` | alternating up/down triangles | size |
| `radial` | rings × sectors around a center | ring count, sector count (fixed or growing with radius), center |
| `scatter` | blue-noise random points (Poisson disk), Voronoi footprints | density, seed |

**Common parameters** on every preset: global rotation, offset (x, y), and *jitter*
(random displacement of centers, seeded). Jitter on `square` gives a hand-made look
without needing `scatter`.

**Cell size is set as "columns across"** in the UI (easier than pixels), stored as an
output-unit size. Changing output size keeps the same column count.

**The cell list** (structure of arrays, see §7.2):

- `cx, cy`: center, output units
- `w, h`: nominal size (content scale 1.0 = this size)
- `angle`: cell rotation (grid rotation, plus per-cell for radial)
- `footprint`: polygon used for sampling (rect, hex, triangle, Voronoi cell…)
- `row, col`: **logical address**. See below.
- `u, v`: normalized position on the canvas, 0–1

**The logical raster.** This is how existing dithering and neighbor-based steps keep
working on non-square grids. Every preset except `scatter` maps to a 2D index:

- `square`, `rect`, `diamond`: obvious.
- `hex`, `brick`: offset rows. Row `r` is a horizontal strip, `col` counts along it.
- `triangle`: rows, with `col` alternating up and down.
- `radial`: `row` = ring, `col` = sector. With "growing" sectors, outer rings have more
  columns; the raster is ragged and padded with empty cells (the `-1` transparent
  sentinel, already handled by all dither code).

For `scatter`, the logical raster is built by sorting points into rows of roughly one cell
height, which is good enough for error diffusion to look right. Neighbor-based steps use
a k-nearest-neighbor list instead.

The result: **`applyDitherAlgorithm(src, dest, cols, rows, …)` is reused as is** on any
grid, through a `cellIndex ↔ (row, col)` mapping.

**Cells outside the image.** Cells whose footprint is entirely outside the framed source
are dropped (or kept as transparent, per a setting). Cells partly outside sample only the
inside part and report a `coverage` channel.

### 4.4 Sampling

For each cell, read the image under its footprint.

**Sampling mode** (per layer):

| mode | what it reads | when it's useful |
|---|---|---|
| `area` (default) | average over the footprint | correct, smooth; standard pixelate |
| `center` | the single pixel at the center | crisp, aliased, retro |
| `gaussian` | weighted average, adjustable softness | smooth halftones |
| `min` / `max` | darkest / brightest in footprint | keep thin lines alive at large cell sizes |

**How `area` is fast for any shape:**

- Axis-aligned rectangles (square, rect, brick, unrotated): a **summed-area table** of the
  working image gives the exact average in O(1) per cell. One SAT per channel group
  (RGB + alpha), built once per source/adjust change.
- Every other footprint (rotated, hex, triangle, Voronoi): **supersampling**. Place N
  stratified points inside the footprint polygon (N grows with cell area, 4–64) and read
  them from a **mip pyramid** of the image at the level matching the point spacing. This
  is accurate to the eye and costs a fixed amount per cell.

Both run on the CPU in a worker. GPU sampling (render footprints to a float target) is a
later optimization if profiles demand it.

**Averaging happens in linear light**, then converts back. Averaging sRGB values directly
makes pixelated edges too dark.

### 4.5 Channels

**Raw channels**, computed lazily (only those a formula actually uses):

| group | channels | notes |
|---|---|---|
| Color | `color` (RGB), `red`, `green`, `blue`, `alpha` | |
| Perceptual | `brightness`, `darkness`, `hue`, `saturation`, `chroma` | from **OKLab / OKLCH**, which matches how people see. `brightness` = OKLab L. `darkness` = 1 − brightness, because halftone users think in ink. |
| Ink | `cyan`, `magenta`, `yellow`, `black` | naive CMYK from RGB; makes color halftone a 3–4 layer recipe |
| Structure | `detail` (local contrast: standard deviation in footprint), `edge` (gradient magnitude), `edgeAngle` | edge computed on the image, so it works on any grid |
| Position | `x`, `y` (0–1), `row`, `col`, `index`, `distanceToCenter`, `angleToCenter` | for gradients and radial effects that ignore the image |
| Random | `random` (stable per cell, seeded), `noise` (smooth 2D noise at a scale) | |
| Coverage | `coverage` | fraction of footprint inside the image |

All numeric channels are normalized to **0–1** (angles too: 0–1 = 0–360°). One range
everywhere means a link never needs to know where a value came from.

**Derived channels** are named formulas the user defines once and reuses in several links,
e.g. `inkMix = darkness * 0.7 + edge * 0.3`. They are listed with raw channels in every
picker. They are where **"dithering in the sampling stage"** lives: a derived channel
`ditheredBrightness = dither(brightness, Atkinson, 4 levels)` is computed once and can
drive size on one layer and glyph choice on another.

Each channel exposes a **histogram** (256 bins, computed with it), shown in link editors so
the user sees the distribution they are mapping.

### 4.6 Content

A layer has one **content type**. All content types reduce to the same thing at render
time: **a textured or signed-distance quad per cell** (§8). That's what makes one renderer
enough.

| type | what it is | choice among… | source of shapes |
|---|---|---|---|
| `shape` | one primitive | – | analytic SDF in shader |
| `shapeSet` | several primitives | shapes, ordered by ink coverage | analytic SDF |
| `glyphs` | characters from a string, in a font | characters, ordered by coverage | SDF atlas from the font |
| `images` | a set of user images | images, ordered by brightness, or matched by color | texture array |

**Shapes (v1):** square, rounded square (roundness), circle, ellipse, ring (thickness),
line (thickness), cross, triangle, diamond, star (points, inner radius), polygon (sides).
Later: custom SVG path → SDF atlas, same path as glyphs.

**Glyphs:** a character string plus a font (system fonts, the existing terminal font
stack, uploaded `.ttf`/`.woff2`). **Reused:** the 18 built-in charsets become glyph-set
presets. Two improvements over today:

- Glyphs are no longer tied to monospace advance widths. Each glyph is centered in its
  cell, so CJK, emoji (as images) and any font work.
- **Auto ordering:** coverage is measured by rendering each glyph, so any user string is
  sorted dark → light automatically (with a "keep my order" option).

**Images (mosaic):** user drops a folder or many files. For each image the tool stores a
thumbnail (128 px default, 256 for export), mean color (OKLab), mean brightness, and a
2×2 or 3×3 color layout (for better matching). Images are center-cropped to the cell's
aspect, with a setting for fit vs fill.

**Properties** (all bindable; the UI shows only those that make sense for the content):

| property | type | default | notes |
|---|---|---|---|
| `visible` | bool | true | a link here is a threshold: "draw only if brightness > 0.2" |
| `choice` | number 0–1 | 0 | which item of a set; 0–1 maps over the ordered set |
| `size` | number | 1.0 | uniform scale, relative to the cell. **>1 overlaps neighbors.** |
| `width`, `height` | number | 1.0 | non-uniform scale, multiplied with size |
| `rotation` | angle | 0 | relative to the cell angle |
| `offsetX`, `offsetY` | number | 0 | in cell units |
| `color` | color | white | fill / glyph color / image tint |
| `tintAmount` | number | 0 | images only: 0 = original, 1 = fully tinted |
| `opacity` | number | 1 | |
| `strokeWidth`, `strokeColor` | number, color | 0 | shapes and glyphs, via SDF |
| shape-specific | number | – | roundness, ring thickness, star points, polygon sides |
| `order` | number | – | draw order key (§4.8) |

Background color (or transparent) is set on the canvas, not per layer.

### 4.7 Bindings

Each property holds either a **constant** or a **link**. A link is an expression tree
(§5) that evaluates to the property's type for every cell.

Type adapters keep this friendly:

- **number → color**: through a **gradient** (reuses `NToneRampEditor`). Brightness through
  a black→white gradient is grayscale; through a palette it is a duotone.
- **color → number**: automatic via brightness, with a hint shown in the UI.
- **color → color with a palette**: snap to nearest palette color in OKLab, optionally
  dithered. **Reused:** `BUILTIN_PALETTES`, `PaletteQuantizer`, and the palette UI.
- **number → choice**: maps 0–1 onto the ordered set.
- **color → choice** ("match"): picks the set item with the nearest mean color. For
  mosaics this is the main mode, with options:
  - *variety*: penalize reusing the same image in a neighborhood
  - *dither*: error-diffuse the color mismatch to neighbors (the old `PaletteQuantizer`
    idea, with images as the palette); gives mosaics much more apparent detail.

### 4.8 Instances, overlap and draw order

Bindings produce one **instance** per visible cell: transform, color, opacity, set index,
shape params. Stored as packed typed arrays, uploaded to the GPU as-is.

When content overlaps, order matters. **Draw order** per layer:

| order | effect |
|---|---|
| grid (default) | row by row, predictable |
| reverse grid | |
| by value (any channel or formula) | e.g. biggest on top, darkest on top |
| random (seeded) | organic, painterly |

Sorting is a CPU radix sort of instance indices on a quantized key, ~1 ms for 100k cells.

**Blending inside a layer:** normal (premultiplied alpha), multiply, screen, add. Multiply
is what makes overlapping colored circles look like ink.

---

## 5. Expression model

Every link, derived channel and conditional is the same thing: an **expression tree**.
The text formula, the chain-of-steps UI, and saved files are three views of one structure.

### 5.1 Language

Small, safe, typed. No loops, no user JavaScript.

- **Types:** `number`, `color`, `bool`. Numbers are usually 0–1 but not forced to be.
- **Values:** literals (`0.5`, `#ff8800`), channels (`brightness`), derived channels by
  name, knobs (`knob.contrast`).
- **Operators:** `+ - * /`, comparisons, `and or not`, `if a then b else c`.
- **Functions** (all have plain-language names in the UI):

| function | plain name | what it does |
|---|---|---|
| `invert(x)` | Invert | `1 - x` |
| `map(x, inLo, inHi, outLo, outHi)` | Remap range | linear remap with clamping |
| `curve(x, points)` | Curve | monotone spline, the existing tone-curve code |
| `steps(x, n)` | Steps | posterize into n levels |
| `dither(x, algo, n, params)` | Dither | **spatial**; the 44 existing algorithms |
| `smooth(x, radius)` | Smooth with neighbors | **spatial**; average over neighbor cells |
| `contrast(x, amount)`, `gamma(x, g)` | Contrast, Gamma | |
| `mix(a, b, t)` | Blend between | |
| `min`, `max`, `avg` | Weaker of, Stronger of, Average of | |
| `clamp`, `abs`, `pow`, `sin`, `cos` | | for formula users |
| `random(seed)`, `noise(scale)` | Randomness | stable per cell |
| `gradient(x, stops)` | Gradient | number → color |
| `palette(color, name, dither?)` | Snap to palette | color → color |
| `rgb(r,g,b)`, `hsl(h,s,l)` | | build a color |
| `brightnessOf(color)`, `hueOf(color)`… | | read a color |

### 5.2 Evaluation: fields, not cells

Expressions are evaluated **over all cells at once**: each node produces a
`Float32Array` (or 3 for colors) of length `cellCount`. This matters because two of the
most useful steps, `dither` and `smooth`, need neighboring cells and can't run per cell.

To keep it fast:

1. **Type-check** and **constant-fold** the tree (a knob counts as a constant per frame).
2. **Fuse** each maximal pointwise subtree into one generated JavaScript loop.
   The code is generated from the validated tree, never from user text, so it is safe to
   compile with `new Function`. One loop over 100k cells with ~10 ops takes < 1 ms.
3. **Spatial nodes** (`dither`, `smooth`, `palette` with dither, `match` with variety)
   are barriers: their inputs are computed as full fields, then the spatial op runs on the
   logical raster (§4.3).
4. **Memoize** by structural hash: two properties that use `invert(brightness)` compute it
   once. Derived channels are just named nodes in this cache.
5. **Dependency tracking:** each property knows which channels, derived channels and knobs
   it reads, so a knob drag re-evaluates only the affected properties and sampling
   computes only channels that something reads.

Later option: compile pointwise subtrees to GLSL and evaluate on the GPU. The design
doesn't depend on it.

### 5.3 Errors

Errors are reported in plain language, attached to the step that caused them:
"*Color* can't be used here, this needs a number. Use *Brightness of* to convert it.",
"Unknown name *brigtness*. Did you mean *brightness*?". An invalid link renders as its
last valid version (with a warning badge), never as a blank canvas.

---

## 6. Link editor UX (for non-engineers)

The main design problem: expressive formulas without asking anyone to write code. The
answer is **three levels of the same thing**, from simple to advanced, each fully usable on
its own.

### Level 1 — Link (one click)

Every property row in the inspector has a value control (slider, color, dropdown) and a
**link button** (chain icon). Clicking it shows a source picker with icons and plain names,
grouped: *Light* (brightness, darkness), *Color* (color, hue, saturation, red…),
*Structure* (detail, edges, edge direction), *Position*, *Random*, *Your channels*, *Knobs*.

Picking a source creates a link with a sensible default mapping for that property:
`size ← darkness` maps 0–1 to 0–1.2; `rotation ← edgeAngle` maps to 0–360°; `color ← color`
is direct. Most users stop here.

### Level 2 — Chain of steps

Expanding a link shows it as a **vertical chain of cards**, read top to bottom, like a
recipe or an effects rack:

```
┌───────────────────────────────┐
│ ● Brightness            [▾]   │   source, with a mini histogram
├───────────────────────────────┤
│ ↕ Invert                [×]   │
├───────────────────────────────┤
│ ⨯ Combine with Saturation     │   how: [Multiply ▾]  (Multiply · Average ·
│                         [×]   │        Stronger of · Weaker of · Add · Blend 30%)
├───────────────────────────────┤
│ ╱ Curve        [curve editor] │   reuses the tone curve widget
├───────────────────────────────┤
│ ▦ Dither  Atkinson, 4 levels  │
├───────────────────────────────┤
│ ⇥ Output range   0.2 → 1.5    │   always last; shows units of the property
└───────────────────────────────┘
            [+ Add step]
```

- **"+ Add step"** offers the step catalog with a one-line description and a tiny
  before/after icon for each.
- Steps can be reordered by drag, disabled (eye toggle) to compare, and removed.
- **Each card shows a mini histogram of the values coming out of it**, so the user sees
  what each step does to the distribution.
- **Hovering a card previews its output on the canvas** as a grayscale heat map over
  the cells. That's how people learn what "edge" or "detail" means: they see it.
- "Combine with…" is how two channels get mixed without parentheses. Its second input
  can itself be expanded into a sub-chain (indented), which covers most real formulas.

### Level 3 — Formula

A **"Formula" tab** shows the same link as text, e.g.
`map(dither(curve(invert(brightness) * saturation, …), atkinson, 4), 0, 1, 0.2, 1.5)`.
With autocomplete, inline errors, and the function names from §5.1.

**Round-trip rule:** any chain converts to a formula. A formula converts back to a chain
when it has the chain's shape (a source, then steps, each step's extra inputs being
sub-chains). If it can't (e.g. `if` with different branches), the chain view shows a single
"Custom formula" card, still editable as text and still previewable. Nothing is lost.

### Knobs

Any number field in a step can be turned into a **knob** (right-click → "Make this a
knob"). Knobs appear as a short list of named sliders at the top of the panel. That's how a
recipe exposes "the 3 things worth tweaking" (e.g. *dot gain*, *angle*, *detail*) to someone
who will never open the chain.

### Why not a node graph

A node graph is more general but asks users to think in wiring. The chain matches how
people describe the effect in words ("take the brightness, flip it, make it harder, then
dither it"), and with "Combine with" plus sub-chains it reaches nearly everything a graph
would for this use. The formula tab covers the rest.

---

## 7. Data model

### 7.1 Project document (persisted, shared, undoable)

Plain JSON, versioned, every field optional with a default, so old files keep loading
(the same rule the current share links follow).

```ts
interface Project {
  version: 2;
  source: SourceSpec;
  adjust: AdjustSpec;               // image-level tone and filters (§4.2)
  canvas: CanvasSpec;
  knobs: Knob[];
  channels: DerivedChannel[];       // user-named formulas, shared by all contents
  grids: GridLayer[];               // bottom to top, at least 1 grid with 1 content, max 8 contents total
}

interface SourceSpec {
  kind: 'image';                    // 'video' later
  assetId: string;                  // key into the local asset store (IndexedDB)
  crop?: NormalizedRect;            // absent = full frame (existing rule)
  framing: { fit: 'contain' | 'cover' | 'stretch'; scale: number;
             offsetX: number; offsetY: number; rotation: number;
             flipX: boolean; flipY: boolean };
}

interface CanvasSpec {
  width: number; height: number;    // output units
  background: Color | 'transparent';
}

interface GridLayer {
  id: string;
  name: string;                     // "Grid 1", "Grid 2"… by default
  visible: boolean;                 // hides all its contents
  grid: GridSpec;
  sampling: SamplingSpec;
  contents: ContentLayer[];         // bottom to top, at least 1
}

interface ContentLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;                 // how it composites onto everything below it
  content: ContentSpec;
  props: Partial<Record<PropertyId, PropValue>>;  // absent = content default
  order: DrawOrder;
  innerBlend: BlendMode;            // how this content's own instances overlap
}

type GridSpec =
  | { preset: 'square' | 'diamond'; columns: number } & GridCommon
  | { preset: 'rect'; columns: number; aspect: number } & GridCommon
  | { preset: 'hex'; columns: number; orientation: 'pointy' | 'flat' } & GridCommon
  | { preset: 'brick'; columns: number; aspect: number; shift: number } & GridCommon
  | { preset: 'triangle'; columns: number } & GridCommon
  | { preset: 'radial'; rings: number; sectors: number; growSectors: boolean;
      center: Vec2 } & GridCommon
  | { preset: 'scatter'; density: number } & GridCommon;

interface GridCommon {
  rotation: number;                 // degrees
  offset: Vec2;                     // fraction of a cell
  jitter: number;                   // 0–1
  seed: number;
  outside: 'drop' | 'transparent';
}

interface SamplingSpec {
  mode: 'area' | 'center' | 'gaussian' | 'min' | 'max';
  softness?: number;                // gaussian only
}

type ContentSpec =
  | { type: 'shape'; shape: ShapeKind }
  | { type: 'shapeSet'; shapes: ShapeKind[]; order: 'coverage' | 'manual' }
  | { type: 'glyphs'; chars: string; font: FontRef; order: 'coverage' | 'manual' }
  | { type: 'images'; setId: string; fit: 'fill' | 'fit'; order: 'brightness' | 'manual' };

type PropValue =
  | { kind: 'const'; value: number | Color | boolean }
  | { kind: 'link'; expr: Expr };

interface DerivedChannel { id: string; name: string; expr: Expr; }
interface Knob { id: string; name: string; value: number; min: number; max: number; }

type DrawOrder =
  | { by: 'grid' | 'reverse' }
  | { by: 'random'; seed: number }
  | { by: 'value'; expr: Expr; descending: boolean };
```

**Expression tree** — the persisted form of every formula:

```ts
type Expr =
  | { op: 'num'; value: number }
  | { op: 'color'; value: Color }
  | { op: 'channel'; id: ChannelId }          // raw: 'brightness', 'hue', …
  | { op: 'derived'; id: string }            // DerivedChannel.id
  | { op: 'knob'; id: string }
  | { op: 'call'; fn: FunctionId; args: Expr[]; params?: Record<string, unknown>;
      disabled?: boolean }                   // disabled = pass first arg through
  | { op: 'binary'; operator: '+' | '-' | '*' | '/' | '<' | '>' | 'and' | 'or';
      a: Expr; b: Expr }
  | { op: 'if'; cond: Expr; then: Expr; else: Expr };
```

The chain UI is a *view* of this tree: a chain is a nested `call` whose first argument is
the previous step. `disabled` is stored on the node so toggling a step off keeps its
settings.

**Assets** (source images, image sets, uploaded fonts) are stored in IndexedDB by content
hash, referenced by id. The project JSON stays small. Share links carry the project but
not the assets (same limitation as today: the recipient brings their own image). Image
sets and fonts can be exported as a `.zip` bundle with the project (`zip.ts` is reused).

**Undo/redo:** the document is immutable; each edit produces a new version. History stores
structural patches (JSON-patch style) with coalescing for slider drags, so a drag is one
undo step.

### 7.2 Runtime structures (engine-internal, not persisted)

All structure-of-arrays, reused between frames, reallocated only when cell count changes
(the same rule as the current `rasterEngine` buffers).

```ts
interface CellBuffer {
  count: number;
  cx: Float32Array; cy: Float32Array;    // centers, output units
  w: Float32Array;  h: Float32Array;     // nominal size
  angle: Float32Array;
  row: Int32Array;  col: Int32Array;     // logical raster address
  rasterCols: number; rasterRows: number;
  rasterToCell: Int32Array;              // (row*cols+col) → cell index, -1 = empty
  footprint: FootprintBuffer;            // kind per preset + vertex data for polygons
  neighbors?: { offsets: Int32Array; ids: Int32Array };  // CSR, scatter only
}

interface ChannelStore {                 // lazy, keyed by ChannelId or expr hash
  get(id: string): Float32Array | ColorField;
  histogram(id: string): Uint32Array;    // 256 bins
}

interface InstanceBuffer {               // one per layer, uploaded as GPU attributes
  count: number;
  data: Float32Array;                    // interleaved: x, y, sx, sy, rot, r, g, b, a,
                                         // setIndex, strokeW, sr, sg, sb, p0, p1
  drawOrder: Uint32Array;
}
```

### 7.3 Application state

`App.tsx` is a 4.8k-line component today. The rework separates:

- **Document store**: the `Project` + undo history. Small custom store on
  `useSyncExternalStore` (no new dependency needed), with selectors so a panel only
  re-renders when its slice changes.
- **UI state**: selection, open panels, viewport zoom/pan, hovered step for preview.
  Not undoable, not shared.
- **Engine**: subscribes to the document, owns caches and the worker, pushes instance
  buffers to the renderer. Not React.

---

## 8. Rendering — decision

**WebGL2, with a small custom renderer (not three.js). One instanced draw call per
layer.** Export to SVG is a separate CPU writer reading the same instance buffers.

### Why

| option | verdict |
|---|---|
| Canvas 2D | Too slow past ~20k overlapping, rotated, tinted items; no per-instance image tint. Fine for SVG-like preview only. Rejected for the main view. |
| SVG / DOM | Same, worse. Kept as an **export format** only. |
| **WebGL2** | Supported everywhere that matters. Instancing draws 100k–1M quads per frame easily. SDF gives crisp shapes and glyphs at any zoom. **Chosen.** |
| WebGPU | Now broadly available and would allow GPU sampling with compute shaders, but adds platform risk for no v1 gain: the workload is simple instanced quads. The renderer sits behind an interface so a WebGPU backend can come later. |
| three.js | Already a dependency (for the 3D source), but its scene graph is overhead for one instanced quad shader. It leaves with the parked 3D source. |

### How

- **One quad, one shader per content type**, drawn with `drawArraysInstanced`. Per-instance
  attributes come straight from `InstanceBuffer`.
- **Shapes:** analytic signed-distance functions in the fragment shader (circle, rounded
  box, ring, line, star, polygon…). Antialiasing from `fwidth`, so edges stay sharp at any
  zoom. Stroke is a second distance band. No textures needed.
- **Glyphs:** a single-channel **SDF atlas** generated in the browser from the font (render
  each glyph large on a canvas, run a distance transform). Rebuilt only when the
  character string or font changes. Same shader path as shapes, sampling the atlas
  instead of computing the distance.
- **Images:** a `TEXTURE_2D_ARRAY` of thumbnails (128 px, mipmapped) with layer index per
  instance. Tint by mixing with the instance color. For export, a 256 px or full-res array
  is built.
- **Layers:** each layer renders to its own framebuffer, then a composite pass applies layer
  opacity and blend modes (normal, multiply, screen, overlay, add, difference). With one
  layer the framebuffer is skipped.
- **Viewport:** pan/zoom is a uniform; zooming doesn't re-run any stage. Optional overlays
  drawn by the same renderer: grid lines, the source image underneath (with opacity),
  heat-map preview of a link step.
- **Context loss** is handled by rebuilding GPU resources from the engine's caches.

### Export

- **PNG** at any size: render offscreen in tiles (to stay under `MAX_TEXTURE_SIZE`) and
  stitch. 300 dpi poster sizes are possible.
- **SVG**: written on the CPU from instance buffers. Shapes → `<circle>`, `<rect>`, `<path>`;
  glyphs → `<text>` with the font referenced, or converted to paths for fidelity;
  images → `<image>` declared once in `<defs>` and placed with `<use>`. Draw order and
  blend modes (`mix-blend-mode`) are preserved.
- **Project file** (`.json` or `.zip` with assets).
- Later: video / GIF (reusing `gif.ts`, `video.ts`) when time-based sources come back.

---

## 9. Threads and performance

**Workers.** Source decoding, adjust (CPU path), sampling, channel and binding evaluation
run in **one engine worker**. Results go back as transferable `ArrayBuffer`s. The main
thread only does UI and WebGL draws, so the UI never stutters during re-sampling.

Rules to keep the worker responsive:
- **Latest-wins:** a new request cancels the stale one between stages.
- **Progressive results:** on a slow resample, a coarser preview (¼ the cells) is shown
  first, then the full grid.

**Budgets** (mid-range laptop, 100k cells):

| operation | target |
|---|---|
| knob drag / link edit → new frame | < 16 ms |
| grid parameter change → new frame | < 60 ms |
| new source image → first frame | < 300 ms |
| redraw on pan/zoom | < 4 ms |

These are checked with a small benchmark script on fixed images, not by feel.

---

## 10. What happens to the current code

The current app keeps running on `main` and on studio.pantoine.com. The rework lives on
this branch until it can replace it.

### Kept and moved into the new structure (with `git mv` to keep history)

| module | new role |
|---|---|
| `ditherAlgorithms.ts` | the `dither` step, unchanged API, run on the logical raster |
| `autoLevels.ts`, tone / levels / curve / filter maths from `rasterEngine.ts` | Adjust stage |
| `palettes.ts` (palettes, `rgbToLab`, `deltaE`, `PaletteQuantizer`) | palette snap, color matching |
| charsets from `renderer.ts` | glyph-set presets |
| `mediaRenderer.ts` framing + crop helpers, `CropOverlay.tsx` | Source stage |
| `mediaMetadata.ts` | Source stage |
| `zip.ts` | project bundle export |
| `share.ts` (encoding mechanism, not the payload) | share links for the new document |
| UI: `controlPrimitives.tsx`, `CollapsibleSection.tsx`, curve + levels widgets from `ImageAdjustControls.tsx`, `NToneRampEditor.tsx`, `DitherAlgorithmPicker.tsx`, `DitherParamControls.tsx`, `PaletteControls.tsx` (parts) | reused in the new inspector |
| `terminal.css` | visual identity (see open questions) |

### Parked (deleted from the branch; recoverable from `main`)

Synth (`renderer.ts` field code, `math.ts`, `SynthControls`), particles, 3D models
(`modelLoader`, `modelRenderer`, `khronos3dModels`, `ModelView*`), vector mode
(`vectorEngine`, `VectorControls`), print (`printEngine`, `printInks`, `fastCmykEngine`,
`separation*`, `PrintControls`), post-processing (`postProcess`, `PostProcessControls`),
auto-resolution, randomizer, and the current `App.tsx` / `AsciiViewport.tsx` /
`rasterEngine.ts` orchestration (their reusable maths is extracted first).

`gif.ts` and `video.ts` are kept in the repo, unchanged, in `src/legacy/`. That folder is
excluded from the type check and the build, because these files import parked modules.
What to do with them is decided at merge time.

### New code

```
src/
  core/                      pure TypeScript, no DOM, unit-tested
    document/                Project types, defaults, migrations, undo history
    grid/                    one file per preset + logical raster + footprints
    sampling/                SAT, mip pyramid, footprint samplers, color spaces (OKLab)
    channels/                raw channel computation, histograms
    expr/                    types, parser, printer, type checker, compiler,
                             function catalog (with UI metadata), chain ↔ tree
    dither/                  ditherAlgorithms.ts (moved)
    adjust/                  tone, levels, filters (extracted)
    content/                 property schemas, set ordering, glyph coverage, image analysis
    instances/               binding evaluation → InstanceBuffer, draw-order sort
  engine/
    worker.ts                stage cache + scheduling (latest-wins)
    engineClient.ts          main-thread API, transfer handling
  render/
    gl/                      context, programs, buffers, textures
    shaders/                 shape SDF, glyph atlas, image array, composite, overlays
    atlas/                   glyph SDF generator
    exportPng.ts, exportSvg.ts
  assets/                    IndexedDB store, image-set import
  ui/
    store/                   document store, selectors
    layout/                  app shell, viewport, panels
    inspector/               grid, sampling, content, properties panels
    links/                   source picker, chain editor, step cards, formula tab
    recipes/                 recipe gallery
    widgets/                 reused primitives
```

**Tests:** the current project has none. The `core/` folder gets **Vitest** unit tests from
the start (grids, samplers, expression parser/compiler/round-trip, dither on non-square
rasters). Recipes get **Playwright screenshot tests** against fixed images, which also catch
renderer regressions.

---

## 11. Designed-for-later (not built, but not blocked)

- **Multiple layers in the UI (built in Phase 7).** 1–8 layers, per-layer grid/content/props, duplicate, reorder, and grid sharing (`Layer.gridFrom?: string`).
- **Cross-layer channels:** a layer reading the result of another (e.g. glyphs avoid where
  big dots are). Needs layer dependency ordering; the field-based evaluator allows it.
- **Video and animation:** sources produce frames; a `time` channel and time-driven knobs.
  Stage caching already makes per-frame cost = sampling + bindings.
- **Custom shapes** from SVG paths (SDF atlas, same path as glyphs).
- **GPU evaluation** of pointwise expressions and GPU sampling (WebGPU compute).
- **Print-quality halftone export** (the parked PRINT work) as a recipe + export option.
- **Adaptive grids:** cell size driven by detail (quadtree), for "more cells where there's
  more detail".

---

## 12. Roadmap

### 12.1 Progress (updated 2026-12-16)

| phase | state | commit |
|---|---|---|
| 0 — Groundwork | done | `077f700` |
| 1 — Pipeline end to end, shape content | done | `0cf240f` |
| 2 — Glyph content, dither and steps, Adjust stage | done | `b840960` |
| 3 — Link editor: chains, knobs, formulas | done | `717427a` |
| 4 — Image-set content, color matching | done | `2bc0fca` |
| 5 — More grid presets, overlap, draw order | done | `6040f39` |
| 5b — UI pass: canvas-first shell, Darkroom look | done | (this commit) |
| 6 — Export | done | `7608fce` |
| 7 — Multiple layers | done | (this commit) |
| 7b — Grid stack | done | (this commit) |

Checks at the end of Phase 3: `tsc -b` clean, `vite build` OK, 562 Vitest tests pass.
Visual checks run in headless Chrome (SwiftShader), not on a real GPU.

Checks at the end of Phase 4: `tsc -b` clean, `vite build` OK, 586 Vitest tests pass.
Visual checks in the built-in browser with 150 synthetic tiles: match, fill, fit, dither,
by choice, and reload from the asset store. The work was split over parallel subagents.

Checks at the end of Phase 5: `tsc -b` clean, `vite build` OK, 673 Vitest tests pass.
Visual checks in the built-in browser: the five new recipes, triangle seams, the grid
and shape drop-downs, the Draw section, and a Game Boy palette link. Four parallel
subagents built grids, shapes, draw order and colour links.

Checks at the end of Phase 5b: `tsc -b` clean, `vite build` OK, 709 Vitest tests pass.
Visual checks in the built-in browser at 1600 × 950: dock and popovers (keys S, 1, 2, 3 — since changed to S, G, C, D —
L), a link opened from the Drive popover moving to the sheet, the sheet tabs, the
before/after compare, the surround swatches, the Looks popover, the hover pop-up on a
step card, and the tools hiding during a canvas drag. Phase 5b was built in two rounds
of parallel subagents: first a three-tab inspector with a source panel, then the
canvas-first shell that replaced it.

**Decisions made during the work (differ from or add to the design above):**

- Interactive working copy is 2048 px, not 4096 px (§4.1): the summed-area table of a
  4096 px image takes about 540 MB.
- The Adjust stage runs on CPU, on a copy sized to the grid (about 8 px per cell,
  512–2048 px), not as a GPU pass yet (§4.2). Tone edits act on OKLab L.
- Glyph size: the largest glyph of a set fills the cell's LONG side (as a monospace font
  fills its line); the glyph quad is square and may overlap neighbours (§4.6).
- Squares are dilated by half a screen pixel so size-1 cells join without seams; all
  drawing is clipped to the canvas (§8).
- `gif.ts` / `video.ts` are kept unchanged in `src/legacy/`, outside the type check.
- Combine steps are stored as `*`, `+`, `-`, `avg`, `max`, `min`, `mix`; `disabled` exists
  on call and binary nodes; step parameters may be knobs (`src/core/expr/chainTypes.ts`).
- Formulas print disabled steps as `name:off(…)` / `off(a * b)`.
- Image sets are stored like source images. Each image is one blob. One JSON manifest
  blob lists the image ids. The hash of the manifest is the `setId`. When images are
  added, the set gets a new id. The old set stays for undo.
- The main thread decodes each image once. It draws a 128 px thumbnail. The image is
  fitted and centred. The empty band is filled by repeating the edge pixels, so mipmaps
  get no dark rim. The thread measures the mean colour in OKLab, averaged in linear
  light. It measures two means: the centre square (for `fill`) and the whole image (for
  `fit`). Thumbnails are cached per image. Adding images analyses only the new images.
  A set holds at most 1024 images.
- "Match" is a content option, not a link adapter. `content.pick` is `match` or `choice`.
  `match` reads the cell colour from the samples. The chain editor has no colour → choice
  step. A content option is easier to find. This differs from §4.7.
- Matching walks the logical raster in serpentine order. `variety` adds a cost for the
  same image within 2 cells. `matchDither` spreads the colour error with Floyd–Steinberg
  weights. Sets above 64 images use a lazy 24³ OKLab bin grid, with the 8 nearest images
  per bin. Smaller sets compare every image.
- New content fields: `pick`, `variety` (default 0.3), `matchDither` (default 0). New
  shape ids 5 (image fill) and 6 (image fit). `p1` holds the tint amount. `setIndex`
  holds the texture-array layer. The renderer reads each image's aspect from a one-row
  R32F texture.
- Tint: `color` is the tint colour. `tintAmount` mixes the image towards it. 0 = image
  only. 1 = flat colour.

- Grids: `brick` shifts odd rows by `shift × cell width`. `diamond` is a staggered
  lattice with a rhombus footprint. `triangle` cells are `2w × √3w` boxes; a down
  triangle is the up polygon turned by π, so one footprint serves both. `radial` cells
  are `ring width × arc length` rectangles turned to face out (an approximation of the
  wedge). With growing sectors, ring r has `round(sectors·(r+½)/(rings−½))` cells, so the
  outer ring has exactly `sectors`; `2π × rings` keeps cells about square.
  `scatter` is Bridson Poisson-disk sampling, seeded, with spacing
  `d = width / (10 + 190·density)`, an octagon footprint, and rows of height d for the
  logical raster. The plan's Voronoi footprints are not built (§4.3).
- Shapes: ids 7–13 (rounded square, ellipse, cross, triangle, diamond, star, polygon).
  `p1` is roundness, thickness or sides; a star packs `points + innerRadius` into p1
  (integer part, fraction). Triangles and diamonds are dilated by half a pixel like
  squares, so they tile with no seams.
- Draw order: the build stage writes the records in draw order
  (`core/instances/order.ts`, a 16-bit counting sort for `by value`, a seeded
  Fisher–Yates for `random`). The background record stays first.
- Inner blend: normal, multiply, screen and add use fixed-function blending on
  premultiplied colour. The background is drawn in a separate call with normal
  blending. `overlay` and `difference` need a read of the target and fall back to
  normal; the UI does not offer them.
- Colour links: gradients take 2–16 stops; `palette(x, colors: [...])` takes 2–32
  colours and picks `colors[floor(x·n)]`, with no blending. Both have presets.
- Recipes reset the draw order and the blend unless they set them. New recipes:
  ENGRAVING, POINTILLISM, INK DOTS, RADIAL, TRIANGLES.

- Phase 5b layout: canvas first. The output fills the window; the tools float over it.
  - Top bar: before/after compare (key B), canvas surround (black, grey, paper; separate
    from the UI theme), and "All settings".
  - Dock at the bottom: Source, Grid, Content, Drive, Looks (keys S, G, C, D, L). Each
    opens a popover above the dock with the main controls only. Escape closes it.
  - Side sheet on the right (default 440 px, 360–720): every setting, in tabs Source,
    1 Grid, 2 Content, 3 Drive; optional settings in "More" areas. Opening it closes the
    popover, so at most two floating layers show. A link editor opened from the Drive
    popover moves to the sheet. One OpenEditorProvider serves both.
  - The floating tools hide while the pointer drags on the canvas.
  - The canvas is still a split tree like Blender, starting with the output alone; the
    tree is saved under `dither-rework:layout-v2`.
  - Compare draws the original with the same affine (`imageToOutput`) the pipeline
    inverts to sample, so the two halves line up.
  - Shell state (popover, sheet, compare, surround) is a module store,
    `src/ui/layout/canvasFirst/uiState.ts`.
- Look: "Darkroom". Near-black, mono type, square corners, 1 px hairlines, no shadows.
  One acid accent (#d4ff3a) only for active, selected and on states and focus rings.
  `src/ui/styles/darkroom.css`, scoped to `.cf-root`, loads last.
- Hovering a step card no longer replaces the main canvas. A 300 px pop-up next to the
  card shows the value map of that step (a second WebGL view, with a 0–1 legend).
- Controls are larger in the inspector and the panes: 40 px rows, 110 px labels, a 28 px
  slider hit area with an 18 px thumb, 32 px number boxes, 13 px text.

**Known limits and debt:**

- Performance above budget: a grid change on a rotated or hex grid at ~100k cells takes
  130–160 ms (supersampled footprints); an Adjust step at ~320 columns takes ~240 ms.
  Levers: GPU Adjust pass (§4.2), coarse preview (§9), GPU sampling.
- The input histogram costs ~165 ms once per new image (full working copy).
- Not implemented yet: sampling modes gaussian / min / max (fall back to area); channels
  detail, edge, edgeAngle, noise; scatter Voronoi footprints; the overlay and difference
  modes for `innerBlend` (layer composite supports all 6 blend modes in Phase 7).
- Gradient stop positions are typed, not dragged. Gradients blend in sRGB, not OKLab.
  The level-1 `readLink` reads two-stop gradients only. The tone-curve card was not tested with a real
  pointer drag.
- Dividers work with a pointer only, not with the keyboard.
- The Drive tab has no Width, Height or Offset rows (no property definitions yet).
- No unit tests for the panel widths or the pop-up placement.
- The framed section wrappers (ContentSection, DrawSection, PropertiesSection,
  KnobsSection, ChannelsSection) may now be unused; clean them up.
- The compare position is not saved, and the original is drawn without mipmaps (it may
  alias at small zoom). ViewportArea re-renders on each pan or zoom to track the rect.
- The Source popover repeats the four-line Fit update from SourceSection.
- The panes start 56 px under the top bar, so the canvas is not fully edge to edge.
- Matching uses one mean colour per image. The 2×2 / 3×3 colour layout of §4.6 is not
  used. The cells have no sub-cell samples yet.
- Thumbnails are kept in memory only. A page reload decodes the set again.
- The inspector shows no thumbnail preview of the set yet.
- Export of image sets with the project (`.zip`) is done (Phase 6).


Phases are named by the **building blocks** they add. Every block works with all the others:
a new content type works on every grid, with every link. The looks named under
"Milestone" are only the first recipes that a phase makes possible, not separate features.

### Phase 0 — Groundwork
- New folder structure, move kept modules, delete parked ones, build green.
- Vitest set up. Document types + defaults + undo store.
- WebGL2 renderer skeleton: one instanced quad, pan/zoom.

### Phase 1 — Pipeline end to end, shape content
- Source: load, crop, framing.
- Grids: `square`, `rect`, `hex`. Sampling `area` + `center`.
- Channels: color, brightness, darkness, position, random.
- Content: `shape` (square, circle, ring, line).
- Properties: size, color, rotation, opacity — constants and **Level 1 links** with
  output range.
- **Milestone:** pixelate, mono halftone, colored dots, from the same UI.

### Phase 2 — Glyph content, dither and steps, Adjust stage
- Glyph content: font atlas, SDF, charset presets, auto ordering.
- `choice` property, number → choice.
- Adjust stage (tone, curve, levels, filters) on the image.
- `dither` and `steps` as link steps; derived channels.
- **Milestone:** ASCII at parity with today's ASCII mode, on any grid (glyphs + `choice ← brightness`).

### Phase 3 — Link editor: chains, knobs, formulas
- Chain view with step cards, histograms, canvas heat-map preview.
- Combine with… and sub-chains. Knobs.
- Formula tab: parser, printer, autocomplete, errors, round-trip.
- **Milestone:** a non-engineer can build "size from darkness × detail, 4 dithered steps"
  without typing.

### Phase 4 — Image-set content, color matching
- Image-set import (folder / multi-file), analysis, texture array.
- Color → choice match, variety, dithered matching.
- **Milestone:** photo mosaic from a folder of images.
- **Status:** done. See §12.1 for decisions and limits.

### Phase 5 — More grid presets, overlap, draw order
- Remaining presets: `brick`, `diamond`, `triangle`, `radial`, `scatter`; jitter.
- Draw order modes, inner blend modes, stroke, more shapes, gradient and palette links.
- Recipe gallery with the looks from the table at the top.
- **Status:** done. See §12.1. Color halftone needs layers (Phase 7) and the CMYK
  channels; engraving uses a constant angle until the `edgeAngle` channel exists.

### Phase 5b — UI pass: usability and discoverability
- A design pass over the whole inspector once every building block exists, so the UI
  changes only one time: information hierarchy, progressive disclosure (simple first,
  depth on demand), labels and help text in plain language, empty states, onboarding
  for a first image, keyboard access.
- **Status:** done. See §12.1. Canvas-first shell: a dock with popovers, a settings
  sheet, before/after compare, a hover pop-up, and the Darkroom look.
- Discoverability: show what can be linked, what a channel or step does (preview on
  hover), and what each recipe changes.
- **Milestone:** a first-time user loads an image, picks a look, and changes it in a
  meaningful way without reading documentation.

### Phase 6 — Export
- PNG tiled export, SVG export, project file / bundle, share links.
- **Status:** done. See §12.1. Export popover (`ExportPopover.tsx`, shortcut `E`) under the top bar: tiled offscreen PNG up to 16000 px (`exportPng.ts` with streaming deflate), CPU SVG (`exportSvg.ts`), `.json`/`.zip` project save and open (`projectFile.ts`, store-only `unzip.ts`), and share links (`exportActions.ts`) with on-start load and URL cleanup. Known limits in SVG: strokes are centred on the outline rather than inset; glyphs are `<text>` centred on the em box rather than converted to paths; image tint is not exported (`<!-- tint not exported -->`); `overlay` and `difference` inner blends fall back to `normal` as in the WebGL renderer. Non-stored zips are rejected with an error.

### Phase 7 — Multiple layers
- Layer list UI, per-layer grid, layer blend modes, grid sharing.
- **Milestone:** CMY color halftone as a three-layer recipe.
- **Status:** done. See §12.1. Decisions: 1–8 layers; `Layer.gridFrom?: string` instead of `{ sameAs }` (normalized to root, cycles broken); per-layer engine stage caches and per-layer glyph atlas / image set maps; WebGL2 offscreen FBO composite pass for all 6 blend modes (`normal`, `multiply`, `screen`, `overlay`, `add`, `difference`) with a direct single-pass fast path for 1 visible layer at opacity 1 and blend normal; `cyan`, `magenta`, `yellow`, `black` channels implemented (`1 - sRGB` for CMY, `1 - max` for K); Layers panel (`Y` dock popover and `Layers` sheet tab); `Color halftone (CMY)` 3-layer recipe. Known limits: `overlay` and `difference` still fall back to `normal` for `innerBlend` (only layer-level composite supports them); `selectedLayerId` is UI-only and not persisted across reloads.

### Phase 7b — grid stack
- Grids as layers: `Project` (version 2) holds `grids: GridLayer[]`, and each grid holds `contents: ContentLayer[]` (max 8 contents total, at least 1 grid with 1 content). `flattenGrids` produces the flat `Layer[]` for the engine, renderer, exporters, and inspect, with cells and samples computed once per grid.
- **Status:** done. See §12.1. Decisions: v1 -> v2 migration groups `gridFrom` layers into their root layer's grid (which can change stack order for interleaved old layers); separate Layers dock button (`Y`), popover, and sheet tab removed; tree stack with pointer drag-and-drop (grids and contents) lives at the top of the Grid step. Known limits: same `innerBlend` (`overlay`/`difference`) and UI-only selection limits as Phase 7.

---

### Decided

- **Visual identity:** keep the current brutalist terminal style (`terminal.css`).
- **UI modes:** one mode only. One inspector; the link editor's three levels (§6) are the
  only simple/advanced split. The current simple/advanced sidebar layouts are not kept.
- **Current presets and code:** keep nothing that the new tool does not need. Presets
  that translate directly into recipes may be rewritten as recipes; the rest are dropped.
- **Deployment:** during development, the rework is deployed to a preview URL. The current
  site stays as it is.

### Deferred (not needed now)

- **Name.** "Dither Studio" describes one step of the new tool. Decide later.
- **`gif.ts` / `video.ts`.** Kept in `src/legacy/` for now. Decide when the branch merges.
- **Old share links.** Converter for ASCII/pixel links, or old links open on the old site
  only. Decide later.
