struct Meta {
  count: u32,
  degree: u32,
  last: u32,
}
@group(0) @binding(0) var<uniform> settings: Meta;
@group(0) @binding(1) var<storage, read> knots: array<f32>;
@group(0) @binding(2) var<storage, read> controls: array<f32>;
@group(0) @binding(3) var<storage, read> params: array<f32>;
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

@compute @workgroup_size(64)
fn solve(@builtin(global_invocation_id) id: vec3<u32>) {
  let index = id.x;
  if (index >= settings.count) {
    return;
  }
  let u = params[index];
  let p = settings.degree;
  var span = p;
  while (span < settings.last && u >= knots[span + 1u]) {
    span++;
  }
  var scratch: array<vec3<f32>, 6>;
  for (var j = 0u; j <= p; j++) {
    let source = (span - p + j) * 3u;
    scratch[j] = vec3<f32>(controls[source], controls[source + 1u], controls[source + 2u]);
  }
  for (var order = 1u; order <= p; order++) {
    for (var j = p; j >= order; j--) {
      let left = knots[span - p + j];
      let distance = knots[span + 1u + j - order] - left;
      var alpha = 0f;
      if (distance != 0f) {
        alpha = (u - left) / distance;
      }
      scratch[j] = (1f - alpha) * scratch[j - 1u] + alpha * scratch[j];
    }
  }
  let result = scratch[p];
  let destination = index * 3u;
  output[destination] = result.x;
  output[destination + 1u] = result.y;
  output[destination + 2u] = result.z;
}
