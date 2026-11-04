import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
export const probeFile = new URL('../../tests/ai-native/geometry/probes.json', import.meta.url);
export const geometryProbes = JSON.parse(fs.readFileSync(probeFile, 'utf8'));
const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export function geometryReference(probe) {
  let geometry = '';
  if (probe.candidate === 'tapered-sweep') {
    for (let i = 0; i < probe.knots.length - 1; i++) {
      const [ax, ay, , ar] = probe.knots[i], [bx, by, , br] = probe.knots[i + 1];
      const length = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / length, uy = (by - ay) / length, k = (ar - br) / length;
      if (Math.abs(k) < 1) {
        const q = Math.sqrt(1 - k * k), normals = [[ux * k - uy * q, uy * k + ux * q], [ux * k + uy * q, uy * k - ux * q]];
        const points = [[ax + ar * normals[0][0], ay + ar * normals[0][1]], [bx + br * normals[0][0], by + br * normals[0][1]], [bx + br * normals[1][0], by + br * normals[1][1]], [ax + ar * normals[1][0], ay + ar * normals[1][1]]];
        geometry += `<polygon points="${points.map(point => point.join(',')).join(' ')}"/>`;
      }
    }
    geometry += probe.knots.map(([x, y, , radius]) => `<circle cx="${x}" cy="${y}" r="${radius}"/>`).join('');
  } else geometry = `<polygon points="${probe.polygon.map(point => point.join(',')).join(' ')}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="520" viewBox="0 0 480 520"><rect width="480" height="520" fill="#202c35"/><text x="24" y="34" fill="#e5e9e7" font-family="sans-serif" font-size="20">${escape(probe.id)}</text><g transform="translate(240 265) scale(-11 -11)" fill="#c7ab75">${geometry}</g><text x="24" y="496" fill="#a9bbbd" font-family="sans-serif" font-size="12">Owned analytic front +Z reference; +X is image-left.</text></svg>\n`;
}
export function generatedGeometryReferences() { return Object.fromEntries(geometryProbes.probes.map(probe => [probe.id + '.svg', geometryReference(probe)])); }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv.includes('--write')) throw new Error('Use --write to regenerate owned geometry references');
  const directory = new URL('../../tests/ai-native/geometry/references/', import.meta.url); fs.mkdirSync(directory, { recursive: true });
  for (const [name, svg] of Object.entries(generatedGeometryReferences())) fs.writeFileSync(new URL(name, directory), svg);
}
