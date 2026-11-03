/** UI-only local bitmap comparison. No recipe fields, remote fetches or persistence. */
export function createReferenceReview(host: HTMLElement, surface: HTMLElement) {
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
  let url: string | undefined, generation = 0, disposed = false;
  function update() {
    image.hidden = !url || !input('reference-visible').checked;
    image.style.opacity = input('opacity').value;
    image.style.transform = `translate(${input('offset-x').value}%,${input('offset-y').value}%) scale(${input('scale').value})`;
  }
  function clear() {
    generation++; if (url) URL.revokeObjectURL(url); url = undefined; image.removeAttribute('src');
    input('reference-visible').checked = false; input('reference-visible').disabled = true; update();
    status.textContent = 'Projection is unaligned. An overlay is a visual aid, not a likeness score.';
  }
  for (const id of ['reference-visible', 'opacity', 'scale', 'offset-x', 'offset-y']) input(id).oninput = update;
  host.querySelector<HTMLButtonElement>('#review-reference-clear')!.onclick = clear;
  input('reference').onchange = async () => {
    const file = input('reference').files?.[0]; input('reference').value = ''; if (!file) return;
    const version = ++generation;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 8_000_000) { status.textContent = 'Use a PNG, JPEG or WebP file up to 8 MB.'; return; }
    const next = URL.createObjectURL(file), candidate = new Image(); candidate.src = next;
    try {
      await candidate.decode();
      if (candidate.naturalWidth > 8192 || candidate.naturalHeight > 8192) throw new Error('Reference dimensions exceed 8192 pixels');
      if (disposed || generation !== version) { URL.revokeObjectURL(next); return; }
      if (url) URL.revokeObjectURL(url); url = next; image.src = next;
      input('reference-visible').disabled = false; input('reference-visible').checked = true;
      status.textContent = `${file.name} · ${candidate.naturalWidth} × ${candidate.naturalHeight}. Projection is unaligned; match the camera manually.`; update();
    } catch (error) { URL.revokeObjectURL(next); if (!disposed && generation === version) status.textContent = `Reference rejected: ${String(error)}`; }
  };
  return { dispose() { disposed = true; clear(); image.remove(); host.replaceChildren(); } };
}
