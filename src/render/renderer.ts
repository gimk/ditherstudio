/**
 * WebGL2 renderer for instanced cell shapes.
 *
 * Design (rework-plan.md §8):
 * - one `drawArraysInstanced` per frame, one triangle-strip quad per instance;
 * - per-instance attributes read straight from the interleaved InstanceBuffer;
 * - pan and zoom are a uniform, so no stage re-runs;
 * - drawing is on demand: setters schedule one `requestAnimationFrame` frame.
 *
 * `RenderBackend` is the seam a WebGPU backend can implement later.
 */

import type { BlendMode } from '../core/document/types';
import {
  clampInstanceCount,
  INSTANCE_BYTE_OFFSET,
  INSTANCE_BYTE_STRIDE,
  INSTANCE_STRIDE,
  type InstanceBuffer,
} from '../core/instances/types';
import type { GlyphAtlas } from './atlas/glyphAtlas';
import { DynamicBuffer } from './gl/buffers';
import { createGLContext, type GLContextHandle } from './gl/context';
import { createProgram, getUniform } from './gl/program';
import { SHAPE_ATTRIB, SHAPE_FRAGMENT_SOURCE, SHAPE_UNIFORM, SHAPE_VERTEX_SOURCE } from './shaders/shape';
import { fitView, viewMatrix, type View } from './viewport';

/** Straight (non-premultiplied) color, components 0..1. */
export type Color = [number, number, number, number];

/**
 * An image set as the renderer reads it (§8 "Images"): square thumbnails, one
 * per texture-array layer, and each image's own aspect inside its square.
 */
export interface ImageSetTextures {
  count: number;
  /** Thumbnail edge, texels. */
  size: number;
  /** `count × size² × 4` bytes, sRGB RGBA, rows top first. */
  pixels: Uint8Array;
  /** Width / height per image. */
  aspect: Float32Array;
}

export interface RenderBackend {
  /**
   * Uploads the instances. `backgroundCount` (0 or 1) says how many leading
   * records are the canvas background, which is always drawn with normal blending.
   */
  setInstances(buffer: InstanceBuffer, backgroundCount?: number): void;
  /**
   * How the layer's own instances overlap (§4.8). Applied to every instance
   * after the background; `normal` is the single-draw path.
   */
  setInnerBlend(mode: BlendMode): void;
  /** The glyph SDF atlas, or null to draw no glyphs. */
  setGlyphAtlas(atlas: GlyphAtlas | null): void;
  /** The image set's thumbnails, or null to draw no images. */
  setImageSet(set: ImageSetTextures | null): void;
  /** Document size in output units; nothing is drawn outside it. */
  setCanvasRect(width: number, height: number): void;
  setView(view: View): void;
  setBackground(color: Color): void;
  resize(cssWidth: number, cssHeight: number, devicePixelRatio: number): void;
  /** Draws immediately. */
  render(): void;
  dispose(): void;
}

const DEFAULT_VIEW: View = { centerX: 0.5, centerY: 0.5, zoom: 1 };
const DEFAULT_BACKGROUND: Color = [0.02, 0.02, 0.02, 1];

/**
 * Canvas rect used before `setCanvasRect` is called: far enough out that the clip
 * never bites. A default of zero would discard every pixel instead.
 */
const NO_CLIP = 1e7;

/** A 1×1 texture, all "far outside", so a bound sampler is always complete. */
const EMPTY_ATLAS_TEXEL = new Uint8Array([255]);
/** One transparent texel and an aspect of 1, for the same reason. */
const EMPTY_IMAGE_TEXEL = new Uint8Array([0, 0, 0, 0]);
const EMPTY_ASPECT_TEXEL = new Float32Array([1]);

/** Texture units: the glyph atlas, the image array, the image aspects. */
const UNIT_ATLAS = 0;
const UNIT_IMAGES = 1;
const UNIT_ASPECT = 2;

interface GLResources {
  program: WebGLProgram;
  instances: DynamicBuffer;
  vao: WebGLVertexArrayObject;
  /** The atlas texture object; its contents change with `setGlyphAtlas`. */
  atlas: WebGLTexture;
  uView: WebGLUniformLocation | null;
  uCanvasSize: WebGLUniformLocation | null;
  uAtlas: WebGLUniformLocation | null;
  uAtlasSize: WebGLUniformLocation | null;
  uTilePx: WebGLUniformLocation | null;
  uTilesPerRow: WebGLUniformLocation | null;
  uRange: WebGLUniformLocation | null;
  uAtlasReady: WebGLUniformLocation | null;
  /** Image-set thumbnails, a texture array; contents change with `setImageSet`. */
  images: WebGLTexture;
  /** Width / height per image, one row of R32F texels. */
  imageAspect: WebGLTexture;
  uImages: WebGLUniformLocation | null;
  uImageAspect: WebGLUniformLocation | null;
  uImagesReady: WebGLUniformLocation | null;
}

export class Renderer implements RenderBackend {
  private readonly canvas: HTMLCanvasElement;
  private readonly handle: GLContextHandle;
  private readonly gl: WebGL2RenderingContext;
  private resources: GLResources | null = null;

  private view: View = DEFAULT_VIEW;
  private background: Color = DEFAULT_BACKGROUND;
  private screenWidth = 1;
  private screenHeight = 1;

  /** Last data handed to `setInstances`, so a context restore can upload it again. */
  private lastInstances: InstanceBuffer | null = null;
  private instanceCount = 0;
  /** Leading records drawn with normal blending before the inner blend starts: 0 or 1. */
  private backgroundCount = 0;
  private innerBlend: BlendMode = 'normal';

  /**
   * The atlas is kept on the CPU as well as on the GPU: `data` is what a context
   * restore re-uploads, and rebuilding it would mean re-running the font stage.
   */
  private atlas: GlyphAtlas | null = null;

  /**
   * The image set as last uploaded, kept for a context restore like the atlas.
   * `imageLayers` is how many layers the GPU actually holds: 0 means none.
   */
  private imageSet: ImageSetTextures | null = null;
  private imageLayers = 0;

  /** Document size, output units. Everything outside it is discarded. */
  private canvasWidth = NO_CLIP;
  private canvasHeight = NO_CLIP;

  private frameRequest = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.handle = createGLContext(canvas, (event) => {
      if (event === 'restored') {
        this.rebuild();
      }
      // On 'lost', the GPU objects are gone; render() becomes a no-op until restore.
    });
    this.gl = this.handle.gl;
    this.resources = this.createResources();
    // A complete placeholder from the start: an array sampler bound to a texture
    // with no image is incomplete, and some drivers warn on every draw.
    this.uploadImageSet();
  }

  get isContextLost(): boolean {
    return this.handle.isLost();
  }

  /** Uploads the instance data. Reuses the GPU allocation while it fits. */
  setInstances(buffer: InstanceBuffer, backgroundCount = 0): void {
    if (this.disposed) return;
    this.lastInstances = buffer;
    this.instanceCount = clampInstanceCount(buffer);
    this.backgroundCount = backgroundCount >= 1 ? 1 : 0;
    this.uploadInstances();
    this.requestRender();
  }

  /**
   * Sets how a layer's instances overlap. Only what fixed-function blending can
   * express is real: `normal`, `multiply` (DST_COLOR), `screen` (ONE_MINUS_SRC_COLOR)
   * and `add`. `overlay` and `difference` need the destination colour in the shader,
   * so they draw as `normal` until a shader pass exists.
   */
  setInnerBlend(mode: BlendMode): void {
    if (this.disposed) return;
    if (mode === this.innerBlend) return;
    this.innerBlend = mode;
    this.requestRender();
  }

  setView(view: View): void {
    if (this.disposed) return;
    this.view = view;
    this.requestRender();
  }

  /**
   * Hands the glyph atlas to the GPU. `null` (or an empty atlas) makes glyph
   * instances draw nothing, which is what a layer without glyphs wants.
   */
  setGlyphAtlas(atlas: GlyphAtlas | null): void {
    if (this.disposed) return;
    this.atlas = atlas;
    this.uploadAtlas();
    this.requestRender();
  }

  /**
   * Hands the image set to the GPU. `null` (or an empty set) makes image
   * instances draw nothing.
   */
  setImageSet(set: ImageSetTextures | null): void {
    if (this.disposed) return;
    if (set === this.imageSet) return;
    this.imageSet = set;
    this.uploadImageSet();
    this.requestRender();
  }

  /** The document rectangle: cells that overflow it are clipped (§8 viewport). */
  setCanvasRect(width: number, height: number): void {
    if (this.disposed) return;
    const w = Number.isFinite(width) && width > 0 ? width : NO_CLIP;
    const h = Number.isFinite(height) && height > 0 ? height : NO_CLIP;
    if (w === this.canvasWidth && h === this.canvasHeight) return;
    this.canvasWidth = w;
    this.canvasHeight = h;
    this.requestRender();
  }

  setBackground(color: Color): void {
    if (this.disposed) return;
    this.background = color;
    this.requestRender();
  }

  resize(cssWidth: number, cssHeight: number, devicePixelRatio: number): void {
    if (this.disposed) return;

    const width = Math.max(1, Math.round(cssWidth));
    const height = Math.max(1, Math.round(cssHeight));
    const dpr = Number.isFinite(devicePixelRatio) ? Math.min(4, Math.max(0.5, devicePixelRatio)) : 1;

    this.screenWidth = width;
    this.screenHeight = height;

    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));

    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;

    this.requestRender();
  }

  /** Coalesces a draw into the next animation frame. */
  requestRender(): void {
    if (this.disposed || this.handle.isLost()) return;
    if (this.frameRequest !== 0) return;

    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      this.render();
      return;
    }

    this.frameRequest = raf(() => {
      this.frameRequest = 0;
      this.render();
    });
  }

  render(): void {
    if (this.disposed || this.handle.isLost()) return;

    const resources = this.resources;
    if (!resources) return;

    const gl = this.gl;
    const [r, g, b, a] = this.background;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);

    // The drawing buffer is premultiplied, so the clear color must be too.
    gl.clearColor(r * a, g * a, b * a, a);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.instanceCount <= 0) return;

    gl.useProgram(resources.program);
    gl.bindVertexArray(resources.vao);

    const matrix = viewMatrix(this.view, this.screenWidth, this.screenHeight);
    gl.uniformMatrix3fv(resources.uView, false, matrix);
    gl.uniform2f(resources.uCanvasSize, this.canvasWidth, this.canvasHeight);
    this.bindAtlasUniforms(resources);
    this.bindImageUniforms(resources);

    if (resources.instances.bytes === 0) return;

    const background = Math.min(this.backgroundCount, this.instanceCount);
    if (background === 0 || this.innerBlend === 'normal') {
      // One call: 4 vertices (triangle strip) × one instance per cell.
      this.applyBlend(this.innerBlend);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.instanceCount);
    } else {
      // The background is record 0 and always normal; the rest get the inner blend.
      this.applyBlend('normal');
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, background);

      const rest = this.instanceCount - background;
      if (rest > 0) {
        this.applyBlend(this.innerBlend);
        this.pointAttributes(background * INSTANCE_BYTE_STRIDE);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, rest);
        this.pointAttributes(0);
      }
    }

    gl.bindVertexArray(null);
  }

  /**
   * Sets the blend function for one draw. Colour is premultiplied, so each
   * function is written for a premultiplied source (rework-plan.md §4.8).
   * Alpha always accumulates with the normal "over" rule, except for `add`.
   */
  private applyBlend(mode: BlendMode): void {
    const gl = this.gl;
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    switch (mode) {
      case 'multiply':
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'screen':
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'add':
        gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      default:
        // normal, and overlay / difference, which fixed-function blending cannot do.
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.frameRequest !== 0) {
      globalThis.cancelAnimationFrame?.(this.frameRequest);
      this.frameRequest = 0;
    }

    this.destroyResources();
    this.handle.dispose();
  }

  /** Fits the whole content area, same margins as the `Viewport` component. */
  fitToContent(contentWidth: number, contentHeight: number): void {
    this.setView(fitView(contentWidth, contentHeight, this.screenWidth, this.screenHeight));
  }

  private createResources(): GLResources | null {
    const gl = this.gl;
    const program = createProgram(gl, SHAPE_VERTEX_SOURCE, SHAPE_FRAGMENT_SOURCE, 'shape');
    const instances = new DynamicBuffer(gl, gl.DYNAMIC_DRAW);

    const vao = gl.createVertexArray();
    const atlas = gl.createTexture();
    const images = gl.createTexture();
    const imageAspect = gl.createTexture();
    if (!vao || !atlas || !images || !imageAspect) {
      instances.dispose();
      if (vao) gl.deleteVertexArray(vao);
      for (const texture of [atlas, images, imageAspect]) if (texture) gl.deleteTexture(texture);
      gl.deleteProgram(program);
      return null;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, instances.name);
    this.setupAttributes();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    return {
      program,
      instances,
      vao,
      atlas,
      uView: getUniform(gl, program, SHAPE_UNIFORM.view),
      uCanvasSize: getUniform(gl, program, SHAPE_UNIFORM.canvasSize),
      uAtlas: getUniform(gl, program, SHAPE_UNIFORM.atlas),
      uAtlasSize: getUniform(gl, program, SHAPE_UNIFORM.atlasSize),
      uTilePx: getUniform(gl, program, SHAPE_UNIFORM.tilePx),
      uTilesPerRow: getUniform(gl, program, SHAPE_UNIFORM.tilesPerRow),
      uRange: getUniform(gl, program, SHAPE_UNIFORM.range),
      uAtlasReady: getUniform(gl, program, SHAPE_UNIFORM.atlasReady),
      images,
      imageAspect,
      uImages: getUniform(gl, program, SHAPE_UNIFORM.images),
      uImageAspect: getUniform(gl, program, SHAPE_UNIFORM.imageAspect),
      uImagesReady: getUniform(gl, program, SHAPE_UNIFORM.imagesReady),
    };
  }

  /** Attribute pointers for the interleaved record; called with the VAO bound. */
  private setupAttributes(firstRecordByte = 0): void {
    const gl = this.gl;

    const attribute = (location: number, size: number, field: number) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, INSTANCE_BYTE_STRIDE, firstRecordByte + field);
      gl.vertexAttribDivisor(location, 1);
    };

    attribute(SHAPE_ATTRIB.center, 2, INSTANCE_BYTE_OFFSET.x);
    attribute(SHAPE_ATTRIB.size, 2, INSTANCE_BYTE_OFFSET.sx);
    attribute(SHAPE_ATTRIB.rotation, 1, INSTANCE_BYTE_OFFSET.rot);
    attribute(SHAPE_ATTRIB.color, 4, INSTANCE_BYTE_OFFSET.r);
    attribute(SHAPE_ATTRIB.stroke, 1, INSTANCE_BYTE_OFFSET.strokeW);
    attribute(SHAPE_ATTRIB.strokeColor, 3, INSTANCE_BYTE_OFFSET.sr);
    attribute(SHAPE_ATTRIB.shape, 1, INSTANCE_BYTE_OFFSET.p0);
    attribute(SHAPE_ATTRIB.param, 1, INSTANCE_BYTE_OFFSET.p1);
    attribute(SHAPE_ATTRIB.setIndex, 1, INSTANCE_BYTE_OFFSET.setIndex);
  }

  /**
   * Re-points the instance attributes so that record 0 of the draw is the buffer
   * record `firstRecordByte / INSTANCE_BYTE_STRIDE`. Used to skip the background.
   * The VAO records the pointers, so this is undone with `pointAttributes(0)`.
   */
  private pointAttributes(firstRecordByte: number): void {
    const resources = this.resources;
    if (!resources) return;
    const gl = this.gl;
    // The VAO stays bound: render() is in the middle of drawing with it.
    gl.bindVertexArray(resources.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, resources.instances.name);
    this.setupAttributes(firstRecordByte);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private uploadInstances(): void {
    const resources = this.resources;
    const buffer = this.lastInstances;
    if (!resources || !buffer || this.handle.isLost()) return;

    // The attribute pointers are bound to `instances.name`; reallocate keeps the name.
    resources.instances.upload(buffer.data, this.instanceCount * INSTANCE_STRIDE);

    this.gl.bindVertexArray(resources.vao);
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, resources.instances.name);
    this.setupAttributes();
    this.gl.bindVertexArray(null);
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null);
  }

  /**
   * Uploads the glyph atlas as a single-channel texture.
   *
   * `UNPACK_ALIGNMENT` is 4 by default, which would skip padding bytes that R8
   * rows do not have: set it to 1 or every row but the first shifts.
   */
  private uploadAtlas(): void {
    const resources = this.resources;
    if (!resources || this.handle.isLost()) return;

    const gl = this.gl;
    const atlas = this.atlas;
    const usable =
      atlas !== null &&
      atlas.tilePx > 0 &&
      atlas.width > 0 &&
      atlas.height > 0 &&
      atlas.data.length >= atlas.width * atlas.height;

    gl.activeTexture(gl.TEXTURE0 + UNIT_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, resources.atlas);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    if (atlas && usable) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        atlas.width,
        atlas.height,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        atlas.data,
      );
    } else {
      // One texel, "far outside": complete without mipmaps, and glyphs are
      // switched off by the uniform anyway.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, EMPTY_ATLAS_TEXEL);
    }

    // Linear, no mipmaps: the SDF is smooth, so linear is the right filter and
    // mipmaps would blur the outline into the padding at low zoom.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Binds the atlas on unit 0 and sets the tile arithmetic; program is in use. */
  private bindAtlasUniforms(resources: GLResources): void {
    const gl = this.gl;
    const atlas = this.atlas;

    gl.activeTexture(gl.TEXTURE0 + UNIT_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, resources.atlas);
    gl.uniform1i(resources.uAtlas, UNIT_ATLAS);

    const ready = atlas !== null && atlas.tilePx > 0 && atlas.width > 0;
    if (!ready) {
      gl.uniform1f(resources.uAtlasReady, 0);
      return;
    }

    gl.uniform1f(resources.uAtlasReady, 1);
    gl.uniform2f(resources.uAtlasSize, atlas.width, atlas.height);
    gl.uniform1f(resources.uTilePx, atlas.tilePx);
    gl.uniform1f(resources.uTilesPerRow, Math.max(1, Math.round(atlas.width / atlas.tilePx)));
    gl.uniform1f(resources.uRange, atlas.range);
  }

  /**
   * Uploads the image set: the thumbnails as a mipmapped `TEXTURE_2D_ARRAY`, and
   * the aspects as one row of float texels the fragment stage reads by index.
   *
   * A set larger than the GPU's layer limit keeps its first layers; instances
   * past them read as transparent, which `uImagesReady` would not catch, so the
   * limit is also what `imageLayers` reports. The import cap
   * (`MAX_SET_IMAGES`) is under the limit of every desktop GPU.
   */
  private uploadImageSet(): void {
    const resources = this.resources;
    if (!resources || this.handle.isLost()) return;

    const gl = this.gl;
    const set = this.imageSet;
    const maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number;
    const maxWidth = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const stride = set ? set.size * set.size * 4 : 0;
    const usable =
      set !== null && set.count > 0 && set.size > 0 && set.pixels.length >= stride * set.count;
    const layers = usable ? Math.min(set.count, maxLayers, maxWidth) : 0;
    if (usable && layers < set.count) {
      console.warn(`[renderer] this GPU holds ${layers} images per set; ${set.count - layers} are not drawn`);
    }

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGES);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, resources.images);
    if (set && layers > 0) {
      gl.texImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        gl.RGBA8,
        set.size,
        set.size,
        layers,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        set.pixels.subarray(0, stride * layers),
      );
      // Mipmaps: a mosaic cell is often a few screen pixels, and level 0 at that
      // size would shimmer. The thumbnails are edge-padded, so a level never
      // pulls in a dark border.
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, EMPTY_IMAGE_TEXEL);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

    gl.activeTexture(gl.TEXTURE0 + UNIT_ASPECT);
    gl.bindTexture(gl.TEXTURE_2D, resources.imageAspect);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (set && layers > 0) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, layers, 1, 0, gl.RED, gl.FLOAT, set.aspect.subarray(0, layers));
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, EMPTY_ASPECT_TEXEL);
    }
    // R32F is not filterable: nearest, and read with texelFetch anyway.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);

    this.imageLayers = layers;
  }

  /** Binds the image array and the aspects; program is in use. */
  private bindImageUniforms(resources: GLResources): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGES);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, resources.images);
    gl.uniform1i(resources.uImages, UNIT_IMAGES);
    gl.activeTexture(gl.TEXTURE0 + UNIT_ASPECT);
    gl.bindTexture(gl.TEXTURE_2D, resources.imageAspect);
    gl.uniform1i(resources.uImageAspect, UNIT_ASPECT);
    gl.uniform1f(resources.uImagesReady, this.imageLayers > 0 ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
  }

  private destroyResources(): void {
    const resources = this.resources;
    if (!resources) return;
    const gl = this.gl;

    gl.deleteVertexArray(resources.vao);
    gl.deleteTexture(resources.atlas);
    gl.deleteTexture(resources.images);
    gl.deleteTexture(resources.imageAspect);
    resources.instances.dispose();
    gl.deleteProgram(resources.program);
    this.resources = null;
  }

  /** After `webglcontextrestored`: every GPU object must be built again. */
  private rebuild(): void {
    if (this.disposed) return;
    this.resources = this.createResources();
    if (this.lastInstances) {
      // Keep the count; only the GPU copy is gone.
      this.instanceCount = clampInstanceCount(this.lastInstances);
      this.uploadInstances();
    }
    // The atlas is kept on the CPU, so a restore does not re-run the font stage.
    this.uploadAtlas();
    this.uploadImageSet();
    this.render();
  }
}
