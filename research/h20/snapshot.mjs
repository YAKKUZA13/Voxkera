import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';

// V8 emits a fixed top-level section order. Read the arrays in bounded chunks
// so the JSON file can exceed V8's maximum JS string length.
export async function readSnapshot(path) {
  const source = createReadStream(path, { encoding: 'utf8', highWaterMark: 1 << 20 });
  const input = source[Symbol.asyncIterator]();
  let buffer = '';
  async function more() {
    const chunk = await input.next();
    assert.ok(!chunk.done, `Truncated V8 snapshot: ${path}`);
    buffer += chunk.value;
  }
  async function section(name, saveHeader = false) {
    const indicator = new RegExp(`"${name}"\\s*:\\s*\\[`, 'u');
    for (;;) {
      const match = indicator.exec(buffer);
      if (match) {
        const preceding = saveHeader ? buffer.slice(0, match.index) : null;
        buffer = buffer.slice(match.index + match[0].length);
        return preceding;
      }
      if (!saveHeader) buffer = buffer.slice(-128);
      await more();
    }
  }
  async function numbers(length) {
    const output = new Uint32Array(length);
    let rest = 0;
    for (;;) {
      const end = buffer.indexOf(']');
      const cut = end >= 0 ? end : buffer.lastIndexOf(',');
      if (cut < 0) {
        await more();
        continue;
      }
      const values = JSON.parse(`[${buffer.slice(0, cut)}]`);
      assert.ok(rest + values.length <= length);
      for (let i = 0; i < values.length; i++) {
        const entry = values[i];
        assert.ok(entry === (entry >>> 0), 'Snapshot numeric entry exceeds uint32');
        output[rest + i] = entry;
      }
      rest += values.length;
      buffer = buffer.slice(cut + 1);
      if (end >= 0) {
        assert.equal(rest, length);
        return output;
      }
      await more();
    }
  }
  async function strings() {
    const output = [];
    for (;;) {
      let quoted = false;
      let end = false;
      let cut = -1;
      for (let i = 0; i < buffer.length; i++) {
        const character = buffer[i];
        if (quoted && character === '\\') i++;
        else if (character === '"') quoted = !quoted;
        else if (!quoted && character === ',') cut = i;
        else if (!quoted && character === ']') {
          cut = i;
          end = true;
          break;
        }
      }
      if (cut >= 0) {
        for (const value of JSON.parse(`[${buffer.slice(0, cut)}]`)) output.push(value);
        buffer = buffer.slice(cut + 1);
        if (end) return output;
      }
      await more();
    }
  }
  try {
    const header = await section('nodes', true);
    const { snapshot } = JSON.parse(`${header}"nodes":[]}`);
    const nodes = await numbers(snapshot.node_count * snapshot.meta.node_fields.length);
    await section('edges');
    const edges = await numbers(snapshot.edge_count * snapshot.meta.edge_fields.length);
    await section('strings');
    return { snapshot, nodes, edges, strings: await strings() };
  } finally { source.destroy(); }
}
