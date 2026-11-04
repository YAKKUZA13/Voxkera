export interface ProjectImage {name:string;mime:'image/png'|'image/jpeg'|'image/webp';bytes:number;width:number;height:number;sha256:string;data:string|null}
export async function digestBytes(bytes:Uint8Array){const copy=new Uint8Array(bytes);const hash=await crypto.subtle.digest('SHA-256',copy);return[...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join('');}
export function encodeBytes(bytes:Uint8Array){let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(binary);}
export function decodeBytes(data:string,maxBytes=8000000){if(typeof data!=='string'||data.length>Math.ceil(maxBytes/3)*4||data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))throw new Error('Invalid bounded image base64');const binary=atob(data);if(binary.length>maxBytes||btoa(binary)!==data)throw new Error('Image byte limit / noncanonical base64');return Uint8Array.from(binary,char=>char.charCodeAt(0));}
/** Read bounded raster headers before a browser decoder can allocate pixel storage. */
export function rasterDimensions(bytes:Uint8Array,mime:string){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),ascii=(start:number,length:number)=>String.fromCharCode(...bytes.subarray(start,start+length));let width=0,height=0;
 if(mime==='image/png'&&bytes.length>=33&&ascii(1,3)==='PNG'&&bytes[0]===137&&ascii(12,4)==='IHDR'){width=view.getUint32(16);height=view.getUint32(20);}
 else if(mime==='image/jpeg'&&bytes[0]===255&&bytes[1]===216){
  let offset=2,segments=0;while(offset+4<=bytes.length&&segments++<4096){if(bytes[offset++]!==255)throw new Error('Invalid JPEG header');while(bytes[offset]===255)offset++;const marker=bytes[offset++];if(marker===217||marker===218)break;const size=view.getUint16(offset);if(size<2||offset+size>bytes.length)throw new Error('Invalid JPEG segment');if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){if(size<8)throw new Error('Invalid JPEG frame');height=view.getUint16(offset+3);width=view.getUint16(offset+5);break;}offset+=size;}
 }else if(mime==='image/webp'&&bytes.length>=25&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP'){
  const kind=ascii(12,4);if(kind==='VP8X'&&bytes.length>=30){width=1+bytes[24]+bytes[25]*256+bytes[26]*65536;height=1+bytes[27]+bytes[28]*256+bytes[29]*65536;}
  else if(kind==='VP8 '&&bytes.length>=30&&bytes[23]===157&&bytes[24]===1&&bytes[25]===42){width=view.getUint16(26,true)&16383;height=view.getUint16(28,true)&16383;}
  else if(kind==='VP8L'&&bytes[20]===47){const packed=view.getUint32(21,true);width=1+(packed&16383);height=1+((packed>>>14)&16383);}
 }
 if(!width||!height||width>8192||height>8192||width*height>16777216)throw new Error('Unsupported raster header or image exceeds 16 million pixels / 8192 per axis');return{width,height};
}
export async function validateProjectImage(input:unknown,maxBytes=8000000):Promise<ProjectImage>{
 const image=input as ProjectImage;if(!image||typeof image!=='object'||Array.isArray(image)||Object.keys(image).sort().join(',')!=='bytes,data,height,mime,name,sha256,width')throw new Error('Invalid image descriptor');
 if(typeof image.name!=='string'||!image.name.length||image.name.length>240||!['image/png','image/jpeg','image/webp'].includes(image.mime)||!Number.isSafeInteger(image.bytes)||image.bytes<1||image.bytes>maxBytes||!Number.isInteger(image.width)||!Number.isInteger(image.height)||image.width<1||image.height<1||image.width>8192||image.height>8192||image.width*image.height>16777216||!/^[a-f0-9]{64}$/.test(image.sha256))throw new Error('Invalid bounded raster metadata');
 if(image.data!==null){const bytes=decodeBytes(image.data,maxBytes);if(bytes.length!==image.bytes||await digestBytes(bytes)!==image.sha256)throw new Error('Image bytes/hash mismatch');const dims=rasterDimensions(bytes,image.mime);if(dims.width!==image.width||dims.height!==image.height)throw new Error('Image dimensions mismatch');}
 return structuredClone(image);
}
export async function imageFromBytes(bytes:Uint8Array,mime:ProjectImage['mime'],name:string,maxBytes=8000000):Promise<ProjectImage>{if(bytes.length>maxBytes)throw new Error('Image byte limit');const dims=rasterDimensions(bytes,mime);return{name,mime,bytes:bytes.length,...dims,sha256:await digestBytes(bytes),data:encodeBytes(bytes)};}
