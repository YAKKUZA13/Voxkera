import {decodeBytes,imageFromBytes,validateProjectImage,type ProjectImage} from './project-images.js';
import type {ProjectPresentation} from './review-project.js';
export interface ReferenceState {image:ProjectImage|null;overlay:ProjectPresentation['overlay']}
/** Local raster comparison; persistence lives in a separate review-project sidecar. */
export function createReferenceReview(host: HTMLElement, surface: HTMLElement,onChange:(image:ProjectImage|null)=>void=()=>{}) {
  host.innerHTML = `<div class="inspector-section"><h3>Reference comparison</h3>
    <label for="review-reference">Local reference image</label><input id="review-reference" type="file" accept="image/png,image/jpeg,image/webp">
    <label><input id="review-reference-visible" type="checkbox" disabled> Show reference overlay</label>
    <label for="review-opacity">Opacity</label><input id="review-opacity" type="range" min="0" max="1" step=".05" value=".4">
    <label for="review-scale">Reference scale</label><input id="review-scale" type="range" min=".25" max="3" step=".05" value="1">
    <label for="review-offset-x">Horizontal alignment</label><input id="review-offset-x" type="range" min="-50" max="50" step="1" value="0">
    <label for="review-offset-y">Vertical alignment</label><input id="review-offset-y" type="range" min="-50" max="50" step="1" value="0">
    <button id="review-reference-clear">Remove reference</button>
    <p id="review-reference-status" role="status">Projection is unaligned. An overlay is a visual aid, not a likeness score.</p></div>`;
  const input = (id: string) => host.querySelector<HTMLInputElement>(`#review-${id}`)!;
  const status = host.querySelector<HTMLElement>('#review-reference-status')!;
  const image = document.createElement('img'); image.className = 'reference-overlay'; image.alt = ''; image.hidden = true; surface.append(image);
  let url: string | undefined, generation = 0, disposed = false,metadata:ProjectImage|null=null;
  function update() {
    image.hidden = !url || !input('reference-visible').checked;
    image.style.opacity = input('opacity').value;
    image.style.transform = `translate(${input('offset-x').value}%,${input('offset-y').value}%) scale(${input('scale').value})`;
  }
  function clear() {
    generation++; if (url) URL.revokeObjectURL(url); url = undefined; metadata=null;image.removeAttribute('src');
    input('reference-visible').checked = false; input('reference-visible').disabled = true; update();
    status.textContent = 'Projection is unaligned. An overlay is a visual aid, not a likeness score.';
  }
  for (const id of ['reference-visible', 'opacity', 'scale', 'offset-x', 'offset-y']) input(id).oninput = update;
  host.querySelector<HTMLButtonElement>('#review-reference-clear')!.onclick = ()=>{try{onChange(null);clear();}catch(error){status.textContent=`Reference rejected: ${String(error)}`;}};
  const snapshot=():ReferenceState=>({image:metadata?structuredClone(metadata):null,overlay:{visible:input('reference-visible').checked,opacity:Number(input('opacity').value),scale:Number(input('scale').value),offsetX:Number(input('offset-x').value),offsetY:Number(input('offset-y').value)}});
  async function prepare(state:ReferenceState){
    const meta=state.image?await validateProjectImage(state.image):null;let next:string|undefined;
    if(meta?.data!==null&&meta){const bytes=decodeBytes(meta.data);next=URL.createObjectURL(new Blob([bytes],{type:meta.mime}));const candidate=new Image();candidate.src=next;try{await candidate.decode();const exact=candidate.naturalWidth===meta.width&&candidate.naturalHeight===meta.height,oriented=candidate.naturalWidth===meta.height&&candidate.naturalHeight===meta.width;if(!exact&&!oriented)throw new Error('Reference dimensions mismatch');}catch(error){URL.revokeObjectURL(next);throw error;}}
    let committed=false;return{
      commit(){if(disposed)throw new Error('Reference view is disposed');generation++;if(url)URL.revokeObjectURL(url);url=next;metadata=meta;committed=true;if(url)image.src=url;else image.removeAttribute('src');input('reference-visible').checked=state.overlay.visible;input('reference-visible').disabled=!url;for(const key of ['opacity','scale'] as const)input(key).value=String(state.overlay[key]);input('offset-x').value=String(state.overlay.offsetX);input('offset-y').value=String(state.overlay.offsetY);status.textContent=meta?`${meta.name} · ${meta.width} × ${meta.height}. ${url?'Projection is unaligned; match the camera manually.':'Reference bytes are not embedded; select the matching local image.'}`:'Projection is unaligned. An overlay is a visual aid, not a likeness score.';update();},
      dispose(){if(!committed&&next)URL.revokeObjectURL(next);},
    };
  }
  input('reference').onchange = async () => {
    const file = input('reference').files?.[0]; input('reference').value = ''; if (!file) return;
    const version = ++generation;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 8_000_000) { status.textContent = 'Use a PNG, JPEG or WebP file up to 8 MB.'; return; }
    let prepared:Awaited<ReturnType<typeof prepare>>|undefined;
    try {
      const meta=await imageFromBytes(new Uint8Array(await file.arrayBuffer()),file.type as ProjectImage['mime'],file.name);
      const state=snapshot();prepared=await prepare({image:meta,overlay:{...state.overlay,visible:true}});
      if(disposed||generation!==version){prepared.dispose();return;}onChange(meta);prepared.commit();
    } catch (error) { prepared?.dispose();if (!disposed && generation === version) status.textContent = `Reference rejected: ${String(error)}`; }
  };
  return {snapshot,prepare,reset:clear,cancelPending(){generation++;},setDisabled(value:boolean){host.querySelectorAll<HTMLInputElement|HTMLButtonElement>('input,button').forEach(control=>{control.disabled=value;});if(!value)input('reference-visible').disabled=!url;},dispose() { disposed = true; clear(); image.remove(); host.replaceChildren(); } };
}
