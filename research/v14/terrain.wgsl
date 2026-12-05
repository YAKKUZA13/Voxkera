struct Params {
  side: u32,
  seed: u32,
  padding: vec2u,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> heights: array<u32>;
@group(0) @binding(2) var<storage, read_write> masks: array<u32>;
@group(0) @binding(3) var<storage, read_write> vertices: array<vec4u>;

@compute @workgroup_size(64)
fn heightfield(@builtin(global_invocation_id) id: vec3u) {
  let side = params.side;
  if id.x >= side * side { return; }
  let x = id.x % side;
  let z = id.x / side;
  var bits = ((x / 4u + params.seed) * 0x85ebca6bu) ^ ((z / 4u + params.seed) * 0xc2b2ae35u);
  bits = (bits ^ (bits >> 16u)) * 0x7feb352du;
  heights[id.x] = 1u + (bits ^ (bits >> 15u)) % 4u;
}

fn heightAt(x: i32, z: i32) -> u32 {
  let side = i32(params.side);
  if x < 0 || z < 0 || x >= side || z >= side { return 0u; }
  return heights[u32(x + side * z)];
}

@compute @workgroup_size(64)
fn exposure(@builtin(global_invocation_id) id: vec3u) {
  let side = params.side;
  if id.x >= side * side { return; }
  let x = i32(id.x % side);
  let z = i32(id.x / side);
  let top = heights[id.x];
  masks[id.x] = select(0u, 1u, top > heightAt(x - 1, z))
              | select(0u, 2u, top > heightAt(x + 1, z))
              | select(0u, 4u, top > heightAt(x, z - 1))
              | select(0u, 8u, top > heightAt(x, z + 1));
}

const CORNERS = array<vec2u, 6>(vec2u(0,0), vec2u(1,0), vec2u(0,1), vec2u(0,1), vec2u(1,0), vec2u(1,1));

@compute @workgroup_size(64)
fn geometry(@builtin(global_invocation_id) id: vec3u) {
  let side = params.side;
  if id.x >= side * side { return; }
  let point = vec2u(id.x % side, id.x / side);
  let attributes = (2u << 4u) | masks[id.x];
  for (var corner = 0u; corner < 6u; corner++) {
    let position = point + CORNERS[corner];
    vertices[id.x * 6u + corner] = vec4u(position.x, heights[id.x], position.y, attributes);
  }
}

struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) attributes: vec2u,
}

@vertex
fn vertexMain(@location(0) data: vec4u) -> Vertex {
  let side = f32(params.side);
  let position = vec4f(2.0 * f32(data.x) / side - 1.0, 1.0 - 2.0 * f32(data.z) / side, 0.0, 1.0);
  return Vertex(position, vec2u(data.y, data.w));
}

@fragment
fn fragmentMain(input: Vertex) -> @location(0) vec4f {
  let top = input.attributes.x;
  let mask = input.attributes.y & 15u;
  let material = input.attributes.y >> 4u;
  let color = vec3u(79u + 6u * top, 115u - 3u * mask, 82u + 2u * material);
  return vec4f(vec3f(color) / 255.0, 1.0);
}
