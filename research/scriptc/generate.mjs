import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const read = path => readFileSync(path,'utf8').replaceAll('\r','')
const vox = read('../../packages/voxel-core/src/voxel-greedy.ts')
const dsp = read(process.env.DSP || '../../../krakSDR_sim/packages/rf-dsp/index.mjs')
const merge = vox.match(/  for \(let start = 0; start < offset; start\+\+\) \{[^]*?(?=    const emissionStart)/)[0]
const fft = dsp.match(/function fft\(real, imag\) \{[^]*?\n\}/)[0]
  .replace('real, imag','real: Float64Array, imag: Float64Array')
  .replace(/\[(real|imag)\[i\].*;/g,'const temp$1 = $1[i]; $1[i] = $1[j]; $1[j] = temp$1;')
mkdirSync('dist',{recursive:true})
writeFileSync('dist/bench.ts',read('template.txt').replace('// FFT',fft).replace('// MERGE',merge))
