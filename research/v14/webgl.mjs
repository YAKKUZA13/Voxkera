const VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec4 data;
uniform float side;
flat out uvec2 attributes;
void main() {
  gl_Position = vec4(2.0 * float(data.x) / side - 1.0, 1.0 - 2.0 * float(data.z) / side, 0.0, 1.0);
  attributes = data.yw;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
flat in uvec2 attributes;
out vec4 outColor;
void main() {
  uint top = attributes.x;
  uint mask = attributes.y & 15u;
  uint material = attributes.y >> 4u;
  outColor = vec4(vec3(79u + 6u * top, 115u - 3u * mask, 82u + 2u * material) / 255.0, 1.0);
}`;

export function createWebGl(canvas, side) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 unavailable');
  const compile = (type, text) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const vertex = compile(gl.VERTEX_SHADER, VERTEX), fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.uniform1f(gl.getUniformLocation(program, 'side'), side);
  gl.disable(gl.DITHER);
  const vertexBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
  const bufferBytes = side * side * 96;
  gl.bufferData(gl.ARRAY_BUFFER, bufferBytes, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, 16, 0);
  gl.viewport(0, 0, canvas.width, canvas.height);
  canvas.hidden = false;
  const rendererInfo = gl.getExtension('WEBGL_debug_renderer_info');

  function draw(vertices) {
    const start = performance.now();
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
    const uploaded = performance.now();
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 4);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const drawn = performance.now();
    return { sync, uploadMs: uploaded - start, drawSubmitMs: drawn - uploaded };
  }

  async function finish(sync) {
    const start = performance.now();
    let polls = 0;
    try {
      for (;;) {
        const status = gl.clientWaitSync(sync, 0, 0);
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) return { fenceWaitMs: performance.now() - start, polls };
        if (status === gl.WAIT_FAILED || performance.now() - start > 10000) throw new Error('WebGL fence did not signal');
        polls++;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    } finally { gl.deleteSync(sync); }
  }

  function pixels() {
    const { width, height } = canvas, stride = width * 4;
    const data = new Uint8Array(stride * height), flipped = new Uint8Array(data.length);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (let row = 0; row < height; row++) flipped.set(data.subarray(row * stride, (row + 1) * stride), (height - row - 1) * stride);
    return flipped;
  }

  return {
    draw, finish, pixels, bufferBytes,
    renderer: rendererInfo ? gl.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    dispose() {
      gl.disableVertexAttribArray(0);
      gl.deleteBuffer(vertexBuffer);
      gl.deleteProgram(program);
      canvas.hidden = true;
    },
  };
}
