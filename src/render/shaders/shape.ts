/**
 * The shape shader: one instanced quad per cell, analytic signed distance in
 * the fragment stage (see rework-plan.md §8).
 *
 * Nothing is fetched by position: the four vertices come from `gl_VertexID`, so
 * there is no vertex buffer at all. Only per-instance attributes are read, from
 * the interleaved layout of §7.2.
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
  /** p1 — the shape's one spare parameter (ring thickness, line thickness). */
  param: 7,
} as const;

/** Shape ids, mirroring `src/core/instances/types.ts`. */
export const SHAPE_ID = {
  square: 0,
  circle: 1,
  ring: 2,
  line: 3,
} as const;

export const SHAPE_UNIFORM = {
  view: 'uView',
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

uniform mat3 uView;

out vec2 vLocal;        // offset from the instance center, output units
out vec2 vHalfSize;     // half size, output units
out vec4 vColor;
out vec3 vStrokeColor;
out float vStroke;
flat out float vShape;
flat out float vParam;

void main() {
  vec2 halfSize = max(abs(aSize) * 0.5, vec2(1e-5));
  vec2 local = QUAD[gl_VertexID] * halfSize * 2.0;

  float c = cos(aRotation);
  float s = sin(aRotation);
  // y grows downward in output units, so this reads clockwise on screen.
  vec2 rotated = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

  vec3 world = vec3(aCenter + rotated, 1.0);

  vLocal = local;
  vHalfSize = halfSize;
  vColor = aColor;
  vStrokeColor = aStrokeColor;
  vStroke = max(aStroke, 0.0);
  vShape = aShape;
  vParam = aParam;

  gl_Position = vec4((uView * world).xy, 0.0, 1.0);
}
`;

export const SHAPE_FRAGMENT_SOURCE = `#version 300 es
precision highp float;

in vec2 vLocal;
in vec2 vHalfSize;
in vec4 vColor;
in vec3 vStrokeColor;
in float vStroke;
flat in float vShape;
flat in float vParam;

out vec4 outColor;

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

// The signed distance of the instance's shape at p.
float shapeDistance(vec2 p, vec2 halfSize, float shape, float param) {
  float radius = min(halfSize.x, halfSize.y);
  if (shape < 0.5) return sdBox(p, halfSize);
  if (shape < 1.5) return sdCircle(p, radius);
  if (shape < 2.5) return sdRing(p, radius, param);
  if (shape < 3.5) return sdLine(p, halfSize, param);
  // An id the shader does not know: a square rather than nothing at all.
  return sdBox(p, halfSize);
}

void main() {
  float d = shapeDistance(vLocal, vHalfSize, vShape, vParam);

  // One pixel of the screen is about fwidth(d) output units, so the edge stays
  // one pixel wide at any zoom.
  float edge = max(fwidth(d), 1e-6);

  float coverage = 1.0 - smoothstep(-edge, edge, d);
  float alpha = vColor.a * coverage;
  if (alpha <= 0.0) discard;

  vec3 color = vColor.rgb;

  if (vStroke > 0.0) {
    // Ring just inside the boundary: |d + w/2| <= w/2.
    float band = abs(d + vStroke * 0.5) - vStroke * 0.5;
    float strokeCoverage = 1.0 - smoothstep(-edge, edge, band);
    color = mix(vColor.rgb, vStrokeColor, strokeCoverage);
  }

  // Premultiplied output: the drawing buffer has premultipliedAlpha = true.
  outColor = vec4(color * alpha, alpha);
}
`;
