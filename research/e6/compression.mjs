// E6-04 lossless transport prototype; not a replacement authoring dialect.
import {gzipSync,gunzipSync,brotliCompressSync,brotliDecompressSync,constants} from 'node:zlib';
import {loadCharacterRecipe} from '@voxkera/engine-recipe';
import {CONTENT_LIMITS,canonicalRecipeText,sha256,validateAssetManifest} from './content-cache.mjs';

export const COMPRESSION_LIMITS=Object.freeze({metadataBytes:8000000,chunkBytes:CONTENT_LIMITS.assetBytes+65536,totalCompressedBytes:20000000});
export class CompressionError extends Error {constructor(code,message){super(message);this.code=code;}}
const fail=(code,message)=>{throw new CompressionError(code,message);};
function fields(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||!keys.every(key=>Object.hasOwn(value,key)))fail('InvalidPackage','Unexpected package fields');}
function boundedBytes(value,expected){if(!(value instanceof Uint8Array)||value.byteLength!==expected)fail('ChunkByteMismatch','Expected exact declared bytes');return Buffer.from(value);}
function sourceDescriptors(manifest){const checked=validateAssetManifest(manifest);if(!checked.ok)fail('InvalidManifest',JSON.stringify(checked.errors));return{manifest:checked.manifest,unique:new Map(checked.manifest.assets.map(asset=>[asset.sha256,asset]))};}
async function checkSource(bytes,descriptor){
 if(bytes.length!==descriptor.bytes||await sha256(bytes)!==descriptor.sha256)fail('SourceHashMismatch','Decoded source differs from the content manifest');
 let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{fail('InvalidSource','Invalid UTF-8');}
 const loaded=loadCharacterRecipe(text);if(!loaded.ok||canonicalRecipeText(loaded.recipe)!==text)fail('InvalidSource','Expected canonical validated Character v1');return text;
}
function codecExtension(codec){if(codec==='brotli')return'br';if(codec==='gzip')return'gz';fail('UnsupportedCodec','Use brotli or gzip');}
export function validateCompressedManifest(input){
 fields(input,['packageVersion','kind','codec','sourceManifest','losses','chunks']);
 if(input.packageVersion!==1||input.kind!=='voxkera-compressed-source')fail('UnsupportedPackage','Unsupported compressed source package');
 const ext=codecExtension(input.codec),{manifest,unique}=sourceDescriptors(input.sourceManifest);
 if(!Array.isArray(input.losses)||input.losses.length)fail('UnexpectedLoss','This transport only accepts lossless source packages');
 if(!Array.isArray(input.chunks)||input.chunks.length!==unique.size)fail('ChunkCount','Expected one chunk per unique source hash');
 const seen=new Set();let total=0;
 for(const chunk of input.chunks){
  fields(chunk,['sha256','bytes','compressedSha256','compressedBytes','path']);const descriptor=unique.get(chunk.sha256);
  if(!descriptor||seen.has(chunk.sha256)||chunk.bytes!==descriptor.bytes)fail('ChunkIdentity','Unknown/duplicate source or mismatched output bytes');seen.add(chunk.sha256);
  if(typeof chunk.compressedSha256!=='string'||!/^[a-f0-9]{64}$/.test(chunk.compressedSha256))fail('ChunkHash','Expected SHA-256 compressed identity');
  if(!Number.isSafeInteger(chunk.compressedBytes)||chunk.compressedBytes<1||chunk.compressedBytes>COMPRESSION_LIMITS.chunkBytes)fail('CompressedByteLimit','Compressed chunk exceeds host limit');
  if(chunk.path!==`./assets/${chunk.sha256}.json.${ext}`)fail('UnsafeChunkPath','Expected exact local content-hash path');
  total+=chunk.compressedBytes;
 }
 if(total>COMPRESSION_LIMITS.totalCompressedBytes)fail('CompressedByteLimit','Total compressed bytes exceed host limit');
 if(Buffer.byteLength(JSON.stringify(input))>COMPRESSION_LIMITS.metadataBytes)fail('MetadataByteLimit','Package metadata exceeds host limit');
 return structuredClone({...input,sourceManifest:manifest});
}
export function parseCompressedManifest(text){if(typeof text!=='string'||text.length>COMPRESSION_LIMITS.metadataBytes||Buffer.byteLength(text)>COMPRESSION_LIMITS.metadataBytes)fail('MetadataByteLimit','Package metadata exceeds host limit');let input;try{input=JSON.parse(text);}catch{fail('InvalidJson','Expected package JSON');}return validateCompressedManifest(input);}
export async function packSourceBundle(sourceManifest,contents,codec='brotli'){
 codecExtension(codec);const{manifest,unique}=sourceDescriptors(sourceManifest);
 if(!(contents instanceof Map)||contents.size!==unique.size)fail('ChunkCount','Expected exact unique source map');
 const chunks=[],encoded=new Map();
 for(const descriptor of unique.values()){
  const text=contents.get(descriptor.sha256);if(typeof text!=='string'||text.length>CONTENT_LIMITS.assetBytes||Buffer.byteLength(text)!==descriptor.bytes)fail('SourceByteMismatch','Expected bounded canonical source text');
  const bytes=Buffer.from(text);await checkSource(bytes,descriptor);
  const compressed=codec==='gzip'?gzipSync(bytes,{level:9}):brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:5}});
  const chunk={sha256:descriptor.sha256,bytes:bytes.length,compressedSha256:await sha256(compressed),compressedBytes:compressed.length,path:`./assets/${descriptor.sha256}.json.${codecExtension(codec)}`};
  chunks.push(chunk);encoded.set(chunk.path,compressed);
 }
 return{metadata:validateCompressedManifest({packageVersion:1,kind:'voxkera-compressed-source',codec,sourceManifest:manifest,losses:[],chunks}),encoded};
}
export async function unpackSourceBundle(input,encoded){
 const metadata=validateCompressedManifest(input);
 if(!(encoded instanceof Map)||encoded.size!==metadata.chunks.length)fail('ChunkCount','Expected exact compressed chunk map');
 const contents=new Map();
 for(const chunk of metadata.chunks){
  const compressed=boundedBytes(encoded.get(chunk.path),chunk.compressedBytes);
  if(await sha256(compressed)!==chunk.compressedSha256)fail('CompressedHashMismatch','Compressed bytes differ from metadata');
  let bytes;try{bytes=metadata.codec==='gzip'?gunzipSync(compressed,{maxOutputLength:chunk.bytes}):brotliDecompressSync(compressed,{maxOutputLength:chunk.bytes});}catch{fail('DecodeFailed','Invalid compressed data or output exceeds declared source bytes');}
  contents.set(chunk.sha256,await checkSource(bytes,chunk));
 }
 return{manifest:metadata.sourceManifest,contents};
}
