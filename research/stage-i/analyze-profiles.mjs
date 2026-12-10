import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const dir = process.argv[2] ?? 'artifacts/stage-i/profiles';
const read = name => JSON.parse(readFileSync(join(dir, name)));
const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const snapshot = name => JSON.parse(gunzipSync(readFileSync(join(dir, name))));

function heapGroups(data) {
  const { nodes, strings, snapshot: { meta } } = data;
  const size = meta.node_fields.length;
  const nameIndex = meta.node_fields.indexOf('name');
  const typeIndex = meta.node_fields.indexOf('type');
  const bytesIndex = meta.node_fields.indexOf('self_size');
  const detachedIndex = meta.node_fields.indexOf('detachedness');
  const types = meta.node_types[typeIndex];
  const groups = new Map();
  for (let i = 0; i < nodes.length; i += size) {
    const type = types[nodes[i + typeIndex]];
    const name = strings[nodes[i + nameIndex]];
    const group = type === 'string' || type === 'concatenated string' || type === 'sliced string'
      ? 'strings' : `${type}: ${name}`;
    const record = groups.get(group) ?? { count: 0, bytes: 0, detached: 0 };
    record.count++;
    record.bytes += nodes[i + bytesIndex];
    if (nodes[i + detachedIndex] === 2) record.detached++;
    groups.set(group, record);
  }
  return groups;
}

function growth(base, after) {
  const baselineGroups = heapGroups(base);
  return [...heapGroups(after)].map(([group, value]) => {
    const old = baselineGroups.get(group) ?? { count: 0, bytes: 0, detached: 0 };
    return { group, count: value.count - old.count, bytes: value.bytes - old.bytes, detached: value.detached - old.detached };
  }).sort((a, b) => b.bytes - a.bytes);
}

function largeArrayOrigins(data) {
  const { nodes, edges, strings, snapshot: { meta } } = data;
  const width = meta.node_fields.length, edgeWidth = meta.edge_fields.length;
  const field = name => meta.node_fields.indexOf(name);
  const edgeField = name => meta.edge_fields.indexOf(name);
  const named = node => strings[nodes[node + field('name')]];
  const largest = [];
  for (let node = 0; node < nodes.length; node += width) {
    const bytes = nodes[node + field('self_size')];
    if (bytes >= 100000 && named(node) === '(object elements)') largest.push({ node, bytes, inbound: [] });
  }
  largest.sort((a, b) => b.bytes - a.bytes);
  const selected = largest.slice(0, 20);
  let frontier = selected.map(item => ({ node: item.node, inbound: item.inbound }));
  const edgeTypes = meta.edge_types[edgeField('type')];
  for (let depth = 0; depth < 4 && frontier.length; depth++) {
    const targets = new Map();
    for (const target of frontier) {
      if (!targets.has(target.node)) targets.set(target.node, []);
      targets.get(target.node).push(target.inbound);
    }
    frontier = [];
    for (let node = 0, edge = 0; node < nodes.length; node += width) {
      const end = edge + nodes[node + field('edge_count')] * edgeWidth;
      for (; edge < end; edge += edgeWidth) {
        const lists = targets.get(edges[edge + edgeField('to_node')]);
        if (!lists) continue;
        const kind = edgeTypes[edges[edge + edgeField('type')]];
        if (kind === 'weak') continue;
        const key = edges[edge + edgeField('name_or_index')];
        for (const list of lists) {
          if (list.length >= 4) continue;
          const item = { owner: named(node), edge: kind === 'element' || kind === 'hidden' ? key : strings[key], inbound: [] };
          list.push(item);
          frontier.push({ node, inbound: item.inbound });
        }
      }
    }
  }
  return selected;
}

function shortestPaths(data, targetNames) {
  const { nodes, edges, strings, snapshot: { meta } } = data;
  const nodeSize = meta.node_fields.length, edgeSize = meta.edge_fields.length;
  const nameIndex = meta.node_fields.indexOf('name');
  const edgeCountIndex = meta.node_fields.indexOf('edge_count');
  const edgeKindIndex = meta.edge_fields.indexOf('type');
  const edgeNameIndex = meta.edge_fields.indexOf('name_or_index');
  const destinationIndex = meta.edge_fields.indexOf('to_node');
  const edgeKinds = meta.edge_types[edgeKindIndex];
  const count = nodes.length / nodeSize;
  const offsets = new Uint32Array(count + 1);
  for (let node = 0; node < count; node++) {
    offsets[node + 1] = offsets[node] + edgeSize * nodes[node * nodeSize + edgeCountIndex];
  }
  const queue = new Uint32Array(count);
  const predecessors = new Int32Array(count).fill(-1);
  const selected = new Int32Array(count).fill(-1);
  const names = new Set(targetNames);
  const hits = {};
  predecessors[0] = 0;
  let head = 0, length = 1;
  const nodeName = node => strings[nodes[node * nodeSize + nameIndex]];
  while (head < length && names.size) {
    const node = queue[head++];
    const name = nodeName(node);
    if (names.delete(name)) {
      const path = [];
      for (let current = node; current !== 0; current = predecessors[current]) {
        const edge = selected[current];
        const kind = edgeKinds[edges[edge + edgeKindIndex]];
        const label = edges[edge + edgeNameIndex];
        path.push({ node: nodeName(current), edge: kind === 'element' || kind === 'hidden' ? label : strings[label] });
      }
      hits[name] = path.reverse();
    }
    for (let edge = offsets[node]; edge < offsets[node + 1]; edge += edgeSize) {
      const kind = edgeKinds[edges[edge + edgeKindIndex]];
      if (kind === 'weak') continue;
      const to = edges[edge + destinationIndex] / nodeSize;
      if (predecessors[to] !== -1) continue;
      predecessors[to] = node;
      selected[to] = edge;
      queue[length++] = to;
    }
  }
  return hits;
}

const comparisons = {};
for (const label of ['before', 'after', 'current']) {
  const t = read(`${label}-startup.json`);
  const retained = read(`${label}-retention.json`);
  const profile = read(`${label}-startup-cpu.json`);
  const signature = new Map(profile.nodes.map(node => [node.id, node.callFrame]));
  const functions = new Map();
  profile.samples.forEach((id, i) => {
    const frame = signature.get(id);
    const name = frame.functionName || '[anonymous]';
    functions.set(name, (functions.get(name) ?? 0) + profile.timeDeltas[i] / 1000);
  });
  const after = snapshot(`${label}-atlas-after.heapsnapshot.gz`);
  const diff = growth(snapshot(`${label}-atlas-baseline.heapsnapshot.gz`), after);
  comparisons[label] = {
    first: median(t.map(row => row.first)), submitted: median(t.map(row => row.firstSubmitted)),
    readyAfterSubmit: median(t.map(row => row.first - row.firstSubmitted)),
    templatePreparation: t[0].templates.length ? median(t.map(row =>
      row.templates.reduce((sum, template) => sum + template.finished - template.started, 0))) : null,
    functions: [...functions].sort((a, b) => b[1] - a[1]).slice(0, 30),
    retained, heapShallowGrowth: diff.slice(0, 35),
    shortestStrongPaths: shortestPaths(after, ['Effect', 'Engine', 'Scene', 'WebGLRenderingContext', 'HTMLCanvasElement',
      'Detached HTMLCanvasElement', 'Detached DOM tree', 'system / JSArrayBufferData']),
  };
}
writeFileSync(join(dir, 'comparison.json'), JSON.stringify(comparisons, null, 2));
if (process.argv[3]) {
  const extra = process.argv[3];
  const load = name => JSON.parse(gunzipSync(readFileSync(join(extra, name))));
  const live = Object.fromEntries(['before', 'after', 'current'].map(label => {
    const warm = load(`${label}-atlas-warm.heapsnapshot.gz`);
    const active = load(`${label}-live-first.heapsnapshot.gz`);
    return [label, {
      liveGrowth: growth(warm, active).slice(0, 30),
      largeArrayOrigins: largeArrayOrigins(active),
      laterDisposedGrowth: growth(warm, load(`${label}-atlas-after.heapsnapshot.gz`)).slice(0, 30),
    }];
  }));
  writeFileSync(join(extra, 'comparison.json'), JSON.stringify(live, null, 2));
}
for (const [label, row] of Object.entries(comparisons)) console.log(label, row.first, row.submitted, row.readyAfterSubmit,
  row.templatePreparation, row.heapShallowGrowth.slice(0, 8));
