const {chromium}=require('playwright')
const fs=require('node:fs'), http=require('node:http'), crypto=require('node:crypto')
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
process.chdir(__dirname)
const flags=['--enable-unsafe-webgpu','--enable-features=WebGPUDeveloperFeatures','--enable-precise-memory-info','--disable-background-timer-throttling']
const server=http.createServer((req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp')
  if(req.url==='/page.js')res.setHeader('Content-Type','text/javascript')
  if(req.url==='/favicon.ico')return res.writeHead(204).end()
  if(req.url==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end('<canvas width=1024 height=1024></canvas><script src="/page.js"></script>')
  if(['/page.js','/input.json'].includes(req.url))return res.end(fs.readFileSync('out'+req.url))
  res.writeHead(404).end()
})
const blocks=Number(process.argv[2]||8)
const baseline=process.argv[3]||'scalar'
const oracle=JSON.parse(fs.readFileSync('out/oracle.json'))
assert(['scalar','prepared'].includes(baseline)&&Number.isInteger(blocks)&&blocks>=1)
const name='out/'+new Date().toISOString().replaceAll(':','-')+'.jsonl'
function log(row){fs.appendFileSync(name,JSON.stringify(row)+'\n')}
async function main(){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const browser=await chromium.launch({channel:'msedge',headless:true,args:flags})
  try{
    const page=await browser.newPage({viewport:{width:1080,height:1080}})
    const errors=[]
    page.on('console',m=>{if(['warning','error'].includes(m.type()))console.log(m.text())})
    page.on('pageerror',e=>{errors.push(e.message);console.error(e)})
    await page.goto('http://127.0.0.1:'+server.address().port)
    const info=await page.evaluate(()=>window.start)
    console.log(name,browser.version(),info?.adapter,info?.timed)
    if(!info||info.adapter.vendor!=='nvidia'||!info.timed)throw Error('GPU/timestamps')
    log({info,blocks,baseline,fingerprints:oracle.fingerprints,flags,version:browser.version(),revision:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
      hash:crypto.createHash('sha256').update(fs.readFileSync('out/page.js')).digest('hex')})
    let first
    async function verify(){
      const verify=await page.evaluate(mode=>window.validate(mode),baseline)
      assert.equal(verify.geometry,oracle.geometry)
      assert.deepEqual(verify.a.manifest,oracle.manifest)
      log({verify})
      console.log(verify.geometry,verify.image,verify.visible)
      if(first&&(first.geometry!==verify.geometry||first.image!==verify.image))throw Error('drift')
      first=verify
    }
    await verify()
    for(let block=-1;block<blocks;block++){
      for (let pair=0;pair<(block<0?3:12);pair++){
        const order=[baseline,'resident']
        if((pair+block)%2)order.reverse()
        for(const mode of order){
          await page.evaluate(m=>window.arm(m),mode)
          await page.keyboard.press('KeyD')
          const row=await page.evaluate(()=>window.result)
          log({block,pair,...row})
          for(const k of ['parts','voxels','quads','draws','submittedIndices','outputBytes','uploads','bytes']){
            if(row[k]!==first[mode===baseline?'a':'b'][k])throw Error('drift '+k)
          }
          if(errors.length||!(row.at<=row.handled&&row.inputToDoneMs>0))throw Error('event '+errors)
          if(!pair)console.log(block,mode,row.inputToDoneMs,row.gpuMs,row.heapAfter,row.bytes,row.allocated)
        }
      }
    }
    await verify()
    if(errors.length)throw Error(errors)
    log({complete:true})
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>server.close())
