import {compileCharacterAssetText} from '../../packages/voxel-core/src/character-asset.ts'
import {computeGreedyGeometry,createPreparedGreedyMesher,visitGreedy,hybridField,voxelBounds,shade,createGreedyScratch} from '../../packages/voxel-core/src/voxel-greedy.ts'
import {partitionVoxelMaterials} from '../../packages/voxel-core/src/voxel-material-geometry.ts'
import {AO_FACTORS,FACE_TINT_TOP,FACE_TINT_SIDE,FACE_TINT_BOTTOM} from '../../packages/voxel-core/src/voxel-helpers.ts'

export function check(value,msg){if(!value)throw Error(msg)}
export function compile(inputs){
  check(inputs.length===16,'batch')
  const parts=[]
  let voxels=0
  inputs.forEach(({text,id},model)=>{
    const {asset}=compileCharacterAssetText(text)
    check(asset.recipe.id===id,'recipe')
    voxels+=asset.metrics.voxels
    function walk(part){
      if(part.voxels.length)parts.push({model,name:part.name,cells:part.voxels})
      part.children.forEach(walk)
    }
    walk(asset.character.root)
  })
  return {parts,voxels}
}

function scalar(part){
  const g=computeGreedyGeometry(part.cells,false)
  const {indices,ranges}=partitionVoxelMaterials(g)
  const flipped=indices.slice()
  for(let i=0;i<indices.length;i+=3){
    flipped[i+1]=indices[i+2]
    flipped[i+2]=indices[i+1]
  }
  part.ranges=ranges
  part.data=[new Float32Array(g.positions),new Float32Array(g.normals),new Float32Array(g.colors),new Uint16Array(flipped)]
  return indices.length/6
}

// Resolve AO and diagonal with JS doubles as in emitQuad. GPU expands the
// integer rectangle and looks up exact rounded RGB triples by corner.
function rectangles(part,ctx){
  const {words,lut,scratch}=ctx
  const offsets=new Map(), shades=new Map()
  const first=words.length
  visitGreedy(part.cells,false,voxelBounds(part.cells),{field:hybridField,scratch},
    ({axis,layer,get},u,v,h,w,key,packed)=>{
      const neg=key%2, own=layer-1+neg, front=layer-neg
      const {color,accent,material}=get(own,u,v)
      const tint=accent?FACE_TINT_TOP:axis!==1?FACE_TINT_SIDE:neg?FACE_TINT_BOTTOM:FACE_TINT_TOP
      const k=material*4+(accent?3:axis!==1?2:neg)
      let base=shades.get(k)
      if(base===undefined){
        base=lut.length
        shades.set(k,base)
        for(const level of AO_FACTORS)for(const c of color)lut.push(c*(tint*level))
      }
      if(!accent&&(h>1||w>1)){
        packed=0
        for(let i=0;i<4;i++){
          const a=i===1||i===2,b=i>=2
          const x=u+(a?h-1:0),y=v+(b?w-1:0),dx=a?1:-1,dy=b?1:-1
          packed|=shade(!!get(front,x+dx,y),!!get(front,x,y+dy),!!get(front,x+dx,y+dy))<<(2*i)
        }
      }
      const light=i=>tint*AO_FACTORS[(packed>>(i*2))&3]
      const alt=+(light(0)+light(2)>light(1)+light(3))
      offsets.set(material,(offsets.get(material)||0)+6)
      check(h<65536&&w<65536&&packed<=255,'packing')
      words.push(layer,u,v,h|(w<<16),axis|(neg<<2)|(alt<<3)|(packed<<4),base,material,(words.length-first)/8)
    },0)
  let start=0
  part.ranges=[]
  for(const material of [...offsets.keys()].sort((a,b)=>a-b)){
    const indexCount=offsets.get(material)
    part.ranges.push({material,indexStart:start,indexCount})
    offsets.set(material,part.q*3+start/2)
    start+=indexCount
  }
  for(let i=first+6;i<words.length;i+=8){
    const m=words[i]
    words[i]=offsets.get(m)
    offsets.set(m,words[i]+3)
  }
  return start/6
}

function direct(part,mesher){
  const g=mesher(part.cells,false,()=>{},true)
  part.data=[g.positions,g.normals,g.colors,g.indices]
  part.ranges=g.ranges
  return g.indices.length/6
}

export function prepare(parts,mode){
  const mesher=mode==='prepared'&&createPreparedGreedyMesher()
  let count=0
  const ctx={words:[],lut:[],scratch:createGreedyScratch()}
  for(const part of parts){
    part.q=count
    part.count=mode==='resident'?rectangles(part,ctx):mesher?direct(part,mesher):scalar(part)
    check(part.count>0&&part.count<=16384,'uint16 capacity')
    count+=part.count
  }
  const input=new Uint32Array(ctx.words)
  const lut=new Float32Array(ctx.lut)
  return {count,input,lut}
}
