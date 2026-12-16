/**
 * WebGL2 renderer for instanced cell shapes and multi-layer compositing.
 *
 * Design (rework-plan.md §8):
 * - one `drawArraysInstanced` per layer, one triangle-strip quad per instance;
 * - per-instance attributes read straight from the interleaved InstanceBuffer;
 * - pan and zoom are a uniform, so no stage re-runs;
 * - with one visible layer at opacity 1 and blend normal, draws directly to the
 *   default framebuffer (fast path); otherwise each layer renders to an offscreen
 *   framebuffer and a composite pass applies opacity and blend mode.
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
import {
  BLEND_MODE_INDEX,
  COMPOSITE_FRAGMENT_SOURCE,
  COMPOSITE_UNIFORM,
  COMPOSITE_VERTEX_SOURCE,
} from './composite';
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

export interface RenderLayer {
  id: string;
  instances: InstanceBuffer;
  opacity: number;
  blend: BlendMode;
  innerBlend: BlendMode;
}

export interface RenderBackend {
  setFrame(background: InstanceBuffer, backgroundCount: number, layers: readonly RenderLayer[]): void;
  setGlyphAtlases(atlases: ReadonlyMap<string, GlyphAtlas | null>): void;
  setImageSets(sets: ReadonlyMap<string, ImageSetTextures | null>): void;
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
const NO_CLIP = 1e7;

const EMPTY_ATLAS_TEXEL = new Uint8Array([255]);
const EMPTY_IMAGE_TEXEL = new Uint8Array([0, 0, 0, 0]);
const EMPTY_ASPECT_TEXEL = new Float32Array([1]);

const UNIT_ATLAS = 0;
const UNIT_IMAGES = 1;
const UNIT_ASPECT = 2;

interface InstanceGpuSlot {
  buffer: DynamicBuffer;
  vao: WebGLVertexArrayObject;
  count: number;
  lastBuffer: InstanceBuffer | null;
}

interface AtlasGpuEntry {
  atlas: GlyphAtlas | null;
  texture: WebGLTexture;
}

interface ImageSetGpuEntry {
  set: ImageSetTextures | null;
  images: WebGLTexture;
  imageAspect: WebGLTexture;
  layers: number;
}

interface CompositeFbos {
  width: number;
  height: number;
  layerFbo: WebGLFramebuffer;
  layerTex: WebGLTexture;
  accumFbo: [WebGLFramebuffer, WebGLFramebuffer];
  accumTex: [WebGLTexture, WebGLTexture];
}

interface GLResources {
  program: WebGLProgram;
  uView: WebGLUniformLocation | null;
  uCanvasSize: WebGLUniformLocation | null;
  uAtlas: WebGLUniformLocation | null;
  uAtlasSize: WebGLUniformLocation | null;
  uTilePx: WebGLUniformLocation | null;
  uTilesPerRow: WebGLUniformLocation | null;
  uRange: WebGLUniformLocation | null;
  uAtlasReady: WebGLUniformLocation | null;
  uImages: WebGLUniformLocation | null;
  uImageAspect: WebGLUniformLocation | null;
  uImagesReady: WebGLUniformLocation | null;

  emptyAtlas: WebGLTexture;
  emptyImages: WebGLTexture;
  emptyAspect: WebGLTexture;

  compositeProgram: WebGLProgram;
  compositeVao: WebGLVertexArrayObject;
  uDst: WebGLUniformLocation | null;
  uSrc: WebGLUniformLocation | null;
  uOpacity: WebGLUniformLocation | null;
  uBlend: WebGLUniformLocation | null;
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

  private bgData: InstanceBuffer | null = null;
  private bgCount = 0;
  private layers: RenderLayer[] = [];

  private bgSlot: InstanceGpuSlot | null = null;
  private layerSlots: InstanceGpuSlot[] = [];

  private atlases = new Map<string, GlyphAtlas | null>();
  private atlasEntries = new Map<string, AtlasGpuEntry>();

  private imageSets = new Map<string, ImageSetTextures | null>();
  private imageEntries = new Map<string, ImageSetGpuEntry>();

  private fbos: CompositeFbos | null = null;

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
    });
    this.gl = this.handle.gl;
    this.resources = this.createResources();
  }

  get isContextLost(): boolean {
    return this.handle.isLost();
  }

  setFrame(background: InstanceBuffer, backgroundCount: number, layers: readonly RenderLayer[]): void {
    if (this.disposed) return;
    this.bgData = background;
    this.bgCount = backgroundCount >= 1 ? Math.min(1, clampInstanceCount(background)) : 0;
    this.layers = [...layers];
    this.uploadAllInstances();
    this.requestRender();
  }

  setGlyphAtlases(atlases: ReadonlyMap<string, GlyphAtlas | null>): void {
    if (this.disposed) return;
    this.atlases = new Map(atlases);
    this.syncAtlases();
    this.requestRender();
  }

  setImageSets(sets: ReadonlyMap<string, ImageSetTextures | null>): void {
    if (this.disposed) return;
    this.imageSets = new Map(sets);
    this.syncImageSets();
    this.requestRender();
  }

  setCanvasRect(width: number, height: number): void {
    if (this.disposed) return;
    const w = Number.isFinite(width) && width > 0 ? width : NO_CLIP;
    const h = Number.isFinite(height) && height > 0 ? height : NO_CLIP;
    if (w === this.canvasWidth && h === this.canvasHeight) return;
    this.canvasWidth = w;
    this.canvasHeight = h;
    this.requestRender();
  }

  setView(view: View): void {
    if (this.disposed) return;
    this.view = view;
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
    const matrix = viewMatrix(this.view, this.screenWidth, this.screenHeight);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);

    // Fast path: 0 layers, or 1 layer with opacity 1 and blend normal.
    if (this.layers.length === 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.enable(gl.BLEND);
      gl.clearColor(r * a, g * a, b * a, a);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.drawBackground(resources, matrix);
      gl.bindVertexArray(null);
      return;
    }

    if (this.layers.length === 1) {
      const only = this.layers[0];
      if (only.opacity >= 1 - 1e-6 && only.blend === 'normal') {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.enable(gl.BLEND);
        gl.clearColor(r * a, g * a, b * a, a);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.drawBackground(resources, matrix);
        this.drawLayer(resources, matrix, only, this.layerSlots[0]);
        gl.bindVertexArray(null);
        return;
      }
    }

    // Multi-layer / composite path: each layer renders to layerFbo, then composites.
    const fbos = this.ensureFbos(this.canvas.width, this.canvas.height);
    if (!fbos) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.accumFbo[0]);
    gl.enable(gl.BLEND);
    gl.clearColor(r * a, g * a, b * a, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.drawBackground(resources, matrix);

    let readIdx = 0;
    for (let i = 0; i < this.layers.length; i += 1) {
      const layer = this.layers[i];
      const slot = this.layerSlots[i];

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbos.layerFbo);
      gl.enable(gl.BLEND);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.drawLayer(resources, matrix, layer, slot);

      const isLast = i === this.layers.length - 1;
      gl.bindFramebuffer(gl.FRAMEBUFFER, isLast ? null : fbos.accumFbo[1 - readIdx]);
      gl.disable(gl.BLEND);
      gl.useProgram(resources.compositeProgram);
      gl.bindVertexArray(resources.compositeVao);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fbos.accumTex[readIdx]);
      gl.uniform1i(resources.uDst, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fbos.layerTex);
      gl.uniform1i(resources.uSrc, 1);

      gl.uniform1f(resources.uOpacity, layer.opacity);
      gl.uniform1i(resources.uBlend, BLEND_MODE_INDEX[layer.blend] ?? 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      readIdx = 1 - readIdx;
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    gl.enable(gl.BLEND);
  }

  private drawBackground(resources: GLResources, matrix: Float32Array): void {
    const slot = this.bgSlot;
    if (!slot || this.bgCount <= 0 || slot.buffer.bytes === 0) return;

    const gl = this.gl;
    gl.useProgram(resources.program);
    gl.bindVertexArray(slot.vao);
    gl.uniformMatrix3fv(resources.uView, false, matrix);
    gl.uniform2f(resources.uCanvasSize, this.canvasWidth, this.canvasHeight);
    this.bindEmptyTextures(resources);
    this.applyBlend('normal');
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.bgCount);
  }

  private drawLayer(
    resources: GLResources,
    matrix: Float32Array,
    layer: RenderLayer,
    slot: InstanceGpuSlot | undefined,
  ): void {
    if (!slot || slot.count <= 0 || slot.buffer.bytes === 0) return;

    const gl = this.gl;
    gl.useProgram(resources.program);
    gl.bindVertexArray(slot.vao);
    gl.uniformMatrix3fv(resources.uView, false, matrix);
    gl.uniform2f(resources.uCanvasSize, this.canvasWidth, this.canvasHeight);
    this.bindAtlasUniforms(resources, layer.id);
    this.bindImageUniforms(resources, layer.id);
    this.applyBlend(layer.innerBlend);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, slot.count);
  }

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

  fitToContent(contentWidth: number, contentHeight: number): void {
    this.setView(fitView(contentWidth, contentHeight, this.screenWidth, this.screenHeight));
  }

  private createResources(): GLResources | null {
    const gl = this.gl;
    const program = createProgram(gl, SHAPE_VERTEX_SOURCE, SHAPE_FRAGMENT_SOURCE, 'shape');
    const compositeProgram = createProgram(
      gl,
      COMPOSITE_VERTEX_SOURCE,
      COMPOSITE_FRAGMENT_SOURCE,
      'composite',
    );
    const compositeVao = gl.createVertexArray();
    const emptyAtlas = gl.createTexture();
    const emptyImages = gl.createTexture();
    const emptyAspect = gl.createTexture();

    if (!compositeVao || !emptyAtlas || !emptyImages || !emptyAspect) {
      if (compositeVao) gl.deleteVertexArray(compositeVao);
      for (const tex of [emptyAtlas, emptyImages, emptyAspect]) if (tex) gl.deleteTexture(tex);
      gl.deleteProgram(program);
      gl.deleteProgram(compositeProgram);
      return null;
    }

    this.initPlaceholderTextures(emptyAtlas, emptyImages, emptyAspect);

    return {
      program,
      uView: getUniform(gl, program, SHAPE_UNIFORM.view),
      uCanvasSize: getUniform(gl, program, SHAPE_UNIFORM.canvasSize),
      uAtlas: getUniform(gl, program, SHAPE_UNIFORM.atlas),
      uAtlasSize: getUniform(gl, program, SHAPE_UNIFORM.atlasSize),
      uTilePx: getUniform(gl, program, SHAPE_UNIFORM.tilePx),
      uTilesPerRow: getUniform(gl, program, SHAPE_UNIFORM.tilesPerRow),
      uRange: getUniform(gl, program, SHAPE_UNIFORM.range),
      uAtlasReady: getUniform(gl, program, SHAPE_UNIFORM.atlasReady),
      uImages: getUniform(gl, program, SHAPE_UNIFORM.images),
      uImageAspect: getUniform(gl, program, SHAPE_UNIFORM.imageAspect),
      uImagesReady: getUniform(gl, program, SHAPE_UNIFORM.imagesReady),
      emptyAtlas,
      emptyImages,
      emptyAspect,
      compositeProgram,
      compositeVao,
      uDst: getUniform(gl, compositeProgram, COMPOSITE_UNIFORM.dst),
      uSrc: getUniform(gl, compositeProgram, COMPOSITE_UNIFORM.src),
      uOpacity: getUniform(gl, compositeProgram, COMPOSITE_UNIFORM.opacity),
      uBlend: getUniform(gl, compositeProgram, COMPOSITE_UNIFORM.blend),
    };
  }

  private initPlaceholderTextures(
    emptyAtlas: WebGLTexture,
    emptyImages: WebGLTexture,
    emptyAspect: WebGLTexture,
  ): void {
    const gl = this.gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.activeTexture(gl.TEXTURE0 + UNIT_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, emptyAtlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, EMPTY_ATLAS_TEXEL);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);

    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGES);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, emptyImages);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, EMPTY_IMAGE_TEXEL);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

    gl.activeTexture(gl.TEXTURE0 + UNIT_ASPECT);
    gl.bindTexture(gl.TEXTURE_2D, emptyAspect);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, EMPTY_ASPECT_TEXEL);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  private createSlot(): InstanceGpuSlot | null {
    const gl = this.gl;
    const buffer = new DynamicBuffer(gl, gl.DYNAMIC_DRAW);
    const vao = gl.createVertexArray();
    if (!vao) {
      buffer.dispose();
      return null;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer.name);
    this.setupAttributes();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    return { buffer, vao, count: 0, lastBuffer: null };
  }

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

  private uploadSlot(slot: InstanceGpuSlot, data: InstanceBuffer, count: number): void {
    const gl = this.gl;
    slot.count = count;
    slot.lastBuffer = data;
    if (count <= 0) return;
    slot.buffer.upload(data.data, count * INSTANCE_STRIDE);
    gl.bindVertexArray(slot.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, slot.buffer.name);
    this.setupAttributes();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private uploadAllInstances(): void {
    if (!this.resources || this.handle.isLost()) return;

    if (this.bgData && this.bgCount > 0) {
      if (!this.bgSlot) this.bgSlot = this.createSlot();
      if (this.bgSlot) this.uploadSlot(this.bgSlot, this.bgData, this.bgCount);
    }

    while (this.layerSlots.length < this.layers.length) {
      const slot = this.createSlot();
      if (!slot) break;
      this.layerSlots.push(slot);
    }
    for (let i = 0; i < this.layers.length; i += 1) {
      const slot = this.layerSlots[i];
      if (!slot) continue;
      const count = clampInstanceCount(this.layers[i].instances);
      this.uploadSlot(slot, this.layers[i].instances, count);
    }
  }

  private syncAtlases(): void {
    if (!this.resources || this.handle.isLost()) return;
    const gl = this.gl;

    for (const [id, entry] of this.atlasEntries) {
      if (!this.atlases.has(id)) {
        gl.deleteTexture(entry.texture);
        this.atlasEntries.delete(id);
      }
    }

    for (const [id, atlas] of this.atlases) {
      let entry = this.atlasEntries.get(id);
      if (entry && entry.atlas === atlas) continue;
      if (!entry) {
        const texture = gl.createTexture();
        if (!texture) continue;
        entry = { atlas: null, texture };
        this.atlasEntries.set(id, entry);
      }
      entry.atlas = atlas;
      this.uploadAtlasTexture(entry.texture, atlas);
    }
  }

  private uploadAtlasTexture(texture: WebGLTexture, atlas: GlyphAtlas | null): void {
    const gl = this.gl;
    const usable =
      atlas !== null &&
      atlas.tilePx > 0 &&
      atlas.width > 0 &&
      atlas.height > 0 &&
      atlas.data.length >= atlas.width * atlas.height;

    gl.activeTexture(gl.TEXTURE0 + UNIT_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    if (atlas && usable) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, atlas.width, atlas.height, 0, gl.RED, gl.UNSIGNED_BYTE, atlas.data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, EMPTY_ATLAS_TEXEL);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private syncImageSets(): void {
    if (!this.resources || this.handle.isLost()) return;
    const gl = this.gl;

    for (const [id, entry] of this.imageEntries) {
      if (!this.imageSets.has(id)) {
        gl.deleteTexture(entry.images);
        gl.deleteTexture(entry.imageAspect);
        this.imageEntries.delete(id);
      }
    }

    for (const [id, set] of this.imageSets) {
      let entry = this.imageEntries.get(id);
      if (entry && entry.set === set) continue;
      if (!entry) {
        const images = gl.createTexture();
        const imageAspect = gl.createTexture();
        if (!images || !imageAspect) {
          if (images) gl.deleteTexture(images);
          if (imageAspect) gl.deleteTexture(imageAspect);
          continue;
        }
        entry = { set: null, images, imageAspect, layers: 0 };
        this.imageEntries.set(id, entry);
      }
      entry.set = set;
      entry.layers = this.uploadImageSetTextures(entry.images, entry.imageAspect, set);
    }
  }

  private uploadImageSetTextures(
    imagesTex: WebGLTexture,
    aspectTex: WebGLTexture,
    set: ImageSetTextures | null,
  ): number {
    const gl = this.gl;
    const maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number;
    const maxWidth = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const stride = set ? set.size * set.size * 4 : 0;
    const usable = set !== null && set.count > 0 && set.size > 0 && set.pixels.length >= stride * set.count;
    const layers = usable ? Math.min(set.count, maxLayers, maxWidth) : 0;

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGES);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, imagesTex);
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
    gl.bindTexture(gl.TEXTURE_2D, aspectTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (set && layers > 0) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, layers, 1, 0, gl.RED, gl.FLOAT, set.aspect.subarray(0, layers));
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, EMPTY_ASPECT_TEXEL);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);

    return layers;
  }

  private bindEmptyTextures(resources: GLResources): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + UNIT_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, resources.emptyAtlas);
    gl.uniform1i(resources.uAtlas, UNIT_ATLAS);
    gl.uniform1f(resources.uAtlasReady, 0);

    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGES);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, resources.emptyImages);
    gl.uniform1i(resources.uImages, UNIT_IMAGES);
    gl.activeTexture(gl.TEXTURE0 + UNIT_ASPECT);
    gl.bindTexture(gl.TEXTURE_2D, resources.emptyAspect);
    gl.uniform1i(resources.uImageAspect, UNIT_ASPECT);
    gl.uniform1f(resources.uImagesReady, 0);
    gl.activeTexture(gl.TEXTURE0);
  }

  private bindAtlasUniforms(resources: GLResources, layerId: string): void {
    const gl = this.gl;
    const entry = this.atlasEntries.get(layerId);
    const atlas = entry?.atlas ?? null;

    gl.activeTexture(gl.TEXTURE0 + UNIT_ATLAS);
    gl.bindTexture(gl.TEXTURE_2D, entry ? entry.texture : resources.emptyAtlas);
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

  private bindImageUniforms(resources: GLResources, layerId: string): void {
    const gl = this.gl;
    const entry = this.imageEntries.get(layerId);

    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGES);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, entry ? entry.images : resources.emptyImages);
    gl.uniform1i(resources.uImages, UNIT_IMAGES);
    gl.activeTexture(gl.TEXTURE0 + UNIT_ASPECT);
    gl.bindTexture(gl.TEXTURE_2D, entry ? entry.imageAspect : resources.emptyAspect);
    gl.uniform1i(resources.uImageAspect, UNIT_ASPECT);
    gl.uniform1f(resources.uImagesReady, entry && entry.layers > 0 ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
  }

  private ensureFbos(width: number, height: number): CompositeFbos | null {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (this.fbos && this.fbos.width === w && this.fbos.height === h) return this.fbos;

    this.destroyFbos();
    const gl = this.gl;

    const makeTarget = (): { fbo: WebGLFramebuffer; tex: WebGLTexture } | null => {
      const fbo = gl.createFramebuffer();
      const tex = gl.createTexture();
      if (!fbo || !tex) {
        if (fbo) gl.deleteFramebuffer(fbo);
        if (tex) gl.deleteTexture(tex);
        return null;
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return { fbo, tex };
    };

    const layer = makeTarget();
    const a0 = makeTarget();
    const a1 = makeTarget();
    if (!layer || !a0 || !a1) {
      for (const t of [layer, a0, a1]) {
        if (t) {
          gl.deleteFramebuffer(t.fbo);
          gl.deleteTexture(t.tex);
        }
      }
      return null;
    }

    this.fbos = {
      width: w,
      height: h,
      layerFbo: layer.fbo,
      layerTex: layer.tex,
      accumFbo: [a0.fbo, a1.fbo],
      accumTex: [a0.tex, a1.tex],
    };
    return this.fbos;
  }

  private destroyFbos(): void {
    if (!this.fbos) return;
    const gl = this.gl;
    gl.deleteFramebuffer(this.fbos.layerFbo);
    gl.deleteTexture(this.fbos.layerTex);
    gl.deleteFramebuffer(this.fbos.accumFbo[0]);
    gl.deleteTexture(this.fbos.accumTex[0]);
    gl.deleteFramebuffer(this.fbos.accumFbo[1]);
    gl.deleteTexture(this.fbos.accumTex[1]);
    this.fbos = null;
  }

  private destroySlot(slot: InstanceGpuSlot): void {
    this.gl.deleteVertexArray(slot.vao);
    slot.buffer.dispose();
  }

  private destroyResources(): void {
    const resources = this.resources;
    const gl = this.gl;

    if (this.bgSlot) {
      this.destroySlot(this.bgSlot);
      this.bgSlot = null;
    }
    for (const slot of this.layerSlots) this.destroySlot(slot);
    this.layerSlots = [];

    for (const entry of this.atlasEntries.values()) gl.deleteTexture(entry.texture);
    this.atlasEntries.clear();

    for (const entry of this.imageEntries.values()) {
      gl.deleteTexture(entry.images);
      gl.deleteTexture(entry.imageAspect);
    }
    this.imageEntries.clear();

    this.destroyFbos();

    if (resources) {
      gl.deleteVertexArray(resources.compositeVao);
      gl.deleteTexture(resources.emptyAtlas);
      gl.deleteTexture(resources.emptyImages);
      gl.deleteTexture(resources.emptyAspect);
      gl.deleteProgram(resources.program);
      gl.deleteProgram(resources.compositeProgram);
      this.resources = null;
    }
  }

  private rebuild(): void {
    if (this.disposed) return;
    this.bgSlot = null;
    this.layerSlots = [];
    this.atlasEntries.clear();
    this.imageEntries.clear();
    this.fbos = null;
    this.resources = this.createResources();
    this.uploadAllInstances();
    this.syncAtlases();
    this.syncImageSets();
    this.render();
  }
}
