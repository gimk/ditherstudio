/**
 * Dynamic GPU buffers that keep their allocation while the data fits.
 *
 * Every frame the engine hands the renderer a Float32Array. Reallocating on
 * every upload would stall the driver, so the buffer only grows.
 */

export class DynamicBuffer {
  private buffer: WebGLBuffer | null;
  private capacityBytes = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly usage: number = gl.DYNAMIC_DRAW
  ) {
    this.buffer = gl.createBuffer();
    if (!this.buffer) throw new Error('Could not create a WebGL buffer object.');
  }

  /** The underlying name, for `vertexAttribPointer`. */
  get name(): WebGLBuffer {
    if (!this.buffer) throw new Error('The WebGL buffer was already disposed.');
    return this.buffer;
  }

  get bytes(): number {
    return this.capacityBytes;
  }

  /**
   * Uploads the first `floats` floats of `data`.
   * Grows the allocation only when the data no longer fits.
   */
  upload(data: Float32Array, floats: number): void {
    const gl = this.gl;
    const count = Math.max(0, Math.min(Math.floor(floats), data.length));
    const needed = count * 4;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.name);

    if (needed > this.capacityBytes) {
      // Over-allocate so a slowly growing grid does not reallocate every frame.
      const grown = Math.max(needed, Math.ceil(this.capacityBytes * 1.5));
      gl.bufferData(gl.ARRAY_BUFFER, grown, this.usage);
      this.capacityBytes = grown;
    }

    if (count > 0) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count);
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** Drops the allocation; the object is unusable afterwards. */
  dispose(): void {
    if (this.buffer) {
      this.gl.deleteBuffer(this.buffer);
      this.buffer = null;
    }
    this.capacityBytes = 0;
  }
}
