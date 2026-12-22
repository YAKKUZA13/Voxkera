import {readFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {build} from 'esbuild'
import {modelFixtures} from '../../scripts/benchmark-models.mjs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
mkdirSync('out',{recursive:true})
const {bytes,...batch}=modelFixtures(readFileSync('../../examples/character/public/characters/black-gold-knight.json'),16)
writeFileSync('out/input.json',JSON.stringify(batch))
await build({absWorkingDir:process.cwd(),entryPoints:['page.js'],bundle:true,outfile:'out/page.js',loader:{'.wgsl':'text'},
  plugins:[{name:'expose-private-sweep',setup(b){
    b.onLoad({filter:/voxel-greedy\.ts$/},({path})=>({
      contents:readFileSync(path,'utf8')+'\nexport {visitGreedy,hybridField,voxelBounds,shade}',loader:'ts'
    }))
  }}]})

await build({absWorkingDir:process.cwd(),entryPoints:['oracle.mjs'],bundle:true,
  platform:'node',format:'esm',outfile:'out/oracle.mjs',
  alias:{'@voxkera/voxel-core':'../../packages/voxel-core/src/index.ts'}})
await import('./out/oracle.mjs')
