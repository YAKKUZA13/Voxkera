import { colors } from '../../examples/terrain/src/world.ts';
import { brightness } from './unit-faces.mjs';

const cameraSource = /* wgsl */ `
struct Camera {
  origin: vec4f,
  right: vec4f,
  up: vec4f,
  depth: vec4f,
}
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
}
@group(0) @binding(0) var<uniform> camera: Camera;

fn project(position: vec3f, color: vec4f) -> Vertex {
  let rel = position - camera.origin.xyz;
  return Vertex(vec4f(dot(rel, camera.right.xyz), dot(rel, camera.up.xyz),
    0.5 + dot(rel, camera.depth.xyz), 1.0), color);
}

@fragment
fn fragmentMain(vertex: Vertex) -> @location(0) vec4f {
  return vertex.color;
}
`;

const palette = Array.from({ length: 6 }, (_, direction) => colors.slice(1).flatMap(material =>
  Array.from({ length: 4 }, (_, level) => `vec4f(${material.map(channel => Math.fround(channel * brightness(direction, level))).join(', ')}, 1.0)`),
)).flat();

export const compactTerrainShader = (projection, quads) => projection + /* wgsl */ `
struct Chunk {
  origin: vec3f,
  side: u32,
}
@group(1) @binding(0) var<storage, read> faces: array<u32>;
@group(1) @binding(1) var<uniform> chunk: Chunk;
const AOS = array<u32, 4>(55u, 72u, 88u, 100u);
const DEFAULT_CORNERS = array<u32, 6>(0u, 1u, 2u, 0u, 2u, 3u);
const ALTERNATE_CORNERS = array<u32, 6>(0u, 1u, 3u, 1u, 2u, 3u);
const PALETTE = array<vec4f, ${palette.length}>(${palette.join(',\n')});

@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Vertex {
  let word = faces[index * ${quads ? 2 : 1}u];
  let spans = ${quads ? 'faces[index * 2u + 1u]' : '129u'};
  let voxel = word & 262143u;
  let side = chunk.side;
  var point = vec3f(vec3u(voxel % side, voxel / side % side, voxel / (side * side))) + chunk.origin;
  let direction = (word >> 18u) & 7u;
  let material = (word >> 21u) & 3u;
  let ao = word >> 23u;
  let axis = direction / 2u;
  let positive = direction % 2u == 1u;
  var triangleVertex = vertex;
  if !positive && vertex % 3u != 0u {
    triangleVertex = select(vertex + 1u, vertex - 1u, vertex % 3u == 2u);
  }
  let flip = AOS[ao & 3u] + AOS[(ao >> 4u) & 3u] > AOS[(ao >> 2u) & 3u] + AOS[(ao >> 6u) & 3u];
  let corner = select(DEFAULT_CORNERS[triangleVertex], ALTERNATE_CORNERS[triangleVertex], flip);
  point[axis] += select(-0.5, 0.5, positive);
  point[(axis + 1u) % 3u] += select(-0.5, f32(spans & 127u) - 0.5, corner == 1u || corner == 2u);
  point[(axis + 2u) % 3u] += select(-0.5, f32(spans >> 7u) - 0.5, corner >= 2u);
  let paletteIndex = (direction * 3u + material - 1u) * 4u + ((ao >> (2u * corner)) & 3u);
  return project(point, PALETTE[paletteIndex]);
}
`;

const expandedSource = cameraSource + /* wgsl */ `
@vertex
fn vertexMain(@location(0) position: vec3f, @location(1) color: vec4f) -> Vertex {
  return project(position, color);
}
`;

const clear = { r: 0.047, g: 0.068, b: 0.086, a: 1 };
const format = 'rgba8unorm';
const depthFormat = 'depth32float';
const align4 = value => Math.ceil(value / 4) * 4;

export async function createRenderer(device, { width, height, greedy = false }) {
  const start = performance.now();
  const entries = [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }];
  const cameraLayout = device.createBindGroupLayout({ entries });
  const faceLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    ],
  });
  const extraAttributes = [
    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
    { arrayStride: 16, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x4' }] },
  ];
  async function pipeline(code, groupLayouts, buffers) {
    const module = device.createShaderModule({ code });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter(message => message.type === 'error');
    if (errors.length) throw new Error(errors.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
    return device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: groupLayouts }),
      vertex: { module, entryPoint: 'vertexMain', buffers },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });
  }
  const [compact, expanded, greedyQuads] = await Promise.all([
    pipeline(compactTerrainShader(cameraSource, false), [cameraLayout, faceLayout], []),
    pipeline(expandedSource, [cameraLayout], extraAttributes),
    greedy ? pipeline(compactTerrainShader(cameraSource, true), [cameraLayout, faceLayout], []) : null,
  ]);
  const target = device.createTexture({
    size: { width, height }, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const depth = device.createTexture({
    size: { width, height }, format: depthFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const targetView = target.createView(), depthView = depth.createView();
  const usage = GPUBufferUsage;
  const uniform = device.createBuffer({ size: 64, usage: usage.UNIFORM | usage.COPY_DST });
  const cameraGroup = device.createBindGroup({ layout: cameraLayout, entries: [{ binding: 0, resource: { buffer: uniform } }] });
  const setupMs = performance.now() - start;

  function camera(packets) {
    const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
    for (const { input: { origin, side } } of packets) {
      for (let axis = 0; axis < 3; axis++) {
        minimum[axis] = Math.min(minimum[axis], origin[axis] - 0.5);
        maximum[axis] = Math.max(maximum[axis], origin[axis] + side - 0.5);
      }
    }
    const center = minimum.map((value, axis) => (value + maximum[axis]) * 0.5);
    const scale = 1.7 / Math.hypot(...minimum.map((value, axis) => maximum[axis] - value));
    const right = [0.8, 0, -0.6].map(value => value * scale * height / width);
    const up = [-0.3, Math.sqrt(0.75), -0.4].map(value => value * scale);
    const viewDepth = [-0.6 * Math.sqrt(0.75), -0.5, -0.8 * Math.sqrt(0.75)].map(value => value * scale * 0.5);
    device.queue.writeBuffer(uniform, 0, new Float32Array([...center, 0, ...right, 0, ...up, 0, ...viewDepth, 0]));
    return 64;
  }

  function chunkBinding(input, faces, status, count = null, quads = false) {
    if (quads && !greedyQuads) throw new Error('Greedy quad rendering is disabled');
    const params = new ArrayBuffer(16);
    new Float32Array(params, 0, 3).set(input.origin);
    new Uint32Array(params, 12, 1)[0] = input.side;
    const buffer = device.createBuffer({ size: 16, usage: usage.UNIFORM | usage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, params);
    const group = device.createBindGroup({
      layout: faceLayout, entries: [{ binding: 0, resource: { buffer: faces } }, { binding: 1, resource: { buffer } }],
    });
    return { group, status, count, quads, bytes: 16, uploadBytes: 16, destroy() { buffer.destroy(); } };
  }

  function compactUpload(input, words) {
    const faces = device.createBuffer({ size: Math.max(4, words.byteLength), usage: usage.STORAGE | usage.COPY_DST });
    if (words.length) device.queue.writeBuffer(faces, 0, words);
    const bound = chunkBinding(input, faces, null, words.length);
    return {
      ...bound, bytes: faces.size + bound.bytes, uploadBytes: words.byteLength + bound.uploadBytes,
      destroy() { bound.destroy(); faces.destroy(); },
    };
  }

  function geometryUpload(positions, colors, indices) {
    const views = [positions, colors, indices];
    const buffers = views.map((view, index) => {
      const buffer = device.createBuffer({
        size: Math.max(4, align4(view.byteLength)), usage: (index === 2 ? usage.INDEX : usage.VERTEX) | usage.COPY_DST,
      });
      if (view.byteLength % 4) {
        const aligned = new Uint8Array(align4(view.byteLength));
        aligned.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        device.queue.writeBuffer(buffer, 0, aligned);
      } else if (view.length) {
        device.queue.writeBuffer(buffer, 0, view);
      }
      return buffer;
    });
    return {
      buffers, count: indices.length, indexFormat: indices.BYTES_PER_ELEMENT === 2 ? 'uint16' : 'uint32',
      bytes: buffers.reduce((sum, buffer) => sum + buffer.size, 0),
      uploadBytes: views.reduce((sum, view) => sum + align4(view.byteLength), 0),
      destroy() { for (const buffer of buffers) buffer.destroy(); },
    };
  }

  function draw(encoder, entries, { timestampWrites, repeats = 1 } = {}) {
    let drawCalls = 0;
    for (let repeat = 0; repeat < repeats; repeat++) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: targetView, clearValue: clear, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
        ...(timestampWrites && { timestampWrites }),
      });
      pass.setBindGroup(0, cameraGroup);
      for (const entry of entries) {
        if (entry.group) {
          pass.setPipeline(entry.quads ? greedyQuads : compact);
          pass.setBindGroup(1, entry.group);
          if (entry.status) pass.drawIndirect(entry.status, 0);
          else pass.draw(6, entry.count);
        } else {
          pass.setPipeline(expanded);
          pass.setVertexBuffer(0, entry.buffers[0]);
          pass.setVertexBuffer(1, entry.buffers[1]);
          pass.setIndexBuffer(entry.buffers[2], entry.indexFormat);
          pass.drawIndexed(entry.count);
        }
        drawCalls++;
      }
      pass.end();
    }
    return drawCalls;
  }

  function readPixels(encoder) {
    const rowBytes = Math.ceil(width * 4 / 256) * 256;
    const buffer = device.createBuffer({ size: rowBytes * height, usage: usage.MAP_READ | usage.COPY_DST });
    encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow: rowBytes }, { width, height });
    return {
      async read() {
        try {
          await buffer.mapAsync(GPUMapMode.READ);
          const mapped = new Uint8Array(buffer.getMappedRange());
          const pixels = new Uint8Array(width * 4 * height);
          for (let y = 0; y < height; y++) pixels.set(mapped.subarray(y * rowBytes, y * rowBytes + width * 4), y * width * 4);
          return pixels;
        } finally {
          buffer.destroy();
        }
      },
    };
  }

  return {
    camera, chunkBinding, compactUpload, geometryUpload, draw, readPixels, setupMs,
    logicalBytes: width * height * 8 + uniform.size,
    dispose() { uniform.destroy(); target.destroy(); depth.destroy(); },
  };
}
