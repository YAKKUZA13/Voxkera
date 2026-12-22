const fs=require('node:fs')
const {chromium}=require('playwright')
const {sourceHash,variants,script}=JSON.parse(fs.readFileSync(process.argv[2]))
const file=process.argv[3], blocks=Number(process.argv[4]||3)
const args=['--enable-unsafe-webgpu',
  '--enable-webgpu-developer-features','--enable-precise-memory-info','--force_high_performance_gpu']
async function main(){
  const browser=await chromium.launch({channel:'msedge',headless:true,args})
  const samples=[],production=[],checks=[],errors=[],warmup=[]
  try{
    const page=await browser.newPage()
    page.on('pageerror',e=>errors.push(String(e)))
    await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><title>GR8</title>'}))
    await page.goto('http://localhost/')
    await page.addScriptTag({content:script})
    const adapter=await page.evaluate(texts=>window.boot(texts),variants.map(x=>x.text))
    console.log(adapter)
    if(adapter.vendor!=='nvidia')throw Error('wrong GPU')
    async function sample(mode,check=false){
      await page.evaluate(([mode,check])=>window.arm(mode,check),[mode,check])
      await page.keyboard.press('KeyD')
      return page.evaluate(()=>window.result)
    }
    const verify=async()=>{
      await sample('cpu',true)
      const oracle=await sample('babylon',true)
      checks.push({...await sample('gpu',true),oracle})
      console.log('verified',checks.at(-1).bytes)
    }
    await verify()
    for(let i=0;i<4;i++)for(const mode of ['gpu','cpu'])warmup.push(await sample(mode))
    for(let block=0;block<blocks;block++){
      for(let pair=0;pair<40;pair++){
        for(const mode of (block+pair)%2?['gpu','cpu']:['cpu','gpu']){
          samples.push({block,pair,...await sample(mode)})
        }
      }
      console.log('block',block,samples.at(-1))
      for(let i=0;i<20;i++)production.push({block,...await sample('babylon')})
      await verify()
    }
    errors.push(...await page.evaluate(()=>window.closeTest()))
    const data={adapter,args,browser:browser.version(),sourceHash,hashes:variants.map(x=>x.hash),
      revision:'b486ed13b0d0f4cce38aa8b1f02b9b0459469343',samples,production,warmup,errors,checks}
    fs.writeFileSync(file,JSON.stringify(data,null,2),{flag:'wx'})
    if(errors.length)throw Error(errors.join('\n'))
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
