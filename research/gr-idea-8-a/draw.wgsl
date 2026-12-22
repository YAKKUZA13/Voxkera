struct Out {
  @builtin(position) pos:vec4f,
  @location(0) rgb:vec3f
}
@vertex fn vertex(@location(0) p:vec3f,@location(1) n:vec3f,@location(2) col:vec4f,
  @builtin(instance_index) i:u32)->Out{
  let center=vec2f(f32(i%4u),f32(i/4u))*.5-vec2f(.75);
  let xy=vec2f(p.x+.3*p.z,p.y-40.+.15*p.z)/208.;
  return Out(vec4f(center+xy,.5+p.z/200.,1.),col.rgb*(.8-.2*n.z));
}
@fragment fn fragment(in:Out)->@location(0) vec4f{
  return vec4f(in.rgb,1.);
}
