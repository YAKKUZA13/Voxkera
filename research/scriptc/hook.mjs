import {registerHooks} from 'node:module'
import {isMainThread} from 'node:worker_threads'
if(isMainThread)registerHooks({resolve(specifier,ctx,next){
 if(specifier==='@signalscope/rf-dsp')return {url:new URL('./bridge.mjs',import.meta.url).href,shortCircuit:true}
 return next(specifier,ctx)
}})
