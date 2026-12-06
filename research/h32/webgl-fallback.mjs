export function renderFallback(input, geometry) {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 64;
  const gl = canvas.getContext('webgl2');
  if (!gl) return { status: 'unsupported', reason: 'no-WebGL2-context' };
  const shaders = [], buffers = [];
  const program = gl.createProgram();
  try {
    for (const [type, source] of [
      [gl.VERTEX_SHADER, `#version 300 es
        layout(location=0) in vec3 position;
        layout(location=1) in vec4 color;
        uniform vec3 center;
        uniform float scale;
        out vec4 paint;
        void main() {
          vec3 local = (position - center) * scale;
          gl_Position = vec4(
            dot(local, vec3(0.8, 0.0, -0.6)) * 0.67,
            dot(local, vec3(-0.3, 0.8660254, -0.4)),
            dot(local, vec3(-0.52, -0.5, -0.69)),
            1.0);
          paint = color;
        }`],
      [gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        in vec4 paint;
        out vec4 pixel;
        void main() { pixel = paint; }`],
    ]) {
      const shader = gl.createShader(type);
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    for (const [index, components, values] of [[0, 3, geometry.positions], [1, 4, geometry.colors]]) {
      const buffer = gl.createBuffer();
      buffers.push(buffer);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(values), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, components, gl.FLOAT, false, 0, 0);
    }
    const indexBuffer = gl.createBuffer();
    buffers.push(indexBuffer);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(geometry.indices), gl.STATIC_DRAW);
    gl.uniform3fv(gl.getUniformLocation(program, 'center'), input.origin.map(value => value + (input.side - 1) / 2));
    gl.uniform1f(gl.getUniformLocation(program, 'scale'), 0.8 / input.side);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, geometry.indices.length, gl.UNSIGNED_INT, 0);
    const rgba = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    let paintedPixels = 0;
    for (let i = 0; i < rgba.length; i += 4) paintedPixels += Number((rgba[i] | rgba[i + 1] | rgba[i + 2]) !== 0);
    if (gl.getError() !== gl.NO_ERROR || (geometry.indices.length && paintedPixels === 0)) throw new Error('CPU fallback draw failed');
    return { status: 'completed', paintedPixels };
  } finally {
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    for (const shader of shaders) gl.deleteShader(shader);
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
