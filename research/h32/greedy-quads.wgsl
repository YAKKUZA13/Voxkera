struct Params {
  side: u32,
  capacity: u32,
  generation: u32,
  reserved: u32,
}

struct Status {
  vertices: u32,
  instances: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
  overflow: atomic<u32>,
  generation: u32,
  attempted: u32,
  reserved: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> masks: array<vec2u>;
@group(0) @binding(2) var<storage, read_write> quads: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> status: Status;

@compute @workgroup_size(1)
fn reset() {
  status.vertices = 6u;
  atomicStore(&status.instances, 0u);
  status.firstVertex = 0u;
  status.firstInstance = 0u;
  atomicStore(&status.overflow, 0u);
  status.generation = params.generation;
}

fn voxelIndex(axis: u32, layer: u32, u: u32, v: u32) -> u32 {
  var point = vec3u(0);
  point[axis] = layer;
  point[(axis + 1u) % 3u] = u;
  point[(axis + 2u) % 3u] = v;
  return point.x + params.side * (point.y + params.side * point.z);
}

fn key(merged: ptr<function, array<u32, 128>>, direction: u32, layer: u32, u: u32, v: u32) -> u32 {
  let slot = u * params.side + v;
  if (((*merged)[slot / 32u] >> (slot % 32u)) & 1u) != 0u { return 0u; }
  let voxel = voxelIndex(direction / 2u, layer, u, v);
  return (masks[voxel][direction / 3u] >> ((direction % 3u) * 10u)) & 1023u;
}

@compute @workgroup_size(1)
fn merge(@builtin(global_invocation_id) id: vec3u) {
  let direction = id.x / params.side;
  let layer = id.x % params.side;
  var merged: array<u32, 128>;
  for (var u = 0u; u < params.side; u++) {
    for (var v = 0u; v < params.side; v++) {
      let face = key(&merged, direction, layer, u, v);
      if face == 0u { continue; }
      var uSpan = 1u;
      var vSpan = 1u;
      // Only equal materials and uniform, equal AO may share a rectangle.
      if ((face >> 2u) % 85u) == 0u {
        while v + vSpan < params.side && key(&merged, direction, layer, u, v + vSpan) == face {
          vSpan++;
        }
        while u + uSpan < params.side {
          var matches = true;
          for (var offset = 0u; offset < vSpan; offset++) {
            if key(&merged, direction, layer, u + uSpan, v + offset) != face {
              matches = false;
              break;
            }
          }
          if !matches { break; }
          uSpan++;
        }
      }
      for (var offsetU = 0u; offsetU < uSpan; offsetU++) {
        for (var offsetV = 0u; offsetV < vSpan; offsetV++) {
          let mark = (u + offsetU) * params.side + v + offsetV;
          merged[mark / 32u] |= 1u << (mark % 32u);
        }
      }
      let slot = atomicAdd(&status.instances, 1u);
      if slot < params.capacity {
        let word = voxelIndex(direction / 2u, layer, u, v) | (direction << 18u) | (face << 21u);
        quads[slot] = vec2u(word, uSpan | (vSpan << 7u));
      }
    }
  }
}

@compute @workgroup_size(1)
fn finish() {
  let count = atomicLoad(&status.instances);
  status.attempted = count;
  if count > params.capacity {
    atomicStore(&status.overflow, count - params.capacity);
    // An overflow result is never partially drawn.
    atomicStore(&status.instances, 0u);
  }
}
