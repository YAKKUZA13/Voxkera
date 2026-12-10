struct Frame {
  seconds: f32,
  count: u32,
  amplitude: f32,
  reserved: u32,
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

@compute @workgroup_size(64)
fn animate(@builtin(global_invocation_id) id: vec3u) {
  if id.x >= frame.count { return; }
  let phase = frame.seconds * 2.0 + f32(id.x % 17u) * 0.173;
  let displacement = vec4f(sin(phase) * frame.amplitude, cos(phase) * 0.25 * frame.amplitude, 0, 0);
  var transform = baseTransforms[id.x];
  transform[3] += displacement;
  transforms[id.x] = transform;
  let base = baseBounds[id.x];
  bounds[id.x] = Bounds(base.sphere + displacement, base.flags);
}
