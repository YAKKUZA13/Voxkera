// Read real game reports and PNGs, without a browser or a renderer.
import assert from 'node:assert/strict';
import { createHash, randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from '../../../../png-visual-gate.cjs';

const root = process.argv[2];
const read = (path) => readFileSync(join(root, path));
const json = (path) => JSON.parse(read(path));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifest = json('manifest.json');
assert.equal(manifest.length, 16);
const views = ['front', 'quarter', 'side', 'back', 'arena', 'impact'];
const results = [];
const pairs = [];
// Studio rectangles [left, top, right, bottom], in pixels, on the same cameras.
const regions = {
  5: {
    silhouette: [170, 60, 470, 150],
    surface: [320, 305, 375, 360],
    ornament: [285, 415, 355, 451],
    materials: [260, 220, 380, 322],
  },
  6: {
    silhouette: [245, 185, 455, 236],
    surface: [325, 264, 401, 358],
    ornament: [275, 413, 425, 477],
    materials: [275, 100, 430, 218],
  },
};
function diff(a, b, rect) {
  const { width, height, channels } = a;
  assert.equal(b.width, width);
  assert.equal(b.height, height);
  assert.equal(b.channels, channels);
  const [x0, y0, x1, y1] = rect ?? [0, 0, width, height];
  let count = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * channels;
      if ([0, 1, 2].some((c) => Math.abs(a.pixels[i + c] - b.pixels[i + c]) >= 12)) count++;
    }
  return count;
}

// Fixed lattice probes from the pre-capture protocol. The bounding boxes
// in these V1 recipes cover occupied voxels exactly.
function probes(boss, recipe) {
  const values = [-1, 1].map((sign) => {
    const xs = new Set();
    let peak = -Infinity;
    for (const { shapes } of recipe.parts)
      for (const { min, max } of shapes) {
        if (min[1] <= 139 && max[1] >= 139)
          for (let x = min[0]; x <= max[0]; x++) if (x * sign > 0) xs.add(x);
        if (min[0] <= 16 * sign && max[0] >= 16 * sign) peak = Math.max(peak, max[1]);
      }
    return boss === 5 ? xs.size : peak;
  });
  const chestZ = Math.max(
    ...recipe.parts
      .filter((p) => /^torso(_|$)/.test(p.id))
      .flatMap((p) => p.shapes)
      .filter((s) => s.max[1] > (boss === 5 ? 71 : 75))
      .map((s) => s.max[2]),
  );
  return { [boss === 5 ? 'bladeWidth' : 'shoulderHeight']: values, chestZ };
}

for (const boss of [5, 6]) {
  const group = manifest.filter((r) => r.boss === boss);
  const control = 'review/' + group.find((r) => r.name === 'base').review;
  const ref = json(control + '/report.json');
  const photos = Object.fromEntries(
    views.map((v) => [v, decodePng(read(control + '/' + v + '.png'))]),
  );
  const tight = json(boss + '/tight.json');
  group.push({ name: 'tight', sha256: tight.sha256, cost: tight.report.attempts.at(-1).cost });
  for (const { name, review, sha256, cost } of group) {
    const folder = review ? 'review/' + review : 'tight-review/' + (boss - 4);
    const recipe = read(boss + '/' + (review ? name + '/recipe' : 'tight-recipe') + '.json');
    const {
      ok,
      preview,
      combat,
      metrics,
      shapes,
      sha256: gameHash,
      browser,
    } = json(folder + '/report.json');
    assert.ok(ok);
    assert.equal(browser, ref.browser);
    assert.equal(sha(recipe), sha256);
    assert.equal(gameHash, sha256);
    assert.deepEqual({ ...metrics, shapes, bytes: recipe.length }, cost);
    assert.deepEqual(preview.size, ref.preview.size);
    assert.equal(preview.restFloor, 0);
    assert.equal(Object.keys(preview.motion).length, 8);
    for (const [clip, pose] of Object.entries(ref.preview.motion))
      assert.ok(preview.motion[clip].minFloorPct >= pose.minFloorPct);
    assert.equal(combat.seed, 42);
    assert.equal(combat.revision, ref.combat.revision);
    assert.equal(combat.clip, 'boss-slam');
    for (const [from, to] of [
      ['player', 'boss'],
      ['boss', 'player'],
    ])
      assert.ok(
        combat.damage.some((d) => d.sourceId === from && d.targetId === to && d.amount > 0),
      );
    assert.deepEqual(combat.remaining, { instances: 0, meshes: 0, materials: 0, nodes: 0 });
    const pixels = {};
    const hashes = {};
    const region = regions[boss][name];
    let local;
    for (const view of views) {
      const bytes = read(folder + '/' + view + '.png');
      const image = decodePng(bytes);
      hashes[view] = sha(bytes);
      pixels[view] = diff(photos[view], image);
      if (region && view === (name === 'surface' ? 'side' : 'front')) {
        local = { view, region, changed: diff(photos[view], image, region) };
        assert.ok(local.changed > 0);
      }
    }
    if (name !== 'base') {
      assert.ok(pixels.front > 0);
      pairs.push({ boss, name, control, folder });
    }
    results.push({
      boss,
      name,
      folder,
      sha256,
      cost,
      local,
      probes: probes(boss, JSON.parse(recipe)),
      pixels,
      hashes,
      slam: preview.motion['boss-slam'].minFloorPct,
    });
    console.log(boss, name, local?.changed, pixels.front, pixels.arena, pixels.impact);
  }
}
const save = (file, data) =>
  writeFileSync(join(root, file), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
save('audit.json', { status: 'passed', independentReview: 'notEvaluated', results });

// Private key kept separate. Share only the standalone HTML with a reviewer.
for (let i = pairs.length - 1; i > 0; i--) {
  const j = randomInt(i + 1);
  [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
}
const key = [];
const sections = pairs.map(({ boss, name, control, folder }, index) => {
  const n = index + 1;
  const order = randomInt(2) ? [control, folder] : [folder, control];
  key.push({ n, boss, name, variant: order[0] === folder ? 'A' : 'B' });
  const images = views.map(
    (view) =>
      '<div>' +
      order
        .map(
          (path) =>
            '<img loading="lazy" src="data:image/png;base64,' +
            read(path + '/' + view + '.png').toString('base64') +
            '">',
        )
        .join('') +
      '</div>',
  );
  const questions = [
    boss === 5
      ? 'Видимость верхних лезвий и просвета'
      : 'Отделение плеч от корпуса при шести различимых руках',
    'Рельеф нагрудника',
    'Читаемость узора на поясе',
    'Контраст металлических кромок',
    'Узнаваемость в бою',
  ];
  return (
    '<details><summary>Пара № ' +
    n +
    '</summary><header>A<span>B</span></header>' +
    images.join('') +
    questions
      .map(
        (question, i) =>
          '<fieldset><legend>' +
          question +
          '</legend>' +
          ['A', 'B', 'Равенство', 'Не видно']
            .map(
              (answer) =>
                '<label><input required type="radio" name="' +
                n +
                '-' +
                i +
                '" value="' +
                answer +
                '">' +
                answer +
                '</label>',
            )
            .join('') +
          '</fieldset>',
      )
      .join('') +
    '</details>'
  );
});
save('key.json', key);
writeFileSync(
  join(root, 'blind.html'),
  `<!doctype html><html lang="ru"><meta charset="utf-8">
<title>Сравнение игровых кадров</title><style>body{font:18px system-ui;background:#16191e;color:#fff;max-width:1450px;margin:auto;padding:24px}summary,header,fieldset,button{padding:14px}summary,button,label{cursor:pointer}header{position:sticky;top:0;background:#16191e;text-align:center;display:grid;grid-template-columns:1fr 1fr}label{margin-right:2em}img{width:50%}button{margin:20px}</style>
<h1>Сравнение игровых кадров</h1><p>В какой версии лучше читается каждый признак? Слева A, справа B. Оцените все пары и сохраните ответы локально.</p>
<form>${sections.join('')}<button>Сохранить ответы</button></form>
<script>const form=document.querySelector('form');
form.addEventListener('invalid',event=>event.target.closest('details').open=true,true);
form.onsubmit=event=>{event.preventDefault();const link=document.createElement('a');link.download='answers.json';
link.href=URL.createObjectURL(new Blob([JSON.stringify(Object.fromEntries(new FormData(form)))]));link.click();};</script></html>`,
  { flag: 'wx' },
);

// Labelled contact sheets for the author. Link original full-resolution PNGs.
const rows = [5, 6].map((boss) => {
  const entries = results.filter((r) => r.boss === boss);
  const cards = (names) =>
    names
      .map((name) => {
        const { folder, cost } = entries.find((r) => r.name === name);
        return (
          '<article><b>' +
          name +
          '</b><p>' +
          cost.parts +
          ' частей · ' +
          cost.shapes +
          ' форм<br>' +
          cost.voxels +
          ' вокселей · ' +
          cost.meshingCells +
          ' ячеек</p><a href="' +
          folder +
          '/front.png"><img src="' +
          folder +
          '/front.png" alt="' +
          name +
          '"></a></article>'
        );
      })
      .join('');
  return (
    '<h2>' +
    (boss === 5 ? '05 · Королева' : '06 · Колосс') +
    '</h2><div>' +
    cards(['base', 'readable', 'balanced', 'rich']) +
    '</div><h3>Одна ось на уровне 2</h3><div>' +
    cards(['silhouette', 'surface', 'ornament', 'materials']) +
    '</div><h3>Сокращение рельефа по лимиту вокселей</h3><div>' +
    cards(['base', 'rich', 'tight']) +
    '</div>'
  );
});
writeFileSync(
  join(root, 'compare.html'),
  `<!doctype html><html lang="ru"><meta charset="utf-8"><title>CD2-02 · Luna</title>
<style>body{font:16px system-ui;color:#edf0fa;background:#15191e;margin:2em}div{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}img{width:100%}p{color:#bfd0dd;font-size:14px}nav{position:sticky;top:0;padding:1em 0;background:#15191e}button{font:inherit;padding:.5em;cursor:pointer}button[aria-pressed=true]{background:#fece7b}</style>
<h1>CD2-02 · Luna</h1><nav>${views.map((v) => '<button aria-pressed="' + (v === 'front') + '">' + v + '</button>').join(' ')}</nav>${rows.join('')}
<script>for(const b of document.querySelectorAll('button'))b.onclick=()=>{
for(const item of document.querySelectorAll('button'))item.setAttribute('aria-pressed',item===b);
for(const i of document.images)i.parentElement.href=i.src=i.src.replace(/[^/]+$/,b.textContent+'.png');
}</script></html>`,
  { flag: 'wx' },
);
