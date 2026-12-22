struct Rect {
  layer:i32, u:i32, v:i32, size:u32, flags:u32, rgb:u32, dest:u32, local:u32
}
@group(0) @binding(0) var<storage,read> plan:array<Rect>;
@group(0) @binding(1) var<storage,read> lut:array<f32>;
@group(0) @binding(2) var<storage,read_write> positions:array<f32>;
@group(0) @binding(3) var<storage,read_write> normals:array<f32>;
@group(0) @binding(4) var<storage,read_write> colors:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> indices:array<u32>;

fn orient(axis:u32,p:vec3f)->vec3f {
  if(axis==1u){return p.zxy;}
  if(axis==2u){return p.yzx;}
  return p;
}

@compute @workgroup_size(64)
fn expand(@builtin(global_invocation_id) id:vec3u){
  let q=id.x;
  if(q>=arrayLength(&plan)){return;}
  let r=plan[q];
  let axis=r.flags&3u;
  let neg=(r.flags&4u)!=0u;
  let n=orient(axis,vec3f(select(1.,-1.,neg),0.,0.));
  for(var c=0u;c<4u;c++){
    let u=r.u+select(0,i32(r.size&65535u),c==1u||c==2u);
    let v=r.v+select(0,i32(r.size>>16u),c>=2u);
    let p=orient(axis,vec3f(vec3i(r.layer,u,v))-vec3f(.5));
    let i=q*4u+c;
    for(var j=0u;j<3u;j++){
      positions[i*3u+j]=p[j];
      normals[i*3u+j]=n[j];
    }
    let s=r.rgb+3u*((r.flags>>(4u+2u*c))&3u);
    colors[i]=vec4f(lut[s],lut[s+1u],lut[s+2u],1.);
  }
  let b=r.local*4u;
  let alt=(r.flags&8u)!=0u;
  let c=b+select(2u,3u,alt);
  let d=b+select(0u,1u,alt);
  indices[r.dest]=b|(select(c,b+1u,neg)<<16u);
  indices[r.dest+1u]=select(b+1u,c,neg)|(d<<16u);
  indices[r.dest+2u]=select(b+3u,b+2u,neg)|(select(b+2u,b+3u,neg)<<16u);
}
