struct Scene {
  vp: mat4x4f,
  work: vec4u,
}

struct Group {
  slot: vec4u,
  tint: vec4f,
}

@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<storage, read> transforms: array<mat4x4f>;
@group(0) @binding(2) var<storage, read> visible: array<u32>;
@group(1) @binding(0) var<uniform> group: Group;

fn transformed(p: vec3f, index: u32) -> vec4f {
  let row = visible[group.slot.x + index];
  return scene.vp * transforms[row] * vec4f(p, 1.0);
}

@vertex
fn drawVertex(@location(0) p: vec3f, @builtin(instance_index) index: u32) -> @builtin(position) vec4f {
  return transformed(p, index);
}

@vertex
fn drawCompactVertex(@location(0) p: vec4f, @builtin(instance_index) index: u32) -> @builtin(position) vec4f {
  return transformed(p.xyz, index);
}

@fragment
fn drawFragment(@builtin(position) p: vec4f) -> @location(0) vec4f {
  if (scene.work.x == 0u) { return group.tint; }
  let base = fract((p.x + p.y * 19.0) * 0.00031);
  var shade = base;
  for (var i = 0u; i < scene.work.x; i++) {
    shade = fract(sin(shade * 4.7 + f32(i) * 0.11) * 412.9);
  }
  return vec4f(group.tint.rgb * (0.78 + shade * 0.22), 1.0);
}

@vertex
fn markerVertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let xy = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(xy[index], 0, 1);
}

@fragment
fn markerFragment() -> @location(0) vec4f {
  return vec4f(0.94, 0.85, 0.08, 1);
}
