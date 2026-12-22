export const compute = `
@group(0) @binding(0) var<storage, read> packet: array<f32>;
@group(0) @binding(1) var<storage, read_write> pos: array<f32>;
@group(0) @binding(2) var<storage, read_write> norm: array<f32>;
@group(0) @binding(3) var<storage, read_write> rgba: array<f32>;
@group(0) @binding(4) var<storage, read_write> idx: array<u32>;

@compute @workgroup_size(64)
fn expand(@builtin(global_invocation_id) id: vec3u) {
  let q=id.x;
  let p=q*21u;
  if (p>=arrayLength(&packet)) {return;}
  let axis=u32(abs(packet[p]))-1u;
  let s=sign(packet[p]);
  for(var c=0u;c<4u;c++){
    let v=q*4u+c;
    var xyz=vec3f(0);
    var n=vec3f(0);
    n[axis]=s;
    xyz[axis]=packet[p+1u];
    xyz[(axis+1u)%3u]=packet[p+2u]+select(0.,packet[p+4u],c==1u||c==2u);
    xyz[(axis+2u)%3u]=packet[p+3u]+select(0.,packet[p+5u],c>=2u);
    for(var k=0u;k<3u;k++){
      pos[v*3u+k]=xyz[k]-.5;
      norm[v*3u+k]=n[k];
      rgba[v*4u+k]=packet[p+9u+c*3u+k];
    }
    rgba[v*4u+3u]=1.;
  }
  var tri=array<u32,6>(0,1,2,0,2,3);
  if(packet[p+6u]>0.) {tri=array<u32,6>(0,1,3,1,2,3);}
  if(s>0.) {tri=array<u32,6>(tri[0],tri[2],tri[1],tri[3],tri[5],tri[4]);}
  let base=u32(packet[p+7u])*4u;
  let dst=u32(packet[p+8u])*3u;
  for(var i=0u;i<3u;i++){
    idx[dst+i]=(base+tri[i*2u]) | ((base+tri[i*2u+1u])<<16u);
  }
}`
export const render = `
struct Out { @builtin(position) clip:vec4f, @location(0) rgb:vec3f }
@vertex fn vs(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) c:vec4f,
              @builtin(instance_index) m:u32)->Out{
  let tile=vec2f(f32(m%4u),f32(m/4u))*.5-.75;
  let xy=vec2f(p.x+.3*p.z,p.y-16.)*.009;
  return Out(vec4f(tile+xy,.5+.01*p.z,1.),c.rgb*(.8+.2*n.y));
}
@fragment fn fs(i:Out)->@location(0) vec4f {return vec4f(i.rgb,1.);}
`
