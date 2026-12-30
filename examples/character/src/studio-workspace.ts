type Tool = 'model' | 'animate' | 'reference' | 'review' | 'source';
const titles: Record<Tool, string> = { model: 'Model', animate: 'Animate', reference: 'Reference', review: 'Review', source: 'Source' };

/** Fixed navigation around existing source-backed controls. Moving nodes keeps their handlers/state. */
export function createStudioWorkspace(inspector: HTMLElement) {
  const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const move = (host: HTMLElement, ...selectors: string[]) => selectors.forEach(selector => host.append(get(selector)));
  const make = (tag: string, className: string, parent: HTMLElement) => {
    const node = document.createElement(tag); node.className = className; parent.append(node); return node;
  };
  const actionBar = get('#workspace-actions');
  move(actionBar, '.history-controls', '#recipe-import-action', '#character-export');
  actionBar.querySelector('#character-undo')!.setAttribute('title', 'Undo (Ctrl+Z)');
  actionBar.querySelector('#character-redo')!.setAttribute('title', 'Redo (Ctrl+Shift+Z)');
  move(get('#viewport-tools'), '#view-controls'); move(get('#workspace-transport'), '#transport-controls');
  get('#content').prepend(get('#workspace-library'));
  const notice = document.createElement('div'); notice.className = 'editor-notice';
  move(notice, '#editor-status', '#editor-errors', '#character-validation');
  const pages = new Map<Tool, HTMLElement>();
  const panelHeader = document.createElement('header'); panelHeader.className = 'tool-heading';
  panelHeader.innerHTML = '<div><span class="eyebrow">EDIT WORKSPACE</span><h2 id="workspace-tool-title">Model</h2></div><button id="workspace-close-tool" aria-label="Close tool panel">×</button>';
  inspector.prepend(panelHeader);
  for (const tool of Object.keys(titles) as Tool[]) {
    const page = make('section', 'tool-panel', inspector); page.dataset.tool = tool; page.id = `tool-panel-${tool}`;
    pages.set(tool, page);
  }
  move(pages.get('model')!, '.inspector-heading', '#editor-fields');
  const equipmentPage = make('section', '', get('#editor-fields')); equipmentPage.dataset.page = 'model-equipment';
  const socketSelector = make('div', 'socket-selector', get('#editor-fields'));
  move(socketSelector, 'label[for="character-socket"]', '#character-socket');
  get('#editor-fields').prepend(socketSelector);
  move(equipmentPage, '#socket-tools');
  move(get('[data-page="model-transform"]'), '#explode-tools');
  move(pages.get('animate')!, '#animation-inspector');
  move(pages.get('reference')!, '#reference-review');
  move(pages.get('review')!, '#review-project');
  const source = pages.get('source')!;
  for (const [id, selector] of [['source-json', '#source-json-pane'], ['source-geometry', '#geometry-panel'], ['source-changes', '#source-comparison'], ['source-agent', '#agent-edits'], ['source-chat', '#source-chat-pane'], ['source-selection', '#source-inspect-pane']]) {
    const sub = make('section', 'source-page', source); sub.dataset.page = id; move(sub, selector);
  }
  inspector.append(notice);
  for (const id of ['animation-editor', 'project-panel']) { const details = get(`#${id}`) as HTMLDetailsElement; details.open = true; details.classList.add('tool-details'); }
  const chosen: Partial<Record<Tool, string>> = {};
  const subnavs = new Map<Tool, HTMLElement>();
  let active: Tool = 'model';
  const groups: Partial<Record<Tool, [string, string][]>> = {
    model: [['model-transform', 'Joint'], ['model-shape', 'Shape'], ['model-color', 'Color'], ['model-parts', 'Parts'], ['model-socket', 'Points'], ['model-equipment', 'Equip']],
    animate: [['animate-clip', 'Clips'], ['animate-track', 'Tracks'], ['animate-key', 'Keys'], ['animate-event', 'Events']],
    review: [['review-notes', 'Notes'], ['review-features', 'Features'], ['review-issues', 'Issues'], ['review-evidence', 'Captures'], ['review-decision', 'Decision']],
    source: [['source-json', 'JSON'], ['source-geometry', 'Geometry'], ['source-changes', 'Changes'], ['source-agent', 'Agent'], ['source-chat', 'Chat'], ['source-selection', 'Selection']],
  };
  function button(label: string, host: HTMLElement, click: () => void) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = click; host.append(b); return b;
  }
  const rail = get('#workspace-tools');
  for (const [index, tool] of (Object.keys(titles) as Tool[]).entries()) {
    const b = button(titles[tool], rail, () => open(tool)); b.dataset.openTool = tool;
    b.title = `${titles[tool]} (${index + 1})`; b.setAttribute('aria-controls', `tool-panel-${tool}`);
    const glyph = document.createElement('span'); glyph.className = 'tool-glyph'; glyph.ariaHidden = 'true';
    glyph.textContent = ({ model: '◈', animate: '▷', reference: '▧', review: '☑', source: '{ }' })[tool]; b.prepend(glyph);
  }
  for (const tool of Object.keys(groups) as Tool[]) {
    const nav = document.createElement('nav'); nav.className = 'tool-subnav'; nav.setAttribute('aria-label', `${titles[tool]} tools`); pages.get(tool)!.prepend(nav); subnavs.set(tool, nav);
    for (const [id, label] of groups[tool]!) {
      const b = button(label, nav, () => open(tool, id)); b.dataset.openPage = id; b.setAttribute('aria-controls', `page-${id}`);
      const page = get(`[data-page="${id}"]`); page.id = `page-${id}`;
    }
    chosen[tool] = groups[tool]![0]![0];
  }
  function open(tool: Tool, page = chosen[tool]) {
    active = tool; document.body.dataset.tool = tool; document.body.dataset.toolOpen = 'true';
    if (page) chosen[tool] = page;
    get('#workspace-tool-title').textContent = titles[tool];
    for (const [id, node] of pages) node.hidden = id !== tool;
    rail.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.openTool === tool)));
    for (const [owner, nav] of subnavs) {
      nav.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.openPage === chosen[owner])));
      pages.get(owner)!.querySelectorAll<HTMLElement>('[data-page]').forEach(p => { p.hidden = p.dataset.page !== chosen[owner]; });
    }
    get('.animation-track-picker').hidden = chosen.animate === 'animate-clip' || chosen.animate === 'animate-event';
    socketSelector.hidden = chosen.model !== 'model-socket' && chosen.model !== 'model-equipment';
    pages.get(tool)!.scrollTop = 0;
  }
  const libraryButton = get('#workspace-library-toggle');
  libraryButton.onclick = () => { const show = document.body.dataset.libraryOpen !== 'true'; document.body.dataset.libraryOpen = String(show); libraryButton.setAttribute('aria-expanded', String(show)); };
  get('#workspace-close-tool').onclick = () => { document.body.dataset.toolOpen = 'false'; };
  const shortcuts = (event: KeyboardEvent) => {
    if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]')) return;
    if (!event.ctrlKey && !event.metaKey && !event.altKey && /^[1-5]$/.test(event.key)) { event.preventDefault(); open((Object.keys(titles) as Tool[])[Number(event.key) - 1]!); }
    if (event.key === 'Escape') { document.body.dataset.toolOpen = 'false'; document.body.dataset.libraryOpen = 'false'; libraryButton.setAttribute('aria-expanded', 'false'); }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'f') { event.preventDefault(); get('#character-frame').click(); }
  };
  document.addEventListener('keydown', shortcuts); open('model');
  if (matchMedia('(max-width:700px)').matches) document.body.dataset.toolOpen = 'false';
  return { open, active: () => active, dispose() {
    document.removeEventListener('keydown', shortcuts);
    for (const selector of ['#workspace-actions', '#workspace-tools', '#viewport-tools', '#workspace-transport']) get(selector).replaceChildren();
    delete document.body.dataset.tool; delete document.body.dataset.toolOpen; delete document.body.dataset.libraryOpen;
  } };
}
