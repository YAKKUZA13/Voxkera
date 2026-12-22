// From repository root. No package builds or edits to production sources.
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
const alias = Object.fromEntries(['voxel-core','engine-recipe'].map(name =>
  ['@voxkera/'+name, resolve('packages/'+name+'/src/index.ts')]))
const common = {bundle:true, write:false, alias}
const fixture = await build({...common, entryPoints:['scripts/benchmark-models.mjs'], platform:'node', format:'esm'})
const {modelFixtures} = await import('data:text/javascript;base64,'+Buffer.from(fixture.outputFiles[0].contents).toString('base64'))
const {sourceHash, variants} = modelFixtures(readFileSync('examples/character/public/characters/black-gold-knight.json'),16)
const browser = await build({...common,entryPoints:['research/gr-idea-8-b/experiment.js'],plugins:[{
  name:'expose-rectangle-visitor',
  setup(b) {
    b.onLoad({filter:/voxel-greedy\.ts$/}, ({path})=>({
      loader:'ts', contents:readFileSync(path,'utf8')+
        '\nexport {visitGreedy, hybridField, voxelBounds, shade, FACE_TINT_TOP, FACE_TINT_BOTTOM, FACE_TINT_SIDE, AO_FACTORS}'
    }))
  }
}]})
writeFileSync('/tmp/bundle.json', JSON.stringify({sourceHash,variants,script:browser.outputFiles[0].text}))
