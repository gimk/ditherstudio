/**
 * The shape shader: one instanced quad per cell, signed distance in the fragment
 * stage (see rework-plan.md §8).
 *
 * Nothing is fetched by position: the four vertices come from `gl_VertexID`, so
 * there is no vertex buffer at all. Only per-instance attributes are read, from
 * the interleaved layout of §7.2.
 *
 * Two sources of distance, one code path:
 *
 * - **Analytic** (§8, "Shapes"): the primitive's own signed distance function.
 * - **Sampled** (§8, "Glyphs"): the single-channel SDF atlas, read at the tile the
 *   instance names in `setIndex`, so a glyph and a square differ only in where
 *   the distance comes from. `setIndex` is the atlas tile; the tile is fitted
 *   square and centred inside the cell, so a wide cell never stretches a glyph.
 */

/**
 * Per-instance attribute locations. The buffer is interleaved, so each
 * attribute is a slice of the same record.
 */
export const SHAPE_ATTRIB = {
  /** x, y — center, output units. */
  center: 0,
  /** sx, sy — full size, output units. */
  size: 1,
  /** rot — radians. */
  rotation: 2,
  /** r, g, b, a — straight color. */
  color: 3,
  /** strokeW — output units, 0 = filled. */
  stroke: 4,
  /** sr, sg, sb — straight stroke color. */
  strokeColor: 5,
  /** p0 — shape id. */
  shape: 6,
  /** p1 — the shape's one spare parameter (see `shapeDistance`). */
  param: 7,
  /** setIndex — atlas tile index, for glyphs only. */
  setIndex: 8,
} as const;

/** Shape ids, mirroring `src/core/instances/types.ts`. */
export const SHAPE_ID = {
  square: 0,
  circle: 1,
  ring: 2,
  line: 3,
  glyph: 4,
  imageFill: 5,
  imageFit: 6,
  roundedSquare: 7,
  ellipse: 8,
  cross: 9,
  triangle: 10,
  diamond: 11,
  star: 12,
  polygon: 13,
} as const;

export const SHAPE_UNIFORM = {
  /** Output units -> clip space, from `viewMatrix`. */
  view: 'uView',
  /** Document size in output units: nothing is drawn outside it. */
  canvasSize: 'uCanvasSize',
  /** Glyph SDF atlas, one byte per texel, red channel. */
  atlas: 'uAtlas',
  /** Atlas size, texels. */
  atlasSize: 'uAtlasSize',
  /** Atlas tile edge, texels. */
  tilePx: 'uTilePx',
  /** Atlas tiles per row, so `setIndex` becomes a tile origin. */
  tilesPerRow: 'uTilesPerRow',
  /** SDF range of the atlas, texels. */
  range: 'uRange',
  /** 1 when an atlas is uploaded; 0 makes glyph instances draw nothing. */
  atlasReady: 'uAtlasReady',
  /** Image-set thumbnails, one per layer, sRGB RGBA, mipmapped. */
  images: 'uImages',
  /** Width / height of each image, R32F, one texel per image in row 0. */
  imageAspect: 'uImageAspect',
  /** 1 when a set is uploaded; 0 makes image instances draw nothing. */
  imagesReady: 'uImagesReady',
} as const;

export const SHAPE_VERTEX_SOURCE = `#version 300 es
precision highp float;

// Unit quad as a triangle strip: the order (0,1,2,3) covers it with two triangles.
const vec2 QUAD[4] = vec2[4](
  vec2(-0.5, -0.5),
  vec2( 0.5, -0.5),
  vec2(-0.5,  0.5),
  vec2( 0.5,  0.5)
);

layout(location = 0) in vec2 aCenter;
layout(location = 1) in vec2 aSize;
layout(location = 2) in float aRotation;
layout(location = 3) in vec4 aColor;
layout(location = 4) in float aStroke;
layout(location = 5) in vec3 aStrokeColor;
layout(location = 6) in float aShape;
layout(location = 7) in float aParam;
layout(location = 8) in float aSetIndex;

uniform mat3 uView;
uniform float uTilePx;      // glyph atlas tile edge, texels
uniform float uRange;       // glyph atlas SDF range, texels

out vec2 vLocal;        // offset from the instance center, output units
out vec2 vWorld;        // position in output units, for the canvas clip
out vec2 vHalfSize;     // half size, output units
out vec4 vColor;
out vec3 vStrokeColor;
out float vStroke;
flat out float vShape;
flat out float vParam;
flat out float vSetIndex;

void main() {
  // Images (p0 5 and 6) use the cell quad as it is: fill covers it, and fit is
  // a smaller box inside it, both worked out per fragment.
  vec2 halfSize = max(abs(aSize) * 0.5, vec2(1e-5));
  if (aShape > 3.5 && aShape < 4.5) {
    // Glyph: a square quad. The atlas fits the largest ink box of the set into the
    // tile minus 2 x range, so scale the tile until that ink box fills the cell's
    // LONG side, as a monospace font fills its line. Glyphs may overlap neighbours.
    float ink = max(uTilePx - 2.0 * uRange, 1.0);
    halfSize = vec2(max(halfSize.x, halfSize.y) * uTilePx / ink);
  }
  vec2 local = QUAD[gl_VertexID] * halfSize * 2.0;

  float c = cos(aRotation);
  float s = sin(aRotation);
  // y grows downward in output units, so this reads clockwise on screen.
  vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

  vec2 world = aCenter + rotated;

  vLocal = local;
  vWorld = world;
  vHalfSize = halfSize;
  vColor = aColor;
  vStrokeColor = aStrokeColor;
  vStroke = max(aStroke, 0.0);
  vShape = aShape;
  vParam = aParam;
  vSetIndex = aSetIndex;

  gl_Position = vec4((uView * vec3(world, 1.0)).xy, 0.0, 1.0);
}
`;

export const SHAPE_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
// Linear filtering, no mipmaps: the atlas is sampled at the glyph's own scale.
precision highp sampler2D;
precision highp sampler2DArray;

in vec2 vLocal;
in vec2 vWorld;
in vec2 vHalfSize;
in vec4 vColor;
in vec3 vStrokeColor;
in float vStroke;
flat in float vShape;
flat in float vParam;
flat in float vSetIndex;

uniform vec2 uCanvasSize;   // document size, output units
uniform sampler2D uAtlas;   // glyph SDF atlas, R8
uniform vec2 uAtlasSize;    // atlas size, texels
uniform float uTilePx;      // atlas tile edge, texels
uniform float uTilesPerRow; // atlas tiles per row
uniform float uRange;       // SDF range of the atlas, texels
uniform float uAtlasReady;  // 1 when an atlas is uploaded
uniform sampler2DArray uImages;   // image-set thumbnails, one per layer
uniform sampler2D uImageAspect;   // width / height per image, R32F, row 0
uniform float uImagesReady;       // 1 when a set is uploaded

out vec4 outColor;

/**
 * How many output units one screen pixel covers at this fragment.
 *
 * From the derivative of a linearly interpolated attribute, so it is right for a
 * rotated or scaled instance too. This is the width of every antialiased edge
 * below, which is what keeps shapes and glyphs crisp at any zoom.
 */
float pixelStep(vec2 p) {
  return max(max(length(dFdx(p)), length(dFdy(p))), 1e-6);
}

/**
 * Coverage of a signed distance in output units: a one-pixel ramp centred on the
 * boundary, so 0.5 exactly at the edge.
 */
float coverageOf(float d, float worldPixel) {
  return clamp(0.5 - d / worldPixel, 0.0, 1.0);
}

// p0 = 0: box. Exact distance inside and out, so a stroke band works too.
float sdBox(vec2 p, vec2 halfSize) {
  vec2 d = abs(p) - halfSize;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

// p0 = 1: circle.
float sdCircle(vec2 p, float radius) {
  return length(p) - radius;
}

// p0 = 2: ring. p1 is the band thickness as a fraction of the outer radius, so
// p1 = 0.3 leaves the band 30% of the radius and a hole of 70% of it.
float sdRing(vec2 p, float radius, float thickness) {
  float t = clamp(thickness, 0.0, 1.0);
  float band = max(radius * t, 1e-5);
  return abs(length(p) - (radius - band * 0.5)) - band * 0.5;
}

// p0 = 3: line, a bar along the cell's x axis. p1 is its thickness as a fraction
// of the cell height, so the length still follows the cell width.
float sdLine(vec2 p, vec2 halfSize, float thickness) {
  float t = clamp(thickness, 0.0, 1.0);
  float halfHeight = max(halfSize.y * t, 1e-5);
  return sdBox(p, vec2(halfSize.x, halfHeight));
}

// p0 = 4: one tile of the glyph SDF atlas, in output units.
//
// The vertex stage already made the quad the square tile (largest ink box = the
// cell's long side), so a non-square cell never stretches a glyph. Sampling is
// clamped to the middle of the tile's first and last texels: that keeps linear
// filtering inside the tile (no ink bleeds in from a neighbour).
float sdGlyph(vec2 p, vec2 halfSize, float index) {
  float side = max(halfSize.x * 2.0, 1e-5);
  vec2 tile = clamp((p / side + 0.5) * uTilePx, vec2(0.5), vec2(uTilePx - 0.5));

  float column = mod(index, uTilesPerRow);
  float row = floor(index / uTilesPerRow);
  vec2 uv = (vec2(column, row) * uTilePx + tile) / uAtlasSize;

  // The stored byte: 0 deep inside, 0.5 on the outline, 1 at uRange and beyond
  // outside. One atlas texel is (side / uTilePx) output units.
  float stored = texture(uAtlas, uv).r;
  return (stored - 0.5) * 2.0 * uRange * (side / uTilePx);
}

// p0 = 7: rounded box. p1 is the corner radius as a fraction of the half short
// side, so 0 is a sharp square and 1 is the fullest round the box allows.
float sdRoundBox(vec2 p, vec2 halfSize, float cornerRadius) {
  vec2 q = abs(p) - halfSize + cornerRadius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cornerRadius;
}

// p0 = 8: ellipse, a circle stretched to the box (the usual analytic approximation;
// exact on the axes, close everywhere else).
float sdEllipse(vec2 p, vec2 halfSize) {
  vec2 ab = max(halfSize, vec2(1e-5));
  float k0 = length(p / ab);
  float k1 = length(p / (ab * ab));
  return k0 * (k0 - 1.0) / max(k1, 1e-9);
}

// p0 = 9: cross, two bars across the box. p1 is the arm width as a fraction of the
// half short side, so 1 gives back a full square.
float sdCross(vec2 p, vec2 halfSize, float thickness) {
  float t = clamp(thickness, 0.0, 1.0);
  float arm = max(min(halfSize.x, halfSize.y) * t, 1e-5);
  float horizontal = sdBox(p, vec2(halfSize.x, arm));
  float vertical = sdBox(p, vec2(arm, halfSize.y));
  return min(horizontal, vertical);
}

// p0 = 10: isosceles triangle, apex up, base on the bottom edge of the box.
// Inigo Quilez's construction, mapped to y-down: the apex is at local y = 0 of the
// mapped space and the base at y = 2 * halfSize.y.
float sdTriangle(vec2 p, vec2 halfSize) {
  vec2 q = vec2(halfSize.x, 2.0 * halfSize.y);
  vec2 v = vec2(abs(p.x), p.y + halfSize.y);
  vec2 a = v - q * clamp(dot(v, q) / dot(q, q), 0.0, 1.0);
  vec2 b = v - q * vec2(clamp(v.x / q.x, 0.0, 1.0), 1.0);
  float s = -sign(q.y);
  vec2 d = min(vec2(dot(a, a), s * (v.x * q.y - v.y * q.x)), vec2(dot(b, b), s * (v.y - q.y)));
  return -sqrt(d.x) * sign(d.y);
}

// p0 = 11: rhombus whose corners touch the midpoints of the box edges.
// Inigo Quilez's construction, with b the half diagonals.
float ndot2(vec2 a, vec2 b) {
  return a.x * b.x - a.y * b.y;
}

float sdRhombus(vec2 p, vec2 b) {
  vec2 q = abs(p);
  float h = clamp(ndot2(b - 2.0 * q, b) / max(dot(b, b), 1e-9), -1.0, 1.0);
  float d = length(q - 0.5 * b * vec2(1.0 - h, 1.0 + h));
  return d * sign(q.x * b.y + q.y * b.x - b.x * b.y);
}

// p0 = 12: star with n points (p1 integer part, 3–12) and inner radius ratio
// (p1 fraction, 0.05–0.95). The outer vertices sit on the radius. Folding the angle
// into one sector puts the boundary on a single segment, from the outer vertex
// at angle 0 to the inner vertex at half a sector; the star is the origin side.
float sdStar(vec2 p, float radius, float param) {
  float n = clamp(floor(param), 3.0, 12.0);
  float ratio = clamp(fract(param), 0.05, 0.95);
  float sector = 6.28318530718 / n;
  float halfSector = 0.5 * sector;
  if (length(p) < 1e-6) return -radius * ratio * cos(halfSector);

  float a = mod(atan(p.y, p.x), sector);
  a = min(a, sector - a);
  vec2 q = length(p) * vec2(cos(a), sin(a));

  vec2 A = vec2(radius, 0.0);
  vec2 B = radius * ratio * vec2(cos(halfSector), sin(halfSector));
  vec2 e = B - A;
  float t = clamp(dot(q - A, e) / dot(e, e), 0.0, 1.0);
  float d = length(q - A - e * t);

  // The edge normal points away from the origin: A is on the line, so the sign of
  // dot(normal, A) says which side the origin is on.
  vec2 normal = normalize(vec2(e.y, -e.x));
  if (dot(normal, A) < 0.0) normal = -normal;
  return dot(q - A, normal) < 0.0 ? -d : d;
}

// p0 = 13: regular polygon with n sides (p1, 3–12) inscribed in the box, with the
// vertices on the radius. The nearest edge of a point in one sector is the edge whose
// normal is at half a sector, so the distance is one projection.
float sdPolygon(vec2 p, float radius, float param) {
  float n = clamp(floor(param + 0.5), 3.0, 12.0);
  float sector = 6.28318530718 / n;
  float halfSector = 0.5 * sector;
  float a = mod(atan(p.y, p.x), sector);
  a = min(a, sector - a);
  vec2 q = length(p) * vec2(cos(a), sin(a));
  return dot(q, vec2(cos(halfSector), sin(halfSector))) - radius * cos(halfSector);
}

// The signed distance of the instance's shape at p, in output units.
// The radius is half the short side: the circle, ring, star and polygon size.
float shapeDistance(vec2 p, vec2 halfSize, float shape, float param) {
  float radius = min(halfSize.x, halfSize.y);
  if (shape < 0.5) return sdBox(p, halfSize);
  if (shape < 1.5) return sdCircle(p, radius);
  if (shape < 2.5) return sdRing(p, radius, param);
  if (shape < 3.5) return sdLine(p, halfSize, param);
  if (shape > 6.5 && shape < 7.5) return sdRoundBox(p, halfSize, clamp(param, 0.0, 1.0) * radius);
  if (shape > 7.5 && shape < 8.5) return sdEllipse(p, halfSize);
  if (shape > 8.5 && shape < 9.5) return sdCross(p, halfSize, param);
  if (shape > 9.5 && shape < 10.5) return sdTriangle(p, halfSize);
  if (shape > 10.5 && shape < 11.5) return sdRhombus(p, halfSize);
  if (shape > 11.5 && shape < 12.5) return sdStar(p, radius, param);
  if (shape > 12.5 && shape < 13.5) return sdPolygon(p, radius, param);
  // An id the shader does not know: a square rather than nothing at all.
  return sdBox(p, halfSize);
}

void main() {
  // Derivatives first, and outside every branch: they need uniform control flow.
  float localPixel = pixelStep(vLocal);
  float worldPixel = pixelStep(vWorld);
  vec2 localDx = dFdx(vLocal);
  vec2 localDy = dFdy(vLocal);

  // Straight fill colour and its alpha. Shapes and glyphs take the instance
  // colour; an image takes its texel, tinted.
  vec3 color = vColor.rgb;
  float fillAlpha = vColor.a;

  float d;
  if (vShape > 3.5 && vShape < 4.5) {
    // No atlas yet: a glyph draws nothing rather than a bogus tile.
    if (uAtlasReady < 0.5) discard;
    d = sdGlyph(vLocal, vHalfSize, vSetIndex);
  } else if (vShape > 4.5 && vShape < 6.5) {
    // p0 = 5 / 6: one image of the set, from the texture array (§8 "Images").
    if (uImagesReady < 0.5) discard;
    float layer = floor(vSetIndex + 0.5);
    float aspect = max(texelFetch(uImageAspect, ivec2(int(layer), 0), 0).r, 1e-3);
    // Where the image sits in its square thumbnail, in UV (centred, as large as fits).
    vec2 content = aspect >= 1.0 ? vec2(1.0, 1.0 / aspect) : vec2(aspect, 1.0);
    float cellAspect = vHalfSize.x / vHalfSize.y;

    vec2 box;
    vec2 span;
    if (vShape < 5.5) {
      // Fill: the whole cell, showing the largest centred part of the image that
      // has the cell's aspect. Dilated like squares, so tiles join with no seam.
      box = vHalfSize;
      float w = min(content.x, content.y * cellAspect);
      span = vec2(w, w / cellAspect);
      d = sdBox(vLocal, box) - localPixel * 0.5;
    } else {
      // Fit: the whole image, as large as fits in the cell; the rest stays empty.
      box = aspect > cellAspect
        ? vec2(vHalfSize.x, vHalfSize.x / aspect)
        : vec2(vHalfSize.y * aspect, vHalfSize.y);
      span = content;
      d = sdBox(vLocal, box);
    }

    // Output units -> UV. Rows were uploaded top first and y grows downward, so
    // no flip. Explicit gradients: this branch is not uniform control flow.
    vec2 scale = span / (2.0 * box);
    vec2 uv = 0.5 + vLocal * scale;
    vec4 texel = textureGrad(uImages, vec3(uv, layer), localDx * scale, localDy * scale);
    // Tint (§4.6): 0 is the image as it is, 1 is the instance colour.
    color = mix(texel.rgb, vColor.rgb, clamp(vParam, 0.0, 1.0));
    fillAlpha = vColor.a * texel.a;
  } else {
    d = shapeDistance(vLocal, vHalfSize, vShape, vParam);
    // Triangles (10) and diamonds (11) tile their own grids the same way.
    if (vShape < 0.5 || abs(vShape - 10.0) < 0.5 || abs(vShape - 11.0) < 0.5) {
      // Squares grow by half a screen pixel on each side. Size-1 cells in a grid
      // abut exactly, and an undilated edge leaves each of the two neighbours
      // covering the shared pixel halfway, which composites to a dark seam.
      // Dilated, one neighbour always covers that pixel fully and the other not
      // at all, so abutting squares join with no seam at any zoom.
      d -= localPixel * 0.5;
    }
  }

  // Nothing outside the document (§8 viewport): one pixel of antialiased edge at
  // [0, uCanvasSize] in output units. Instance 0 (the background) equals the
  // canvas, so its own edge sits inside this one and is not cut.
  float inside = 1.0;
  inside = min(inside, clamp(0.5 + vWorld.x / worldPixel, 0.0, 1.0));
  inside = min(inside, clamp(0.5 + (uCanvasSize.x - vWorld.x) / worldPixel, 0.0, 1.0));
  inside = min(inside, clamp(0.5 + vWorld.y / worldPixel, 0.0, 1.0));
  inside = min(inside, clamp(0.5 + (uCanvasSize.y - vWorld.y) / worldPixel, 0.0, 1.0));

  float coverage = coverageOf(d, localPixel) * inside;
  float alpha = fillAlpha * coverage;
  if (alpha <= 0.0) discard;

  if (vStroke > 0.0) {
    // Ring just inside the boundary: |d + w/2| <= w/2. Works the same for a
    // sampled glyph distance as for an analytic one.
    float band = abs(d + vStroke * 0.5) - vStroke * 0.5;
    float strokeCoverage = coverageOf(band, localPixel);
    color = mix(color, vStrokeColor, strokeCoverage);
  }

  // Premultiplied output: the drawing buffer has premultipliedAlpha = true.
  outColor = vec4(color * alpha, alpha);
}
`;
