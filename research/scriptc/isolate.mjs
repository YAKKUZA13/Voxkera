import {readFileSync,writeFileSync} from 'node:fs'
for(const mode of [1,2]){
 const s=readFileSync('dist/bench.ts','utf8').replace('mode=0;mode<3','mode='+mode+';mode<'+(mode+1))
 .replace('const times=new Float64Array(240)','')
 .replace('t<240','t<1540').replace('const begin=performance.now()','if(t===40) console.log("start")')
 .replace(/      times\[t\][^]*?    console.log\(check\)[^]*?console.log\(times\[i\]\)/,
 '      check+=mode===1?x[14+t]:real[t]+imag[t]\n    }\n    console.log(check)')
 writeFileSync('dist/m'+mode+'.ts',s)
}
