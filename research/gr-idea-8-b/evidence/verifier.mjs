import {readFileSync as read} from 'node:fs'
const {nonce}=JSON.parse(read(0))
const {hashes,samples,errors,checks}=JSON.parse(read('/tmp/b.json'))
const scenarios={S0:new Set(hashes).size===16&&checks.length>=2&&checks.every(s=>s.equal===true&&s.models===16&&s.bytes>0),
S1:['cpu','gpu'].every(mode=>samples.filter(s=>s.mode===mode).length>=40)&&samples.every(s=>s.models===16&&s.ms>0&&s.gpuMs>0&&s.uploadBytes>0&&s.copies>0&&s.liveBytes>=s.uploadBytes&&s.readbacks===0),
S2:errors.length===0&&samples.every(s=>s.remaining===0)}
console.log(JSON.stringify({nonce,kind:'contract',scenarios,pass:Object.values(scenarios).every(Boolean)}))