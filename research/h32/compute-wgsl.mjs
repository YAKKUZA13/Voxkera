export const computeSource = /* wgsl */ `
struct Params {
  side: u32,
  voxels: u32,
  groupCount: u32,
  capacity: u32,
  generation: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> halo: array<u32>;
@group(0) @binding(2) var<storage, read_write> masks: array<vec2<u32>>;
@group(0) @binding(3) var<storage, read_write> prefixes: array<u32>;
@group(0) @binding(4) var<storage, read_write> blockOffsets: array<u32>;
@group(0) @binding(5) var<storage, read_write> words: array<u32>;
@group(0) @binding(6) var<storage, read_write> status: array<u32>;
var<workgroup> scanValues: array<u32, 128>;

fn cell(index: i32) -> u32 {
  let addr = u32(index);
  return (halo[addr / 4u] >> ((addr % 4u) * 8u)) & 255u;
}

fn cornerAo(front: i32, du: i32, dv: i32) -> u32 {
  let u = cell(front + du) != 0u;
  let v = cell(front + dv) != 0u;
  if u && v {
    return 0u;
  }
  return 3u - select(0u, 1u, u) - select(0u, 1u, v) - select(0u, 1u, cell(front + du + dv) != 0u);
}

fn faceOf(mask: vec2<u32>, direction: u32) -> u32 {
  return (mask[direction / 3u] >> ((direction % 3u) * 10u)) & 1023u;
}

@compute @workgroup_size(128)
fn classify(@builtin(global_invocation_id) id: vec3<u32>) {
  let voxel = id.x;
  if voxel >= params.voxels { return; }
  let side = params.side;
  let pitch = side + 2u;
  let strides = vec3<i32>(1, i32(pitch), i32(pitch * pitch));
  let x = voxel % side + 1u;
  let y = voxel / side % side + 1u;
  let z = voxel / (side * side) + 1u;
  let center = i32(x + pitch * (y + pitch * z));
  let material = cell(center);
  var mask = vec2<u32>(0u);
  if material != 0u {
    for (var direction = 0u; direction < 6u; direction++) {
      let axis = direction / 2u;
      let front = center + select(-strides[axis], strides[axis], direction % 2u == 1u);
      if cell(front) != 0u { continue; }
      let u = strides[(axis + 1u) % 3u];
      let v = strides[(axis + 2u) % 3u];
      let packed = material | (cornerAo(front, -u, -v) << 2u) | (cornerAo(front, u, -v) << 4u) |
        (cornerAo(front, u, v) << 6u) | (cornerAo(front, -u, v) << 8u);
      mask[direction / 3u] |= packed << ((direction % 3u) * 10u);
    }
  }
  masks[voxel] = mask;
}

fn inclusiveScan(lane: u32, value: u32) -> u32 {
  scanValues[lane] = value;
  workgroupBarrier();
  for (var stride = 1u; stride < 128u; stride <<= 1u) {
    var addition = 0u;
    if lane >= stride { addition = scanValues[lane - stride]; }
    workgroupBarrier();
    scanValues[lane] += addition;
    workgroupBarrier();
  }
  return scanValues[lane];
}

@compute @workgroup_size(128)
fn scanVoxels(
  @builtin(global_invocation_id) id: vec3<u32>,
  @builtin(local_invocation_index) lane: u32,
  @builtin(workgroup_id) group: vec3<u32>,
) {
  let voxel = id.x;
  var faceCount = 0u;
  if voxel < params.voxels {
    let mask = masks[voxel];
    for (var direction = 0u; direction < 6u; direction++) {
      faceCount += select(0u, 1u, faceOf(mask, direction) != 0u);
    }
  }
  let countInclusive = inclusiveScan(lane, faceCount);
  if voxel < params.voxels { prefixes[voxel] = countInclusive - faceCount; }
  if lane == 127u { blockOffsets[group.x] = countInclusive; }
}

@compute @workgroup_size(128)
fn scanBlocks(@builtin(local_invocation_index) lane: u32) {
  let perLane = (params.groupCount + 127u) / 128u;
  let begin = min(lane * perLane, params.groupCount);
  let end = min(begin + perLane, params.groupCount);
  var subtotal = 0u;
  for (var group = begin; group < end; group++) {
    subtotal += blockOffsets[group];
  }
  let countInclusive = inclusiveScan(lane, subtotal);
  var offset = countInclusive - subtotal;
  for (var group = begin; group < end; group++) {
    let groupCount = blockOffsets[group];
    blockOffsets[group] = offset;
    offset += groupCount;
  }
  if lane == 127u {
    let overflow = countInclusive > params.capacity;
    status[0] = 6u;
    status[1] = select(countInclusive, 0u, overflow);
    status[2] = 0u;
    status[3] = 0u;
    status[4] = countInclusive;
    status[5] = select(0u, 1u, overflow);
    status[6] = params.generation;
    status[7] = params.capacity;
  }
}

@compute @workgroup_size(128)
fn emit(@builtin(global_invocation_id) id: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>) {
  let voxel = id.x;
  if voxel >= params.voxels || status[5] != 0u { return; }
  let mask = masks[voxel];
  var offset = blockOffsets[group.x] + prefixes[voxel];
  for (var direction = 0u; direction < 6u; direction++) {
    let face = faceOf(mask, direction);
    if face == 0u { continue; }
    if offset < params.capacity { words[offset] = voxel | (direction << 18u) | (face << 21u); }
    offset++;
  }
}
`;
