import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildAssetManifest,sha256} from './content-cache.mjs';
import {packSourceBundle,unpackSourceBundle} from './compression.mjs';
import {compilerIdentity} from './manifest.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
if(process.argv.length>4||(process.argv[2]&&process.argv[2]!=='--out')||(process.argv[2]&&!process.argv[3]))throw new Error('Usage: node research/e6/run-compression.mjs [--out artifacts/ai-native/new-directory]');
const base=path.join(root,'artifacts','ai-native'),out=path.resolve(root,process.argv[3]??'artifacts/ai-native/e6-04');
if(!out.startsWith(base+path.sep))throw new Error('Use a new directory beneath artifacts/ai-native');
fs.mkdirSync(path.dirname(out),{recursive:true});fs.mkdirSync(out); // Never overwrite evidence.
const names=['moss-courier','reef-ray','signal-lantern','black-gold-knight'];
const inputs=names.map(id=>({id,text:fs.readFileSync(path.join(root,'skills','voxkera-assets','assets',id+'.json'),'utf8'),dependencies:[]}));
const{manifest,contents}=await buildAssetManifest(inputs,compilerIdentity);
const summary={kind:'source-compression-evidence',node:process.version,zlib:process.versions.zlib,brotli:process.versions.brotli,compiler:compilerIdentity,sourceFiles:await Promise.all(inputs.map(async input=>({id:input.id,originalBytes:Buffer.byteLength(input.text),originalSha256:await sha256(input.text)}))),normalization:'sorted-json-v1 before compression; exact normalized bytes restored',codecs:[]};
for(const codec of ['gzip','brotli']){
 const bundle=await packSourceBundle(manifest,contents,codec),decoded=await unpackSourceBundle(bundle.metadata,bundle.encoded);
 for(const[hash,text]of contents)if(decoded.contents.get(hash)!==text)throw new Error('Round trip mismatch');
 const directory=path.join(out,codec);fs.mkdirSync(path.join(directory,'assets'),{recursive:true});
 const metadataText=JSON.stringify(bundle.metadata,null,2)+'\n';fs.writeFileSync(path.join(directory,'manifest.json'),metadataText);
 for(const[name,bytes]of bundle.encoded)fs.writeFileSync(path.join(directory,name),bytes);
 const sourceBytes=manifest.assets.reduce((sum,asset)=>sum+asset.bytes,0),compressedBytes=bundle.metadata.chunks.reduce((sum,chunk)=>sum+chunk.compressedBytes,0),metadataBytes=Buffer.byteLength(metadataText);
 summary.codecs.push({codec,settings:codec==='gzip'?{level:9}:{quality:5},sourceBytes,compressedBytes,metadataBytes,totalTransportBytes:compressedBytes+metadataBytes,payloadReductionPercent:100*(1-compressedBytes/sourceBytes),roundTrip:'exact normalized UTF-8 bytes and validated Character v1',losses:[],chunks:bundle.metadata.chunks});
}
fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify({out,codecs:summary.codecs.map(({codec,sourceBytes,compressedBytes,metadataBytes,totalTransportBytes,payloadReductionPercent})=>({codec,sourceBytes,compressedBytes,metadataBytes,totalTransportBytes,payloadReductionPercent}))},null,2));
