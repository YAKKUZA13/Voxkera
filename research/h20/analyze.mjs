import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { readSnapshot } from './snapshot.mjs';

const contextNames = new Set(['strAddr', 'addrStr', 'written', 'shapes', 'copies', 'cells']);
const stringTypes = new Set(['string', 'concatenated string', 'sliced string']);

function parse(snapshot) {
  const { nodes, edges, strings } = snapshot;
  const { meta, node_count: n, edge_count: m } = snapshot.snapshot;
  const nw = meta.node_fields.length;
  const ew = meta.edge_fields.length;
  const field = name => {
    const position = meta.node_fields.indexOf(name);
    assert.ok(position >= 0, name);
    return v => nodes[v * nw + position];
  };
  const typeIndex = field('type');
  const nameIndex = field('name');
  const type = v => meta.node_types[0][typeIndex(v)];
  const name = v => strings[nameIndex(v)];
  const id = field('id');
  const size = field('self_size');
  const count = field('edge_count');
  const edgeTypeAt = meta.edge_fields.indexOf('type');
  const edgeNameAt = meta.edge_fields.indexOf('name_or_index');
  const edgeToAt = meta.edge_fields.indexOf('to_node');
  assert.ok(Math.min(edgeTypeAt, edgeNameAt, edgeToAt) >= 0);
  assert.ok(n > 0 && nodes.length === n * nw && edges.length === m * ew);
  assert.equal(type(0), 'synthetic');
  const edgeTypes = meta.edge_types[0];
  const edgeType = e => edgeTypes[edges[e * ew + edgeTypeAt]];
  const edgeName = e => {
    const value = edges[e * ew + edgeNameAt];
    return ['element', 'hidden'].includes(edgeType(e)) ? String(value) : strings[value];
  };
  const to = e => edges[e * ew + edgeToAt] / nw;
  const strong = e => {
    const kind = edgeType(e);
    return kind !== 'weak' && kind !== 'shortcut';
  };
  const offsets = new Uint32Array(n + 1);
  const predecessors = new Int32Array(n).fill(-1);
  const predecessorNext = new Int32Array(m);
  const from = new Uint32Array(m);
  for (let v = 0; v < n; v++) {
    offsets[v + 1] = offsets[v] + count(v);
    for (let e = offsets[v]; e < offsets[v + 1]; e++) {
      from[e] = v;
      if (!strong(e)) continue;
      const child = to(e);
      assert.ok(Number.isInteger(child) && child >= 0 && child < n);
      predecessorNext[e] = predecessors[child];
      predecessors[child] = e;
    }
  }
  assert.equal(offsets[n], m);
  return { n, m, type, name, id, size, offsets, from, to, edgeType, edgeName, strong, predecessors, predecessorNext };
}

// Lengauer–Tarjan on the strong-edge graph. DFS index 0 is the undefined sentinel.
function dominators(graph) {
  const { n, offsets, to, strong, predecessors, predecessorNext, from, size } = graph;
  const index = new Uint32Array(n);
  const vertex = new Uint32Array(n + 1);
  const parent = new Uint32Array(n + 1);
  const cursor = new Uint32Array(n + 1);
  let length = 1;
  let frame = 1;
  index[0] = 1;
  while (frame) {
    const v = vertex[frame];
    if (cursor[frame] >= offsets[v + 1]) {
      frame = parent[frame];
      continue;
    }
    const edge = cursor[frame]++;
    const child = to(edge);
    if (!strong(edge) || index[child]) continue;
    index[child] = ++length;
    vertex[length] = child;
    parent[length] = frame;
    cursor[length] = offsets[child];
    frame = length;
  }
  const semi = new Uint32Array(length + 1);
  const label = new Uint32Array(length + 1);
  const ancestor = new Uint32Array(length + 1);
  const parentDom = new Uint32Array(length + 1);
  const bucket = new Uint32Array(length + 1);
  const next = new Uint32Array(length + 1);
  const compression = new Uint32Array(length + 1);
  for (let i = 1; i <= length; i++) semi[i] = label[i] = i;

  function evaluate(v) {
    let depth = 0;
    for (let i = v; ancestor[ancestor[i]]; i = ancestor[i]) compression[depth++] = i;
    while (depth) {
      const i = compression[--depth];
      const a = ancestor[i];
      if (semi[label[a]] < semi[label[i]]) label[i] = label[a];
      ancestor[i] = ancestor[a];
    }
    return label[v];
  }

  for (let w = length; w > 1; w--) {
    for (let e = predecessors[vertex[w]]; e !== -1; e = predecessorNext[e]) {
      const v = index[from[e]];
      if (v) semi[w] = Math.min(semi[w], semi[evaluate(v)]);
    }
    next[w] = bucket[semi[w]];
    bucket[semi[w]] = w;
    const p = parent[w];
    ancestor[w] = p;
    for (let v = bucket[p]; v; v = next[v]) {
      const u = evaluate(v);
      parentDom[v] = semi[u] < semi[v] ? u : p;
    }
    bucket[p] = 0;
  }
  const immediate = new Int32Array(n).fill(-1);
  const retained = new Float64Array(n);
  for (let w = 2; w <= length; w++) {
    if (parentDom[w] !== semi[w]) parentDom[w] = parentDom[parentDom[w]];
    assert.ok(parentDom[w] > 0 && parentDom[w] < w);
    immediate[vertex[w]] = vertex[parentDom[w]];
  }
  for (let w = length; w > 0; w--) {
    const v = vertex[w];
    retained[v] += size(v);
    if (w !== 1) retained[immediate[v]] += retained[v];
  }
  return { retained, immediate, reachable: index, length };
}

export function analyze(snapshot, treePath = null) {
  const graph = parse(snapshot);
  const { n, m, offsets, type, name, id, size, from, to, edgeType, edgeName, strong } = graph;
  const { immediate, retained, reachable, length } = dominators(graph);
  const rootEdge = new Int32Array(n).fill(-1);
  const queue = new Uint32Array(length);
  rootEdge[0] = -2;
  let tail = 1;
  for (let i = 0; i < tail; i++) {
    const v = queue[i];
    for (let e = offsets[v]; e < offsets[v + 1]; e++) {
      const child = to(e);
      if (!strong(e) || rootEdge[child] !== -1) continue;
      rootEdge[child] = e;
      queue[tail++] = child;
    }
  }
  assert.equal(tail, length);

  const label = v => ({ id: id(v), type: type(v), name: name(v).slice(0, 130),
    shallowBytes: size(v), retainedBytes: retained[v] });
  const edgeLabel = e => ({ type: edgeType(e), name: edgeName(e), target: label(to(e)) });
  function path(v) {
    const steps = [];
    for (let e = rootEdge[v]; e >= 0; e = rootEdge[from[e]]) steps.push(edgeLabel(e));
    return steps.reverse();
  }
  function namedEdge(v, kind, key) {
    for (let e = offsets[v]; e < offsets[v + 1]; e++) {
      if (edgeType(e) === kind && edgeName(e) === key) return e;
    }
    return -1;
  }
  function textPrefix(v, limit, depth = 0) {
    if (depth > 20 || limit <= 0) return '';
    if (type(v) !== 'concatenated string') return name(v).slice(0, limit);
    const first = namedEdge(v, 'internal', 'first');
    const second = namedEdge(v, 'internal', 'second');
    if (first === -1 || second === -1) return '';
    const left = textPrefix(to(first), limit, depth + 1);
    return left + textPrefix(to(second), limit - left.length, depth + 1);
  }

  const marker = /^h20:(?:[0-9]{10}|r{10})|^(?:entry|позиция)--?\d/u;
  const markers = new Uint8Array(n);
  const byType = {};
  const allByType = {};
  const byConstructor = new Map();
  const top = [];
  let markerCount = 0;
  let markerShallowBytes = 0;
  let markerFirst = null;
  let shallow = 0;
  let sabBackingBytes = 0;
  const boundMaps = [];
  for (let v = 0; v < n; v++) {
    const kind = type(v);
    const bytes = size(v);
    const all = allByType[kind] ??= { count: 0, shallowBytes: 0 };
    all.count++;
    all.shallowBytes += bytes;
    if (!reachable[v]) continue;
    shallow += bytes;
    const group = byType[kind] ??= { count: 0, shallowBytes: 0 };
    group.count++;
    group.shallowBytes += bytes;
    if (kind === 'native' && name(v) === 'SharedArrayBuffer') {
      const backing = namedEdge(v, 'internal', 'backing_store');
      if (backing >= 0 && name(to(backing)) === 'system / JSArrayBufferData') sabBackingBytes += size(to(backing));
    }
    if ((kind === 'object' || kind === 'array') && name(v)) {
      const constructor = name(v).startsWith('system / Context') ? 'system / Context' : name(v);
      const aggregate = byConstructor.get(constructor) ?? { count: 0, shallowBytes: 0 };
      aggregate.count++;
      aggregate.shallowBytes += bytes;
      byConstructor.set(constructor, aggregate);
    }
    if (stringTypes.has(kind) && marker.test(textPrefix(v, 20))) {
      markers[v] = 1;
      markerCount++;
      markerShallowBytes += bytes;
      markerFirst ??= v;
    }
    if (v && (top.length < 20 || top.at(-1).retainedBytes < retained[v])) {
      top.push({ v, retainedBytes: retained[v] });
      top.sort((a, b) => b.retainedBytes - a.retainedBytes);
      if (top.length > 20) top.pop();
    }
    if (kind === 'object' && name(v).startsWith('system / Context')) {
      for (let e = offsets[v]; e < offsets[v + 1]; e++) {
        if (edgeType(e) === 'context' && contextNames.has(edgeName(e)) && name(to(e)) === 'Map') {
          boundMaps.push({ context: v, binding: e, map: to(e) });
        }
      }
    }
  }
  assert.equal(retained[0], shallow);

  const maps = {};
  const visited = new Uint32Array(n);
  let mapNumber = 0;
  for (const { context, binding, map } of boundMaps) {
    const table = namedEdge(map, 'internal', 'table');
    const target = table < 0 ? null : to(table);
    mapNumber++;
    let distinct = 0;
    let bytes = 0;
    let count = 0;
    let direct = 0;
    let tuples = 0;
    let example;
    function markerFound(v) {
      if (visited[v] === mapNumber) return;
      visited[v] = mapNumber;
      distinct++;
      bytes += size(v);
    }
    if (target !== null) {
      for (let e = offsets[target]; e < offsets[target + 1]; e++) {
        if (!strong(e)) continue;
        const child = to(e);
        if (edgeName(e) !== 'map') count++;
        if (markers[child]) {
          direct++;
          markerFound(child);
          example ??= [e];
        } else if (type(child) === 'object' && name(child) === 'Array') {
          const element = namedEdge(child, 'element', '0');
          if (element >= 0 && markers[to(element)]) {
            tuples++;
            markerFound(to(element));
            example ??= [e, element];
          }
        }
      }
    }
    (maps[edgeName(binding)] ??= []).push({ ...label(map), table: target === null ? null : label(target),
      tableValueEdges: count, directMarkerEdges: direct, tupleMarkerEdges: tuples,
      distinctMarkerNodes: distinct, markerShallowBytes: bytes,
      retainingPath: [...path(context), edgeLabel(binding), ...(table < 0 ? [] : [edgeLabel(table)]),
        ...(example ?? []).map(edgeLabel)] });
  }
  const output = {
    nodes: n, edges: m, reachableNodes: length, reachableShallowBytes: retained[0], sabBackingBytes, byType, allByType,
    byConstructor: Object.fromEntries([...byConstructor].sort(([a], [b]) => a.localeCompare(b))),
    markerStrings: { count: markerCount, shallowBytes: markerShallowBytes,
      examplePath: markerFirst === null ? null : path(markerFirst) },
    maps,
    largestDominators: top.map(({ v }) => ({ ...label(v), immediate: label(immediate[v]), path: path(v) })),
  };
  if (treePath) {
    const tree = Buffer.allocUnsafe(length * 24);
    for (let row = 0; row < length; row++) {
      const v = queue[row];
      tree.writeDoubleLE(id(v), row * 24);
      tree.writeDoubleLE(v === 0 ? -1 : id(immediate[v]), row * 24 + 8);
      tree.writeDoubleLE(retained[v], row * 24 + 16);
    }
    return writeFile(treePath, gzipSync(tree)).then(() => output);
  }
  return output;
}

async function audit(folder, output, trees) {
  const rows = (await readFile(join(folder, 'samples.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const environment = JSON.parse(await readFile(join(folder, 'environment.json'), 'utf8'));
  const snapshotFiles = (await readdir(folder)).filter(name => name.endsWith('.heapsnapshot'));
  const captures = rows.filter(row => row.phase === 'snapshot');
  const names = new Set(captures.map(row => row.file));
  const observation = await readFile(join(folder, 'terminal-observation.json'), 'utf8')
    .then(JSON.parse, error => { if (error.code !== 'ENOENT') throw error; return null; });
  const rejected = [];
  for (const name of snapshotFiles.filter(file => !names.has(file))) {
    const failure = rows.find(row => row.phase === 'snapshot-failed' && row.file === name);
    const terminalError = rows.at(-1)?.phase === 'error' && rows.at(-1);
    const bytes = (await stat(join(folder, name))).size;
    // The first hourly runner recorded its terminal failure without a separate
    // snapshot-failed event. The checkpoint had already produced its GC counters.
    const observedExit = observation?.run === basename(folder) && observation.endSnapshotBytes === bytes &&
      observation.sourcePhase === 'after-forced-gc' && observation.renderers.some(renderer => !renderer.running);
    const legacy = name === 'worker-gc.heapsnapshot' && bytes === 0 && (terminalError || observedExit) &&
      rows.some(row => row.phase === 'after-forced-gc' && row.elapsedMs >= environment.seconds * 1000);
    assert.ok(failure || legacy, `Unmatched heap snapshot: ${name}`);
    rejected.push({ file: name, bytes, message: (failure || terminalError)?.message ??
      'Renderer exited during heap snapshot. The stalled collector was stopped after checking the empty file.',
    ...(observedExit ? { observation } : {}) });
  }
  assert.ok(captures.every(row => snapshotFiles.includes(row.file)), 'Missing recorded heap snapshot');
  const reports = [];
  for (const capture of captures) {
    assert.equal(capture.targetType, 'worker');
    const path = join(folder, capture.file);
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(path)) {
      hash.update(chunk);
      bytes += chunk.length;
    }
    assert.equal(hash.digest('hex'), capture.sha256);
    assert.equal(bytes, capture.bytes);
    const snapshot = await readSnapshot(path);
    const treePath = trees ? join(dirname(output), `worker-${capture.checkpoint}.dominator-tree.gz`) : null;
    const summary = await analyze(snapshot, treePath);
    const map = summary.maps.strAddr?.[0];
    console.log(`${relative(process.cwd(), path)}: ${summary.reachableNodes} nodes, strAddr ${map?.distinctMarkerNodes ?? 0} markers`);
    reports.push({ capture, summary });
  }
  const completion = rows.find(row => row.phase === 'done') ?? null;
  const report = { environment, completion, memory: rows.filter(row => row.workers), snapshots: reports, rejected };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
}

if (process.argv[1]?.endsWith('analyze.mjs')) {
  const [folder, output = join(folder, 'analysis.json'), trees] = process.argv.slice(2);
  await mkdir(dirname(output), { recursive: true });
  await audit(folder, output, trees === '--trees');
}
