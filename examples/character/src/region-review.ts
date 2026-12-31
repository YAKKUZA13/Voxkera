import './region-review.css';

export type Rect = { x: number; y: number; width: number; height: number };
type Proposal = {
  targets: object;
  preview(answer: string): void;
};
type Options = {
  describe(rect: Rect): { label: string; context: object; proposal?: Proposal } | undefined;
  click?(x: number, y: number): void;
};

function crop(canvas: HTMLCanvasElement, r: Rect) {
  const scaleX = canvas.width / canvas.clientWidth, scaleY = canvas.height / canvas.clientHeight;
  const w = r.width * scaleX, h = r.height * scaleY, scale = Math.min(1, 720 / Math.max(w, h));
  const result = document.createElement('canvas');
  result.width = Math.max(1, Math.round(w * scale));
  result.height = Math.max(1, Math.round(h * scale));
  result.getContext('2d')!.drawImage(canvas, r.x * scaleX, r.y * scaleY, w, h, 0, 0, result.width, result.height);
  return result.toDataURL();
}

export function regionReview(canvas: HTMLCanvasElement, options: Options) {
  const events = new AbortController();
  const { signal } = events;
  const host = canvas.parentElement!;
  const frame = document.createElement('div');
  frame.className = 'region-frame';
  frame.hidden = true;
  frame.innerHTML = '<i></i><i></i><i></i><i></i>';
  const form = document.createElement('form');
  form.className = 'region-note';
  form.hidden = true;
  form.innerHTML = `
    <div class="region-top"><strong></strong><button type="button" aria-label="Закрыть" title="Esc">×</button></div>
    <textarea maxlength="2000" rows="2" placeholder="Что здесь изменить?" aria-label="Комментарий к выделению"></textarea>
    <label hidden class="region-proposal"><input type="checkbox"> Предложить правку</label>
    <div class="region-reply" role="status"></div>
    <div class="region-bottom"><img alt="Снимок области" title="Снимок для анализа">
      <select aria-label="Агент"><option value="codex">Codex</option><option value="opencode">OpenCode</option><option value="omp">OMP</option></select>
      <button type="submit" disabled>Отправить <span aria-hidden="true">↵</span></button></div>`;
  host.append(frame, form);
  const input = form.querySelector('textarea')!;
  const propose = form.querySelector('input')!;
  let proposal: Proposal | undefined;
  const thumbnail = form.querySelector('img')!;
  const send = form.querySelector('button[type=submit]') as HTMLButtonElement;
  const provider = form.querySelector('select')!;
  const reply = form.querySelector<HTMLElement>('.region-reply')!;
  let request: AbortController | undefined;
  let start: { x: number; y: number; id: number } | undefined;
  let snapshot: { context: object; image: string } | undefined;
  let rect: Rect | undefined;
  function reset() {
    request?.abort();
    request = snapshot = start = rect = proposal = undefined;
    propose.checked = propose.disabled = false;
    form.hidden = frame.hidden = true;
    input.value = reply.textContent = '';
    input.disabled = provider.disabled = false;
    thumbnail.removeAttribute('src');
    send.disabled = true;
    delete host.dataset.selecting;
  }
  function position() {
    if (!rect || form.hidden) return;
    const { x, y, width, height } = rect;
    const w = form.offsetWidth, h = form.offsetHeight;
    const limitX = host.clientWidth - w - 10, limitY = host.clientHeight - h - 10;
    const side = x + width + 14 <= limitX ? x + width + 14 : x - w - 14;
    const below = y + height + 14;
    form.style.left = Math.max(10, Math.min(side >= 10 ? side : x, limitX)) + 'px';
    form.style.top = Math.max(10, Math.min(side >= 10 ? y : below <= limitY ? below : y - h - 14, limitY)) + 'px';
  }
  function point(e: PointerEvent) {
    const b = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(b.width, e.clientX - b.left)), y: Math.max(0, Math.min(b.height, e.clientY - b.top)) };
  }
  function draw(e: PointerEvent) {
    if (start?.id !== e.pointerId) return;
    const p = point(e);
    const x = Math.min(start.x, p.x), y = Math.min(start.y, p.y);
    const width = Math.abs(start.x - p.x), height = Math.abs(start.y - p.y);
    rect = { x, y, width, height };
    frame.hidden = width < 6 || height < 6;
    placeFrame(rect);
  }
  function placeFrame({x,y,width,height}: Rect) {
    Object.assign(frame.style, { left: x+'px', top: y+'px', width: width+'px', height: height+'px' });
  }
  function reproject(oldWidth: number, oldHeight: number, scale: number) {
    if (!rect || !snapshot) return;
    rect = {
      x: canvas.clientWidth/2 + (rect.x - oldWidth/2)*scale,
      y: canvas.clientHeight/2 + (rect.y - oldHeight/2)*scale,
      width: rect.width*scale, height: rect.height*scale,
    };
    placeFrame(rect);
    position();
  }
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary || e.altKey || e.buttons !== 1) return;
    e.stopImmediatePropagation();
    if (request) return;
    reset();
    start = { ...point(e), id: e.pointerId };
    host.dataset.selecting = 'true';
    canvas.setPointerCapture(e.pointerId);
  }, { capture: true, signal });
  canvas.addEventListener('pointermove', draw, { signal });
  canvas.addEventListener('pointerup', e => {
    if (start?.id !== e.pointerId) return;
    draw(e);
    start = undefined;
    if (frame.hidden || !rect) {
      reset();
      const p = point(e);
      options.click?.(p.x, p.y);
      return;
    }
    const info = options.describe(rect);
    if (!info) return reset();
    snapshot = { context: { ...info.context, rect, viewport: [canvas.clientWidth, canvas.clientHeight] }, image: crop(canvas, rect) };
    proposal = info.proposal;
    propose.parentElement!.hidden = !proposal;
    thumbnail.src = snapshot.image;
    form.querySelector('strong')!.textContent = info.label;
    form.hidden = false;
    position();
    input.focus({ preventScroll: true });
  }, { signal });
  canvas.addEventListener('lostpointercapture', e => { if (start?.id === e.pointerId) reset(); }, { signal });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && (start || snapshot)) { e.stopImmediatePropagation(); reset(); canvas.focus(); }
  }, { signal, capture: true });
  form.querySelector('button')!.onclick = () => { reset(); canvas.focus(); };
  input.oninput = () => { send.disabled = !input.value.trim() || Boolean(request); };
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!send.disabled) form.requestSubmit(); }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (!snapshot || request || !input.value.trim()) return;
    const controller = request = new AbortController();
    const edit = propose.checked ? proposal : undefined;
    const context = edit ? { ...snapshot.context, patchTargets: edit.targets } : snapshot.context;
    propose.disabled = input.disabled = provider.disabled = send.disabled = true;
    reply.textContent = provider.selectedOptions[0]!.text + ' рассматривает область…';
    try {
      const result = await fetch('/api/studio/review', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...snapshot, context, provider: provider.value, comment: input.value.trim() }), signal: controller.signal });
      const data = await result.json();
      if (controller.signal.aborted) return;
      if (edit && result.ok && data.answer) {
        try {
          edit.preview(data.answer);
          reset();
        } catch (error) {
          reply.textContent = error instanceof Error ? error.message : 'Правка отклонена.';
        }
        return;
      }
      reply.textContent = result.ok && data.answer ? data.answer : data.error || 'Откройте Studio через локальный сервер Vite.';
    } catch {
      if (!controller.signal.aborted) reply.textContent = 'Нет связи с локальной Studio. Проверьте сервер и повторите отправку.';
    } finally {
      if (request === controller) { request = undefined; propose.disabled = input.disabled = provider.disabled = send.disabled = false; }
    }
  };
  const observer = new ResizeObserver(position);
  observer.observe(form);
  observer.observe(host);
  return { reset, reproject, dispose() { reset(); events.abort(); observer.disconnect(); form.remove(); frame.remove(); } };
}
