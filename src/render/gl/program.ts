/**
 * Shader compilation and program linking, with errors a human can read.
 */

export class ShaderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShaderError';
  }
}

function numberedSource(source: string): string {
  return source
    .split('\n')
    .map((line, index) => `${String(index + 1).padStart(3, ' ')} | ${line}`)
    .join('\n');
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  label: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new ShaderError(`Could not create the ${label} shader object.`);
  }

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)?.trim() || '(no log)';
    gl.deleteShader(shader);
    throw new ShaderError(
      `${label} shader failed to compile:\n${log}\n\n${numberedSource(source)}`
    );
  }

  return shader;
}

/** Compiles and links `vertexSource` + `fragmentSource`. Throws `ShaderError`. */
export function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
  label = 'shape'
): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource, `${label} vertex`);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource, `${label} fragment`);

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new ShaderError(`Could not create the ${label} program object.`);
  }

  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);

  // The shader objects can go once they are linked in.
  gl.detachShader(program, vertex);
  gl.detachShader(program, fragment);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program)?.trim() || '(no log)';
    gl.deleteProgram(program);
    throw new ShaderError(`${label} program failed to link:\n${log}`);
  }

  return program;
}

/**
 * Uniform location, or null when the compiler dropped it (unused uniform).
 * Null is not an error: `uniform*` calls accept null locations.
 */
export function getUniform(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  name: string
): WebGLUniformLocation | null {
  return gl.getUniformLocation(program, name);
}
