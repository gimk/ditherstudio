/**
 * WebGL2 context creation and lifecycle.
 *
 * Context loss is normal (driver reset, GPU switch, tab suspend). The context is
 * created once; a callback tells the owner when the GPU objects died and when it
 * may rebuild them.
 */

export type GLContextEvent = 'lost' | 'restored';

export interface GLContextOptions {
  /** Default true: the framebuffer stores premultiplied color. */
  premultipliedAlpha?: boolean;
  /** Default false: the shape shader antialiases itself. */
  antialias?: boolean;
  /** Default true: keep the drawing buffer until the page composites. */
  preserveDrawingBuffer?: boolean;
  /** Default true. */
  alpha?: boolean;
}

export interface GLContextHandle {
  readonly gl: WebGL2RenderingContext;
  /** True between `webglcontextlost` and `webglcontextrestored`. */
  readonly isLost: () => boolean;
  /** Removes the listeners. Call after releasing the GPU objects. */
  dispose: () => void;
}

export class GLUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GLUnsupportedError';
  }
}

/**
 * Creates a WebGL2 context on `canvas` and wires context loss handling.
 * Throws `GLUnsupportedError` when WebGL2 is not available, so the caller can
 * show a readable message instead of a blank canvas.
 */
export function createGLContext(
  canvas: HTMLCanvasElement,
  onEvent?: (event: GLContextEvent) => void,
  options: GLContextOptions = {}
): GLContextHandle {
  const attributes: WebGLContextAttributes = {
    alpha: options.alpha ?? true,
    premultipliedAlpha: options.premultipliedAlpha ?? true,
    antialias: options.antialias ?? false,
    preserveDrawingBuffer: options.preserveDrawingBuffer ?? true,
    depth: false,
    stencil: false,
    desynchronized: false,
    powerPreference: 'high-performance',
  };

  const gl = canvas.getContext('webgl2', attributes) as WebGL2RenderingContext | null;
  if (!gl) {
    throw new GLUnsupportedError(
      'WebGL2 is not available in this browser. Enable hardware acceleration, or use a recent Chrome, Firefox, Edge or Safari.'
    );
  }

  let lost = false;

  const handleLost = (event: Event) => {
    // Without preventDefault the context is never restored.
    event.preventDefault();
    lost = true;
    onEvent?.('lost');
  };

  const handleRestored = () => {
    lost = false;
    onEvent?.('restored');
  };

  canvas.addEventListener('webglcontextlost', handleLost as EventListener);
  canvas.addEventListener('webglcontextrestored', handleRestored);

  return {
    gl,
    isLost: () => lost || gl.isContextLost(),
    dispose: () => {
      // Listeners only. The context itself is left to the garbage collector:
      // a canvas keeps one context for its whole life, and React remounts (Strict
      // mode, hot reload) reuse the same element. Releasing it here would hand a
      // dead context to the next renderer, and every shader would fail to compile.
      canvas.removeEventListener('webglcontextlost', handleLost as EventListener);
      canvas.removeEventListener('webglcontextrestored', handleRestored);
    },
  };
}
