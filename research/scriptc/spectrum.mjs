import {readFileSync,writeFileSync} from 'node:fs'
const fft=readFileSync('dist/bench.ts','utf8').split('function mesh')[0]
const source=readFileSync('../../../krakSDR_sim/packages/rf-dsp/index.mjs','utf8')
const body=source.slice(source.indexOf('  const power ='),source.indexOf('  const floor ='))
.replace(/  const window = Float64Array.from[^]*?frame.samples - 1\)\)\);/,'  const window = new Float64Array(size); for(let i=0;i<size;i++) window[i]=0.5-0.5*Math.cos(2*Math.PI*i/(size-1));')
.replaceAll('frame.channels','4').replaceAll('frame.samples','size')
writeFileSync('dist/spectrum.ts',`import {readSync,writeSync} from 'node:fs'
${fft}
function main(){
 const head=Buffer.alloc(4)
 while(true){
   if(readSync(0,head,0,4,null)!==4)return
   const size=head.readUInt32LE(0)
   if(size!==4096 && size!==16384) throw Error('size')
   const iq=Buffer.alloc(size*32)
   let n=0
   while(n<iq.length){
     const got=readSync(0,iq,n,iq.length-n,null)
     if(!got) return
     n+=got
   }
   ${body}
   const out=Buffer.alloc(size*8)
   for(let i=0;i<size;i++)out.writeDoubleLE(power[i],8*i)
   let sent=0
   while(sent<out.length)sent+=writeSync(1,out,sent,out.length-sent)
 }
}
main()`)
