import {spectrum as original} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
export {readFrame,db,invalid} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
export let calls=0
let enabled=false,previous,value
export function reset(single){calls=0;enabled=single;previous=value=undefined}
export function spectrum(frame){
 if(enabled&&previous===frame)return value
 calls++
 previous=frame
 return value=original(frame)
}
