import {readFileSync,writeFileSync} from 'node:fs'
const code=readFileSync('dist/spectrum.ts','utf8')
writeFileSync('dist/abi.ts',code.slice(code.indexOf('function fft'),code.indexOf('function main'))+
 'export function powerSpectrum(input:Uint8Array):Uint8Array {\n const iq=Buffer.from(input); const size=iq.length/32;\n'+
 code.slice(code.indexOf('const power ='),code.indexOf('let sent=0'))+'return out;\n}\n')
