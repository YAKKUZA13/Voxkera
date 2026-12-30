import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodePng } from '../../../scripts/png-visual-gate.cjs';
import { audit, hash } from './audit.mjs';

const [input, output] = process.argv.slice(2);
assert(input && output, 'Usage: node research/geometry/queen/review.mjs GAME_DIR NEW_DIR');
const views = {
  front: 'Фронт',
  side: 'Профиль',
  quarter: 'Три четверти',
  windup: 'Замах',
  impact: 'Удар',
};
const report = await audit(5);
const entries = Object.entries(report.results);
const frames = entries.map(([name, r], index) => {
  const dir = resolve(input, String(index + 1));
  const { ok, sha256, metrics, shapes, preview, combat, browser } = JSON.parse(
    readFileSync(join(dir, 'report.json'), 'utf8'),
  );
  assert(ok && sha256 === r.sha256 && shapes === r.shapes, name);
  assert.deepEqual(metrics, r.metrics);
  assert.equal(combat.seed, 42);
  assert.equal(combat.role, 'frost-warden');
  assert.equal(combat.clip, 'boss-slam');
  assert(combat.poseDelta > 0);
  assert.deepEqual(
    combat.damage.map((d) => [d.tick, d.sourceId, d.targetId, d.amount > 0]),
    [
      [20, 'player', 'boss', true],
      [96, 'boss', 'player', true],
    ],
  );
  assert.deepEqual(combat.remaining, { instances: 0, meshes: 0, materials: 0, nodes: 0 });
  const game = { browser, preview, combat };
  if (index) assert.deepEqual(game, report.game);
  else report.game = game;
  r.images = {};
  return Object.fromEntries(
    Object.keys(views).map((view) => {
      const png = readFileSync(join(dir, view + '.png'));
      r.images[view] = { sha256: hash(png) };
      return [view, png];
    }),
  );
});
const regions = {};
for (const view of Object.keys(views)) {
  const { width, height, channels, pixels } = decodePng(frames[0][view]);
  let x0 = width,
    y0 = height,
    x1 = 0,
    y1 = 0;
  for (let i = 1; i < frames.length; i++) {
    const other = decodePng(frames[i][view]);
    assert.deepEqual([width, height, channels], [other.width, other.height, other.channels]);
    let changed = 0;
    for (let j = 0; j < pixels.length; j += channels) {
      if (
        pixels[j] === other.pixels[j] &&
        pixels[j + 1] === other.pixels[j + 1] &&
        pixels[j + 2] === other.pixels[j + 2]
      )
        continue;
      const x = (j / channels) % width,
        y = Math.floor(j / channels / width);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
      changed++;
    }
    assert(changed > 0, view + ' missing change');
    entries[i][1].images[view].changedRgbPixels = changed;
  }
  regions[view] = { width, height, bounds: [x0, y0, x1, y1] };
}
report.regions = regions;
mkdirSync(output);
writeFileSync(join(output, 'verified.json'), JSON.stringify(report, null, 2) + '\n', {
  flag: 'wx',
});
// One common crop per view encloses all changed pixels, even for the control.
const panels = Object.entries(views)
  .map(([view, label], i) => {
    const {
      width,
      height,
      bounds: [a, b, c, d],
    } = regions[view];
    const size = Math.max(116, c - a + 50, d - b + 50);
    const left = Math.max(0, Math.min(width - size, (a + c - size) / 2)),
      top = Math.max(0, Math.min(height - size, (b + d - size) / 2));
    const max = Math.max(...entries.slice(1).map(([, r]) => r.images[view].changedRgbPixels));
    const items = frames
      .map((row, j) => {
        const n = entries[j][1].images[view].changedRgbPixels;
        return `<section><div class="crop" style="--w:${(100 * width) / size}%;--x:${(-100 * left) / size}%;--y:${(-100 * top) / size}%"><img alt="${label}" src="data:image/png;base64,${row[view].toString('base64')}"></div>
 <strong>${['Оригинал', 'Серп', 'Крюк'][j]}</strong>
 <small>${n ? n + ' пикс.' : 'Эталон'}</small>
 <div class="bar"><i style="width:${(100 * (n ?? 0)) / max}%"></i></div></section>`;
      })
      .join('');
    return `<article ${i ? 'hidden' : ''}>${items}</article>`;
  })
  .join('');
const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Коса Королевы · GK-01B</title>
<style>
body{margin:0;color:var(--foreground,inherit);font:14px/1.45 var(--font-sans,system-ui);color-scheme:light dark}
nav,article:not([hidden]){display:flex;gap:8px}nav{flex-wrap:wrap;margin-bottom:12px}section{flex:1;min-width:0}
button{font:inherit;color:inherit;cursor:pointer;border:1px solid var(--border,#858585);border-radius:var(--radius,7px);padding:5px 8px;background:transparent}
button[aria-pressed=true]{background:var(--foreground,#474e60);color:var(--background,white)}
.crop{overflow:hidden;position:relative;aspect-ratio:1;border-radius:var(--radius,7px)}
img{display:block;width:var(--w);position:absolute;left:var(--x);top:var(--y);image-rendering:pixelated}
.full img{width:100%;position:static;image-rendering:auto}.full .crop{aspect-ratio:auto}
strong,small{display:block;margin-top:4px}small,footer{font-size:13px;color:var(--muted-foreground,inherit)}
.bar{margin-top:6px;background:var(--border,#8883);border-radius:4px}.bar i{display:block;height:5px;background:var(--chart-2,#429891);border-radius:4px}
section:last-child i{background:var(--chart-1,#cf8652)}footer{margin-top:10px}
</style><nav>${Object.values(views)
  .map((v, i) => `<button aria-pressed="${i === 0}">${v}</button>`)
  .join('')}<button aria-pressed="false" id="zoom">Весь кадр</button></nav>
${panels}<footer>Изменённые пиксели относительно оригинала по всему кадру. Шкала общая для двух вариантов в выбранном ракурсе.</footer>
<script>
const btns=document.querySelectorAll('nav button:not(#zoom)');
btns.forEach((b,i)=>b.onclick=()=>{
 btns.forEach((v,j)=>v.setAttribute('aria-pressed',i===j));
 document.querySelectorAll('article').forEach((v,j)=>v.hidden=i!==j);
});
const zoom=document.getElementById('zoom');
zoom.onclick=()=>zoom.setAttribute('aria-pressed',document.body.classList.toggle('full'));
</script></html>`;
writeFileSync(join(output, 'compare.html'), html, { flag: 'wx' });
console.log('PASS', output);
