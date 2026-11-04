// E6-02 local tooling, intentionally outside package exports / engine schemas.
import {loadCharacterRecipe} from '@voxkera/engine-recipe';
import {compileCharacterAsset} from '@voxkera/voxel-core';
export const CONTENT_LIMITS=Object.freeze({assets:5000,dependencies:32,manifestBytes:4000000,assetBytes:1000000,totalSourceBytes:16000000});
export class ContentError extends Error {constructor(code,path,message){super(message);this.code=code;this.path=path;}}
const fail=(code,path,message)=>{throw new ContentError(code,path,message);};
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
function record(value,path,fields){if(!value||typeof value!=='object'||Array.isArray(value))fail('InvalidManifest',path,'Expected object');for(const key of Object.keys(value))if(!fields.includes(key))fail('UnknownField',`${path}/${key}`,'Unsupported manifest field');for(const key of fields)if(!own(value,key))fail('RequiredField',`${path}/${key}`,'Required field');return value;}
const id=value=>typeof value==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function freeze(value,seen=new WeakSet()){if(value&&typeof value==='object'&&!seen.has(value)){seen.add(value);Object.values(value).forEach(item=>freeze(item,seen));Object.freeze(value);}return value;}
export function canonicalRecipeText(recipe){const sort=value=>value&&typeof value==='object'?Array.isArray(value)?value.map(sort):Object.fromEntries(Object.keys(value).filter(key=>value[key]!==undefined).sort().map(key=>[key,sort(value[key])])):value;return JSON.stringify(sort(recipe))+'\n';}
export async function sha256(bytes){if(!globalThis.crypto?.subtle)fail('CryptoUnavailable','/','Use Node 24 or a secure browser context');const data=typeof bytes==='string'?new TextEncoder().encode(bytes):bytes;const hash=await crypto.subtle.digest('SHA-256',data);return[...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join('');}
export function validateAssetManifest(input){try{
 const root=record(input,'',['manifestVersion','kind','normalization','compiler','assets']);if(root.manifestVersion!==1||root.kind!=='voxkera-local-asset-manifest'||root.normalization!=='sorted-json-v1')fail('UnsupportedManifest','/','Unsupported local content manifest/version/normalization');
 const compiler=record(root.compiler,'/compiler',['version','schemaSha256','artifactSha256']);if(typeof compiler.version!=='string'||!/^[0-9][0-9A-Za-z.+_-]{0,63}$/.test(compiler.version)||!digest(compiler.schemaSha256)||!digest(compiler.artifactSha256))fail('CompilerIdentity','/compiler','Expected bounded compiler version and actual SHA-256 identities');
 if(!Array.isArray(root.assets)||!root.assets.length||root.assets.length>CONTENT_LIMITS.assets)fail('AssetLimit','/assets','Expected 1..5000 asset records');const byId=new Map(),byHash=new Map();let bytes=0;
 for(const[index,raw]of root.assets.entries()){const p=`/assets/${index}`,asset=record(raw,p,['id','dialect','sha256','bytes','path','dependencies']);if(!id(asset.id)||byId.has(asset.id))fail('AssetId',p+'/id','Invalid or duplicate asset ID');if(asset.dialect!=='character-v1')fail('UnsupportedDialect',p+'/dialect','Only actual Character v1 content is supported by this tool');if(!digest(asset.sha256)||asset.path!==`./assets/${asset.sha256}.json`)fail('UnsafeAssetPath',p+'/path','Use the exact local content-hash path');if(!Number.isSafeInteger(asset.bytes)||asset.bytes<1||asset.bytes>CONTENT_LIMITS.assetBytes)fail('AssetByteLimit',p+'/bytes','Asset byte ceiling exceeded');
  if(!Array.isArray(asset.dependencies)||asset.dependencies.length>CONTENT_LIMITS.dependencies||!asset.dependencies.every(id)||new Set(asset.dependencies).size!==asset.dependencies.length)fail('DependencyLimit',p+'/dependencies','Expected at most 32 distinct local IDs');
  const alias=byHash.get(asset.sha256);if(alias&&alias.bytes!==asset.bytes)fail('ContentAliasConflict',p,'Same content hash must describe the same byte count');if(!alias){bytes+=asset.bytes;byHash.set(asset.sha256,asset);}byId.set(asset.id,asset);
 }
 if(bytes>CONTENT_LIMITS.totalSourceBytes)fail('TotalSourceBudget','/assets','Unique source bodies exceed 16 MB');
 const degrees=new Map(),dependents=new Map();for(const asset of root.assets){degrees.set(asset.id,asset.dependencies.length);for(const dep of asset.dependencies){if(!byId.has(dep))fail('UnknownDependency','/assets','Unknown dependency '+dep);const children=dependents.get(dep)??[];children.push(asset.id);dependents.set(dep,children);}}
 const order=root.assets.filter(asset=>!asset.dependencies.length).map(asset=>asset.id);for(let cursor=0;cursor<order.length;cursor++)for(const child of dependents.get(order[cursor])??[]){degrees.set(child,degrees.get(child)-1);if(!degrees.get(child))order.push(child);}if(order.length!==root.assets.length)fail('DependencyCycle','/assets','Dependency graph contains a cycle');
 if(new TextEncoder().encode(JSON.stringify(input)).byteLength>CONTENT_LIMITS.manifestBytes)fail('ManifestByteLimit','/','Manifest exceeds 4 MB');return{ok:true,manifest:freeze(structuredClone(input)),order};
 }catch(error){return{ok:false,errors:[{path:error.path??'/',code:error.code??'InvalidManifest',message:error.message}]};}}
export function parseAssetManifest(text){if(typeof text!=='string'||text.length>CONTENT_LIMITS.manifestBytes||new TextEncoder().encode(text).byteLength>CONTENT_LIMITS.manifestBytes)return{ok:false,errors:[{path:'/',code:'ManifestByteLimit',message:'Manifest exceeds host limit'}]};try{return validateAssetManifest(JSON.parse(text));}catch{return{ok:false,errors:[{path:'/',code:'InvalidJson',message:'Expected strict manifest JSON'}]};}}
export async function buildAssetManifest(inputs,compiler){if(!Array.isArray(inputs)||!inputs.length||inputs.length>CONTENT_LIMITS.assets)fail('AssetLimit','/','Expected bounded source records');let rawTotal=0;const assets=[],contents=new Map();
 for(const[index,input]of inputs.entries()){record(input,`/inputs/${index}`,['id','text','dependencies']);if(typeof input.text!=='string'||input.text.length>CONTENT_LIMITS.assetBytes)fail('AssetByteLimit',`/inputs/${index}`,'Source text limit exceeded');rawTotal+=new TextEncoder().encode(input.text).byteLength;if(rawTotal>CONTENT_LIMITS.totalSourceBytes)fail('TotalSourceBudget','/inputs','Input source limit exceeded');const loaded=loadCharacterRecipe(input.text);if(!loaded.ok)fail('InvalidSource',`/inputs/${index}`,JSON.stringify(loaded.errors));const text=canonicalRecipeText(loaded.recipe),hash=await sha256(text);contents.set(hash,text);assets.push({id:input.id,dialect:'character-v1',sha256:hash,bytes:new TextEncoder().encode(text).byteLength,path:`./assets/${hash}.json`,dependencies:input.dependencies});}
 const checked=validateAssetManifest({manifestVersion:1,kind:'voxkera-local-asset-manifest',normalization:'sorted-json-v1',compiler,assets});if(!checked.ok)throw new ContentError(checked.errors[0].code,checked.errors[0].path,checked.errors[0].message);return{manifest:checked.manifest,contents};}
export function contentKey(manifest,asset){return[asset.dialect,manifest.normalization,manifest.compiler.version,manifest.compiler.schemaSha256,manifest.compiler.artifactSha256,asset.sha256].join(':');}

export async function fetchLocalAsset(entry,{origin,signal,fetcher=fetch}={}){
 const base=new URL(origin);if(!['http:','https:'].includes(base.protocol)||!['127.0.0.1','localhost','[::1]'].includes(base.hostname))fail('LocalOriginOnly','/origin','This experiment only fetches an explicitly supplied loopback origin');if(!digest(entry.sha256)||entry.path!==`./assets/${entry.sha256}.json`||!Number.isSafeInteger(entry.bytes)||entry.bytes>CONTENT_LIMITS.assetBytes||entry.bytes<1)fail('UnsafeAssetPath','/path','Invalid bounded local asset descriptor');
 const response=await fetcher(new URL(entry.path,base),{signal,cache:'no-store'});if(!response.ok)fail('AssetHttp','/path','Asset HTTP failure');const length=response.headers.get('content-length');if(length!==null&&Number(length)!==entry.bytes){await response.body?.cancel();fail('AssetByteMismatch','/bytes','Content-Length differs from declared bytes');}if(!response.body)fail('EmptyBody','/path','Missing asset stream');
 const reader=response.body.getReader(),bytes=new Uint8Array(entry.bytes);let total=0,chunks=0;try{while(true){signal?.throwIfAborted();const{done,value}=await reader.read();if(done)break;if(++chunks>4096)fail('StreamWorkLimit','/bytes','Too many body fragments');if(total+value.byteLength>entry.bytes||total+value.byteLength>CONTENT_LIMITS.assetBytes)fail('AssetByteLimit','/bytes','Body stream exceeded declared limit');bytes.set(value,total);total+=value.byteLength;}if(total!==entry.bytes)fail('AssetByteMismatch','/bytes','Body size differs from declaration');return bytes;}catch(error){await reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
}

export class CompiledContentCache {
 #values=new Map(); #pending=new Map(); #controllers=new Map(); #weight=0; #epoch=0; #loads=0; #hits=0; #inFlight=0;
 #manifest; #order; #byId; #readBytes; #maxEntries; #maxBytes; #maxPending;
 constructor(manifest,readBytes,{expectedCompiler,maxEntries=64,maxBytes=67108864,maxPending=6}={}) {
  const checked=validateAssetManifest(manifest);
  if(!checked.ok)throw new ContentError(checked.errors[0].code,checked.errors[0].path,checked.errors[0].message);
  if(!expectedCompiler||!['version','schemaSha256','artifactSha256'].every(key=>expectedCompiler[key]===checked.manifest.compiler[key]))fail('CompilerMismatch','/compiler','Manifest compiler identity differs from the trusted host build');
  if(!Number.isInteger(maxEntries)||maxEntries<1||maxEntries>5000||!Number.isSafeInteger(maxBytes)||maxBytes<1||!Number.isInteger(maxPending)||maxPending<1||maxPending>64)fail('CacheBudget','/','Invalid cache budgets');
  this.#manifest=checked.manifest; this.#order=checked.order; this.#byId=new Map(checked.manifest.assets.map(asset=>[asset.id,asset])); this.#readBytes=readBytes;
  this.#maxEntries=maxEntries; this.#maxBytes=maxBytes; this.#maxPending=maxPending;
 }
 get manifest(){return this.#manifest;}
 async get(id) {
  const entry=this.#byId.get(id); if(!entry)fail('UnknownAsset','/id','Unknown local asset ID');
  if(entry.dependencies.length) {
   const needed=new Set(),stack=[id];
   while(stack.length){const item=stack.pop();if(needed.has(item))continue;needed.add(item);stack.push(...this.#byId.get(item).dependencies);}
   for(const dependency of this.#order)if(needed.has(dependency)&&dependency!==id)await this.#one(this.#byId.get(dependency));
  }
  return this.#one(entry);
 }
 #one(entry) {
  const key=contentKey(this.#manifest,entry),cached=this.#values.get(key);
  if(cached){this.#hits++;this.#values.delete(key);this.#values.set(key,cached);return Promise.resolve(cached.value);}
  if(this.#pending.has(key)){this.#hits++;return this.#pending.get(key);}
  if(this.#inFlight>=this.#maxPending)fail('CacheConcurrencyBudget','/','Too many distinct in-flight loads; caller must bound its batch');
  const epoch=this.#epoch,controller=new AbortController(); this.#loads++; this.#inFlight++; this.#controllers.set(key,controller); let operation;
  operation=(async()=>{
   const input=await this.#readBytes(entry,controller.signal);
   if(epoch!==this.#epoch)fail('CacheInvalidated','/','Source cache was cleared during loading');
   const size=input?.byteLength;
   if(!Number.isSafeInteger(size)||size!==entry.bytes||size>CONTENT_LIMITS.assetBytes)fail('AssetByteMismatch','/bytes','Source bytes differ from declaration');
   const bytes=input instanceof ArrayBuffer?new Uint8Array(input.slice(0)):ArrayBuffer.isView(input)?new Uint8Array(new Uint8Array(input.buffer,input.byteOffset,input.byteLength)):null;
   if(!bytes)fail('InvalidBody','/','Expected bytes');
   if(await sha256(bytes)!==entry.sha256)fail('ContentHashMismatch','/sha256','Asset content differs from manifest');
   if(epoch!==this.#epoch)fail('CacheInvalidated','/','Source cache was cleared during hashing');
   const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),loaded=loadCharacterRecipe(text);
   if(!loaded.ok)fail('InvalidSource','/',JSON.stringify(loaded.errors));
   if(canonicalRecipeText(loaded.recipe)!==text)fail('NonCanonicalSource','/','Rebuild the manifest using sorted-json-v1 canonical bodies');
   const compiled=compileCharacterAsset(loaded.recipe); if(!compiled.ok)fail('CompileFailed','/',JSON.stringify(compiled.errors));
   if(epoch!==this.#epoch)fail('CacheInvalidated','/','Source cache was cleared during compilation');
   const value=freeze(compiled.asset),weight=bytes.byteLength+value.metrics.voxels*64;
   if(weight>this.#maxBytes)fail('CacheBudget','/','Single compiled value exceeds cache weight');
   while(this.#values.size>=this.#maxEntries||this.#weight+weight>this.#maxBytes){const oldest=this.#values.keys().next().value,item=this.#values.get(oldest);this.#weight-=item.weight;this.#values.delete(oldest);}
   this.#values.set(key,{value,weight}); this.#weight+=weight; return value;
  })().finally(()=>{
   this.#inFlight--; if(this.#pending.get(key)===operation)this.#pending.delete(key);
   if(this.#controllers.get(key)===controller)this.#controllers.delete(key);
  });
  this.#pending.set(key,operation); return operation;
 }
 clear(){this.#epoch++;for(const controller of this.#controllers.values())controller.abort();this.#controllers.clear();this.#values.clear();this.#pending.clear();this.#weight=0;}
 stats(){return{entries:this.#values.size,pending:this.#inFlight,estimatedRetainedBytes:this.#weight,loads:this.#loads,hits:this.#hits};}
}
