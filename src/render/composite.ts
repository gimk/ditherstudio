/**
 * Layer composite pass: blend formulas for premultiplied RGBA textures.
 *
 * Used by the WebGL2 renderer (`renderer.ts`) to composite each layer's
 * offscreen framebuffer onto the accumulated image below it. The pure CPU
 * function `compositePremul` mirrors the GLSL formulas so they can be tested
 * directly in Vitest.
 */

import type { BlendMode } from '../core/document/types';

export const BLEND_MODE_INDEX: Record<BlendMode, number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
  add: 4,
  difference: 5,
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function overlayChannel(cb: number, cs: number): number {
  return cb <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
}

/**
 * Pure reference composite of premultiplied `src` (with `opacity`) over
 * premultiplied `dst`, matching `COMPOSITE_FRAGMENT_SOURCE`.
 */
export function compositePremul(
  dst: readonly [number, number, number, number],
  src: readonly [number, number, number, number],
  opacity: number,
  blend: BlendMode,
): [number, number, number, number] {
  const op = clamp01(opacity);
  const sr = src[0] * op;
  const sg = src[1] * op;
  const sb = src[2] * op;
  const sa = src[3] * op;

  const dr = dst[0];
  const dg = dst[1];
  const db = dst[2];
  const da = dst[3];

  const outA = clamp01(sa + da - sa * da);

  if (blend === 'normal') {
    return [
      clamp01(sr + (1 - sa) * dr),
      clamp01(sg + (1 - sa) * dg),
      clamp01(sb + (1 - sa) * db),
      outA,
    ];
  }

  if (blend === 'multiply') {
    return [
      clamp01((1 - da) * sr + (1 - sa) * dr + sr * dr),
      clamp01((1 - da) * sg + (1 - sa) * dg + sg * dg),
      clamp01((1 - da) * sb + (1 - sa) * db + sb * db),
      outA,
    ];
  }

  if (blend === 'screen') {
    return [
      clamp01(sr + dr - sr * dr),
      clamp01(sg + dg - sg * dg),
      clamp01(sb + db - sb * db),
      outA,
    ];
  }

  if (blend === 'add') {
    return [
      clamp01(sr + dr),
      clamp01(sg + dg),
      clamp01(sb + db),
      outA,
    ];
  }

  if (blend === 'difference') {
    return [
      clamp01((1 - da) * sr + (1 - sa) * dr + Math.abs(sa * dr - da * sr)),
      clamp01((1 - da) * sg + (1 - sa) * dg + Math.abs(sa * dg - da * sg)),
      clamp01((1 - da) * sb + (1 - sa) * db + Math.abs(sa * db - da * sb)),
      outA,
    ];
  }

  // overlay: un-premultiply where alpha > 0
  const cr = da > 1e-6 ? dr / da : 0;
  const cg = da > 1e-6 ? dg / da : 0;
  const cb = da > 1e-6 ? db / da : 0;
  const qr = sa > 1e-6 ? sr / sa : 0;
  const qg = sa > 1e-6 ? sg / sa : 0;
  const qb = sa > 1e-6 ? sb / sa : 0;

  return [
    clamp01((1 - da) * sr + (1 - sa) * dr + sa * da * overlayChannel(cr, qr)),
    clamp01((1 - da) * sg + (1 - sa) * dg + sa * da * overlayChannel(cg, qg)),
    clamp01((1 - da) * sb + (1 - sa) * db + sa * da * overlayChannel(cb, qb)),
    outA,
  ];
}

export const COMPOSITE_UNIFORM = {
  dst: 'uDst',
  src: 'uSrc',
  opacity: 'uOpacity',
  blend: 'uBlend',
} as const;

export const COMPOSITE_VERTEX_SOURCE = `#version 300 es
precision highp float;

const vec2 QUAD[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);

out vec2 vUv;

void main() {
  vec2 pos = QUAD[gl_VertexID];
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const COMPOSITE_FRAGMENT_SOURCE = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uDst;
uniform sampler2D uSrc;
uniform float uOpacity;
uniform int uBlend;

out vec4 outColor;

float overlayChan(float cb, float cs) {
  return cb <= 0.5 ? 2.0 * cb * cs : 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs);
}

void main() {
  vec4 dst = texture(uDst, vUv);
  vec4 src = texture(uSrc, vUv) * clamp(uOpacity, 0.0, 1.0);

  float sa = src.a;
  float da = dst.a;
  float outA = clamp(sa + da - sa * da, 0.0, 1.0);
  vec3 rgb;

  if (uBlend == 1) {
    // multiply
    rgb = (1.0 - da) * src.rgb + (1.0 - sa) * dst.rgb + src.rgb * dst.rgb;
  } else if (uBlend == 2) {
    // screen
    rgb = src.rgb + dst.rgb - src.rgb * dst.rgb;
  } else if (uBlend == 3) {
    // overlay
    vec3 cb = da > 1e-6 ? dst.rgb / da : vec3(0.0);
    vec3 cs = sa > 1e-6 ? src.rgb / sa : vec3(0.0);
    vec3 b = vec3(
      overlayChan(cb.r, cs.r),
      overlayChan(cb.g, cs.g),
      overlayChan(cb.b, cs.b)
    );
    rgb = (1.0 - da) * src.rgb + (1.0 - sa) * dst.rgb + sa * da * b;
  } else if (uBlend == 4) {
    // add
    rgb = src.rgb + dst.rgb;
  } else if (uBlend == 5) {
    // difference
    rgb = (1.0 - da) * src.rgb + (1.0 - sa) * dst.rgb + abs(sa * dst.rgb - da * src.rgb);
  } else {
    // normal
    rgb = src.rgb + (1.0 - sa) * dst.rgb;
  }

  outColor = vec4(clamp(rgb, 0.0, 1.0), outA);
}
`;
