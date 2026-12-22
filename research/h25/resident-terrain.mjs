import { createGpuGreedy } from '../h32/gpu-greedy.mjs';
import { BATCH_BUDGET } from '../h32/gpu-compute.mjs';
import { compactTerrainShader } from '../h32/gpu-render.mjs';

const projection = /* wgsl */ `
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
}
@group(0) @binding(0) var<uniform> camera: mat4x4f;
fn project(position: vec3f, color: vec4f) -> Vertex {
  return Vertex(camera * vec4f(position, 1.0), color);
}
@fragment
fn fragmentMain(vertex: Vertex) -> @location(0) vec4f {
  return vertex.color;
}
`;

export async function createResidentTerrain(device, format, viewUniform) {
  const greedy = await createGpuGreedy(device);
  const module = device.createShaderModule({ code: compactTerrainShader(projection, true) });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less-equal' },
    primitive: { topology: 'triangle-list' },
  });
  const usage = GPUBufferUsage;
  const camera = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: viewUniform, size: 64 } }] });
  const chunks = new Map(), pending = new Set();
  let bytes = 0;
  function make(chunk) {
    const job = greedy.allocate(chunk.side);
    let uniforms;
    try {
      uniforms = device.createBuffer({ size: 16, usage: usage.UNIFORM | usage.COPY_DST });
      const uniform = new ArrayBuffer(16);
      new Float32Array(uniform, 0, 3).set(chunk.origin);
      new Uint32Array(uniform, 12, 1)[0] = chunk.side;
      device.queue.writeBuffer(uniforms, 0, uniform);
      const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1),
        entries: [job.quads, uniforms].map((buffer, binding) => ({ binding, resource: { buffer } })) });
      return { chunk, job, bind, bytes: job.bytes + 16,
        dispose() { uniforms.destroy(); job.dispose(); } };
    } catch (error) {
      uniforms?.destroy();
      job.dispose();
      throw error;
    }
  }
  return {
    stage(updates) {
      const created = new Map();
      let total = bytes;
      try {
        for (const chunk of updates) {
          const current = chunks.get(chunk.id);
          if (current && current.chunk.side === chunk.side &&
            current.chunk.origin.every((value, index) => value === chunk.origin[index])) continue;
          const replacement = make(chunk);
          created.set(chunk.id, replacement);
          total += replacement.bytes - (current?.bytes ?? 0);
          if (total > BATCH_BUDGET) throw new RangeError('Resident terrain exceeds the renderer buffer budget');
        }
      } catch (error) {
        created.forEach(resource => resource.dispose());
        throw error;
      }
      for (const chunk of updates) {
        const replacement = created.get(chunk.id);
        if (replacement) {
          chunks.get(chunk.id)?.dispose();
          chunks.set(chunk.id, replacement);
        } else chunks.get(chunk.id).chunk = chunk;
        pending.add(chunk.id);
      }
      bytes = total;
    },
    prepare(encoder) {
      let uploaded = 0, dispatches = 0;
      for (const id of pending) {
        const { job, chunk } = chunks.get(id);
        uploaded += job.encode(encoder, chunk, chunk.revision);
        dispatches += 4;
      }
      pending.clear();
      return { uploaded, dispatches };
    },
    draw(pass) {
      if (!chunks.size) return 0;
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, camera);
      for (const { bind, job } of chunks.values()) {
        pass.setBindGroup(1, bind);
        pass.drawIndirect(job.status, 0);
      }
      return chunks.size;
    },
    get bytes() { return bytes; },
    dispose() {
      for (const entry of chunks.values()) entry.dispose();
      chunks.clear();
      pending.clear();
      bytes = 0;
    },
  };
}
