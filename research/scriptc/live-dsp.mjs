export {readFrame,db,invalid} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
export const spectra=new WeakMap()
export function spectrum(frame){
 const item=spectra.get(frame)
 if(!item)throw Error('missing spectrum')
 item.reads++
 return item
}
