struct Frame {
  seconds: f32,
  count: u32,
  amplitude: f32,
  articulated: u32,
}

struct Bounds {
  sphere: vec4f,
  flags: vec4u,
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> baseTransforms: array<mat4x4f>;
@group(0) @binding(2) var<storage, read> baseBounds: array<Bounds>;
@group(0) @binding(3) var<storage, read_write> transforms: array<mat4x4f>;
@group(0) @binding(4) var<storage, read_write> bounds: array<Bounds>;
@group(0) @binding(5) var<storage, read> parents: array<i32>;
@group(0) @binding(6) var<storage, read> joints: array<vec4f>;

fn rotation(angles: vec3f) -> mat4x4f {
  let c = cos(angles);
  let s = sin(angles);
  let tail = vec4f(0, 0, 0, 1);
  let x = mat4x4f(vec4f(1, 0, 0, 0), vec4f(0, c.x, s.x, 0), vec4f(0, -s.x, c.x, 0), tail);
  let y = mat4x4f(vec4f(c.y, 0, -s.y, 0), vec4f(0, 1, 0, 0), vec4f(s.y, 0, c.y, 0), tail);
  let z = mat4x4f(vec4f(c.z, s.z, 0, 0), vec4f(-s.z, c.z, 0, 0), vec4f(0, 0, 1, 0), tail);
  return y * x * z;
}

fn localAt(row: u32) -> mat4x4f {
  let joint = joints[row];
  return baseTransforms[row] * rotation(joint.xyz * sin(frame.seconds * 2.0 + joint.w));
}

@compute @workgroup_size(64)
fn animate(@builtin(global_invocation_id) id: vec3u) {
  if id.x >= frame.count { return; }
  var transform = baseTransforms[id.x];
  var root = id.x;
  let base = baseBounds[id.x];
  var sphere = base.sphere;
  if frame.articulated != 0u {
    transform = localAt(id.x);
    for (var depth = 0u; depth < 32u; depth++) {
      let next = parents[root];
      if next < 0 { break; }
      root = u32(next);
      transform = localAt(root) * transform;
    }
    let center = transform * vec4f(sphere.xyz, 1);
    let scale = max(length(transform[0].xyz), max(length(transform[1].xyz), length(transform[2].xyz)));
    sphere = vec4f(center.xyz, sphere.w * scale);
  }
  let phase = frame.seconds * 2.0 + f32(root % 17u) * 0.173;
  let displacement = vec4f(sin(phase) * frame.amplitude, cos(phase) * 0.25 * frame.amplitude, 0, 0);
  transform[3] += displacement;
  transforms[id.x] = transform;
  bounds[id.x] = Bounds(sphere + displacement, base.flags);
}
