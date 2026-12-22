// Independent CPU oracle. Use actual Babylon template meshes and Studio hashes.
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js'
import { Scene } from '@babylonjs/core/scene.js'
import { createCharacterAssetTemplate } from '../../packages/voxel-babylon/src/character-template.ts'
import { collectRigMeshes } from '../../packages/voxel-babylon/src/rig.ts'
import { modelFingerprint } from '../../examples/character/src/model-geometry-stats.ts'
import { compileCharacterAssetText } from '@voxkera/voxel-core'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync,writeFileSync } from 'node:fs'

const engine=new NullEngine(),scene=new Scene(engine)
const fingerprints=[],streams=[[],[],[],[]],manifest=[]
let q=0
for(const [model,{text}] of JSON.parse(readFileSync('out/input.json')).variants.entries()){
  const {asset}=compileCharacterAssetText(text)
  const template=createCharacterAssetTemplate(scene,asset)
  const actor=template.instantiate()
  const meshes=collectRigMeshes(actor.root)
  fingerprints.push(await modelFingerprint(meshes))
  function walk(part){
    if(part.voxels.length){
      const mesh=meshes.find(m=>m.name===part.name+':visual')
      const count=mesh.getTotalVertices()/4
      const ranges=mesh.subMeshes.map(({materialIndex:material,indexStart,indexCount})=>({material,indexStart,indexCount}))
      manifest.push({model,name:part.name,q,count,ranges})
      q+=count
      for(const [i,kind] of ['position','normal','color'].entries()){
        streams[i].push(Buffer.from(Float32Array.from(mesh.getVerticesData(kind)).buffer))
      }
      assert(count<=16384)
      streams[3].push(Buffer.from(Uint16Array.from(mesh.getIndices()).buffer))
    }
    part.children.forEach(walk)
  }
  walk(asset.character.root)
  actor.dispose()
  template.dispose()
}
scene.dispose()
engine.dispose()
assert.equal(new Set(fingerprints.map(x=>x.geometry)).size,1)
assert.equal(new Set(fingerprints.map(x=>x.color)).size,16)
assert.deepEqual(fingerprints[0],{
  geometry:'77199d58828466a1f28aeafc4a646eff33f3df22ec855a1fbfc48841417cc13f',
  color:'41c363b6039ce4351d547edf1d8f491d66a0a1fec80ca7ce46fedb3b074d4011'
})
const geometry=createHash('sha256').update(Buffer.concat(streams.flat())).digest('hex')
console.log('Babylon reference',geometry)
writeFileSync('out/oracle.json',JSON.stringify({geometry,manifest,fingerprints}))
