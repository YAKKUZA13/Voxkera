/** Locate a JSON Pointer's value in the actual draft, including escaped keys. */
export function pointerRange(text: string, pointer: string): [number, number] | undefined {
  try {
    JSON.parse(text);
    if (pointer === '' || pointer === '/') return [0, text.length];
    if (!pointer.startsWith('/')) return;
    const target = pointer.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    let cursor = 0, found: [number, number] | undefined;
    const space = () => { while (/\s/.test(text[cursor] ?? '') && cursor < text.length) cursor++; };
    const string = () => { const start = cursor++; while (cursor < text.length) { const c = text[cursor++]; if (c === '\\') cursor++; else if (c === '"') break; } return JSON.parse(text.slice(start, cursor)) as string; };
    function value(path: string[], depth: number) {
      if (depth > 128) throw new Error('Draft nesting limit');
      space(); const start = cursor, kind = text[cursor];
      if (kind === '{') {
        cursor++; space();
        while (text[cursor] !== '}') { space(); const key = string(); space(); cursor++; value([...path, key], depth + 1); space(); if (text[cursor] !== ',') break; cursor++; }
        cursor++;
      } else if (kind === '[') {
        cursor++; space(); let index = 0;
        while (text[cursor] !== ']') { value([...path, String(index++)], depth + 1); space(); if (text[cursor] !== ',') break; cursor++; }
        cursor++;
      } else if (kind === '"') string();
      else while (cursor < text.length && !/[\s,\]}]/.test(text[cursor]!)) cursor++;
      if (path.length === target.length && path.every((key, i) => key === target[i])) found = [start, cursor];
    }
    value([], 0); return found;
  } catch { return; }
}

export function showIssues(element: HTMLElement, issues: readonly { path: string; code: string; message: string }[], navigate: (path: string) => void) {
  element.replaceChildren();
  for (const issue of issues) {
    const row = document.createElement('span'), link = document.createElement('button');
    row.className = 'issue-row'; link.className = 'issue-pointer'; link.textContent = issue.path;
    link.type = 'button'; link.onclick = () => navigate(issue.path);
    row.append(link, document.createTextNode(` [${issue.code}]: ${issue.message}\n`)); element.append(row);
  }
}
