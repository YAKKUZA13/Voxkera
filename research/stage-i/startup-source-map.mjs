import { SourceMap } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [profilePath, dist, output] = process.argv.slice(2);
const profile = JSON.parse(readFileSync(profilePath));
const maps = new Map();
const nodes = new Map(profile.nodes.map(node => [node.id, node]));
const parent = new Map();
const sources = new Map();
const own = new Map(), inclusive = new Map();
for (const node of profile.nodes) {
  for (const id of node.children ?? []) parent.set(id, node.id);
  const { url, lineNumber, columnNumber } = node.callFrame;
  const filename = basename(url);
  const mapPath = join(dist, 'assets', filename + '.map');
  if (!maps.has(filename)) maps.set(filename, existsSync(mapPath) ?
    new SourceMap(JSON.parse(readFileSync(mapPath))) : null);
  const module = maps.get(filename)?.findEntry(lineNumber, columnNumber)?.originalSource;
  if (module) {
    const path = module.replaceAll('\\', '/').replace(/^(\.\.\/)+/, '');
    sources.set(node.id, path);
  }
}
let total = 0, mapped = 0;
const bump = (values, name, weight) => values.set(name, (values.get(name) ?? 0) + weight);
profile.samples.forEach((id, i) => {
  const weight = profile.timeDeltas[i] / 1000;
  total += weight;
  if (sources.has(id)) {
    mapped += weight;
    bump(own, sources.get(id), weight);
  } else bump(own, nodes.get(id).callFrame.functionName || '[anonymous]', weight);
  const stack = new Set();
  for (let cursor = id; cursor !== undefined; cursor = parent.get(cursor)) {
    if (sources.has(cursor)) stack.add(sources.get(cursor));
  }
  for (const name of stack) bump(inclusive, name, weight);
});
const sort = values => [...values].sort((a, b) => b[1] - a[1]);
const result = { total, mapped, own: sort(own), inclusive: sort(inclusive) };
writeFileSync(output, JSON.stringify(result, null, 2));
console.log({ total, mapped, own: result.own.slice(0, 7), inclusive: result.inclusive.slice(0, 8) });
