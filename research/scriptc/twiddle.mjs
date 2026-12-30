import {readFileSync,writeFileSync} from 'node:fs'
const read=f=>readFileSync(f,'utf8').replaceAll('\r','')
const ts=read('dist/bench.ts').split('function mesh')[0]
const rust=read('control.rs').split('fn iq(')[0]
for(const cached of [false,true]){
 const name='dist/'+(cached?'table':'trig')
 const fft=cached?ts.replace('imag: Float64Array)','imag: Float64Array, cs:Float64Array, sn:Float64Array)')
 .replace(/const angle =[^]*?const sin = Math.sin\(angle\);/,'const cos=cs[half+j],sin=sn[half+j];'):ts
 writeFileSync(name+'.ts',fft+`
function main(){
 const re=new Float64Array(16384),im=new Float64Array(16384)
 const cs=new Float64Array(16384),sn=new Float64Array(16384)
 for(let h=1;h<16384;h*=2)for(let j=0;j<h;j++){
   const a=-2*Math.PI*j/(h*2)
   cs[h+j]=Math.cos(a);sn[h+j]=Math.sin(a)
 }
 let sum=0
 for(let r=-1;r<10;r++){
   const start=performance.now()
   for(let b=0;b<50;b++){
     for(let i=0;i<16384;i++){
       re[i]=((i*37+b)%16384)/16384
       im[i]=((i*13+b)%16384)/16384
     }
     fft(re,im${cached?',cs,sn':''})
     sum+=re[b]+im[b+1]
   }
   if(r>=0)console.log((performance.now()-start)/50)
 }
 console.log(sum)
}
main()`)
 const rs=cached?rust.replace('imag: &mut [f64])','imag: &mut [f64],cs:&[f64],sn:&[f64])')
 .replace(/let angle =[^]*?let sin = angle.sin\(\);/,'let cos=cs[half+j];let sin=sn[half+j];'):rust
 writeFileSync(name+'.rs',rs+`
fn main(){
 let mut re=vec![0.;16384];let mut im=vec![0.;16384];
 let mut cs=vec![0.;16384];let mut sn=vec![0.;16384];
 let mut h=1;
 while h<16384{
   for j in 0..h{
     let a=-2.*std::f64::consts::PI*j as f64/(h*2) as f64;
     cs[h+j]=a.cos();sn[h+j]=a.sin();
   }
   h*=2;
 }
 let mut sum=0.;
 for r in -1..10{
   let start=Instant::now();
   for b in 0..50{
     for i in 0..16384{
       re[i]=((i*37+b)%16384) as f64/16384.;
       im[i]=((i*13+b)%16384) as f64/16384.;
     }
     fft(&mut re,&mut im${cached?',&cs,&sn':''});
     sum+=black_box(re[b]+im[b+1]);
   }
   if r>=0{println!("{}",start.elapsed().as_secs_f64()*1000./50.);}
 }
 println!("{}",sum)
}`)
}
const counts={}
for(const target of ['win','wasi']){
 const ll=read('dist/fft-'+target+'.ll')
 const body=ll.match(/define internal void @sc_bf_fft[^]*?\n}/)[0]
 counts[target]=Object.fromEntries(['fptosi','sitofp','trunc i64','fcmp','scr_ieee754_cos','scr_ieee754_sin','align 1,','icmp ult','!noalias'].map(op=>[op,body.split(op).length-1]))
}
writeFileSync('ir.json',JSON.stringify(counts,null,2))
