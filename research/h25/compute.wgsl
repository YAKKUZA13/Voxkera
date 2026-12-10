struct CullingParams {
  planes: array<vec4f, 6>,
  shape: vec4u,
  lod: vec4f,
}

struct Bounds {
  sphere: vec4f,
  flags: vec4u,
}

struct DrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
}

@group(0) @binding(0) var<uniform> params: CullingParams;
@group(0) @binding(1) var<storage, read> bounds: array<Bounds>;
@group(0) @binding(2) var<storage, read> groups: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> drawArgs: array<DrawArgs>;
@group(0) @binding(4) var<storage, read_write> visible: array<u32>;
@group(0) @binding(5) var<storage, read_write> overflow: atomic<u32>;

@compute @workgroup_size(64)
fn reset(@builtin(global_invocation_id) index: vec3u) {
  let group = index.x;
  if (group < params.shape.y) {
    atomicStore(&drawArgs[group].instanceCount, 0u);
  }
  if (group == 0u) {
    atomicStore(&overflow, 0u);
  }
}

@compute @workgroup_size(64)
fn compact(@builtin(global_invocation_id) index: vec3u) {
  let row = index.x;
  if (row >= params.shape.x) { return; }
  let bound = bounds[row];
  if (bound.flags.y == 0u) { return; }
  var group = bound.flags.x;
  if (group >= params.shape.y) { atomicAdd(&overflow, 1u); return; }
  for (var plane = 0u; plane < 6u; plane++) {
    if (dot(params.planes[plane], vec4f(bound.sphere.xyz, 1.0)) < -bound.sphere.w - 0.001) {
      return;
    }
  }
  let distant = groups[group].w;
  if distant != 0u && distance(params.lod.xyz, bound.sphere.xyz) >= params.lod.w {
    group = distant - 1u;
  }
  let span = groups[group];
  let slot = atomicAdd(&drawArgs[group].instanceCount, 1u);
  if (slot < span.y) {
    visible[span.x + slot] = row;
  } else {
    atomicMin(&drawArgs[group].instanceCount, span.y);
    atomicAdd(&overflow, 1u);
  }
}
