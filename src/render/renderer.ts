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

import {
  clampInstanceCount,
  INSTANCE_BYTE_OFFSET,
  INSTANCE_BYTE_STRIDE,
  INSTANCE_STRIDE,
  type InstanceBuffer,
} from '../core/instances/types';
import { DynamicBuffer } from './gl/buffers';
import { createGLContext, type GLContextHandle } from './gl/context';
import { createProgram, getUniform } from './gl/program';
import { SHAPE_ATTRIB, SHAPE_FRAGMENT_SOURCE, SHAPE_UNIFORM, SHAPE_VERTEX_SOURCE } from './shaders/shape';
import { fitView, viewMatrix, type View } from './viewport';

/** Straight (non-premultiplied) color, components 0..1. */
export type Color = [number, number, number, number];

export interface RenderBackend {
  setInstances(buffer: InstanceBuffer): void;
  setView(view: View): void;
  setBackground(color: Color): void;
  resize(cssWidth: number, cssHeight: number, devicePixelRatio: number): void;
  /** Draws immediately. */
  render(): void;
  dispose(): void;
}

const DEFAULT_VIEW: View = { centerX: 0.5, centerY: 0.5, zoom: 1 };
const DEFAULT_BACKGROUND: Color = [0.02, 0.02, 0.02, 1];

interface GLResources {
  program: WebGLProgram;
  instances: DynamicBuffer;
  vao: WebGLVertexArrayObject;
  uView: WebGLUniformLocation | null;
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
  }

  get isContextLost(): boolean {
    return this.handle.isLost();
  }

  /** Uploads the instance data. Reuses the GPU allocation while it fits. */
  setInstances(buffer: InstanceBuffer): void {
    if (this.disposed) return;
    this.lastInstances = buffer;
    this.instanceCount = clampInstanceCount(buffer);
    this.uploadInstances();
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
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // The drawing buffer is premultiplied, so the clear color must be too.
    gl.clearColor(r * a, g * a, b * a, a);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.instanceCount <= 0) return;

    gl.useProgram(resources.program);
    gl.bindVertexArray(resources.vao);

    const matrix = viewMatrix(this.view, this.screenWidth, this.screenHeight);
    gl.uniformMatrix3fv(resources.uView, false, matrix);

    if (resources.instances.bytes === 0) return;

    // One call: 4 vertices (triangle strip) × one instance per cell.
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.instanceCount);

    gl.bindVertexArray(null);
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
    if (!vao) {
      instances.dispose();
      gl.deleteProgram(program);
      return null;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, instances.name);
    this.setupAttributes();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    return { program, instances, vao, uView: getUniform(gl, program, SHAPE_UNIFORM.view) };
  }

  /** Attribute pointers for the interleaved record; called with the VAO bound. */
  private setupAttributes(): void {
    const gl = this.gl;

    const attribute = (location: number, size: number, field: number) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, INSTANCE_BYTE_STRIDE, field);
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

  private destroyResources(): void {
    const resources = this.resources;
    if (!resources) return;
    const gl = this.gl;

    gl.deleteVertexArray(resources.vao);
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
    this.render();
  }
}
