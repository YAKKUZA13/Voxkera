import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const dir = process.argv[2];
assert(dir, 'Expected a capture directory');
const { rows } = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
const cases = ['5-Astra', '6-Astra'].map((name, i) => {
  const r = rows.find((row) => row.name === name);
  const images = ['hit-mid', 'hit-far'].map((key) =>
    ['control', 'lod'].map(
      (mode) =>
        'data:image/png;base64,' +
        readFileSync(join(dir, name + '-' + mode, key + '.png')).toString('base64'),
    ),
  );
  return { title: ['Королева пауков', 'Многорукий колосс'][i], values: r.triangles, images };
});
const format = (n) => n.toLocaleString('ru-RU');
const charts = cases
  .map(
    ({ title, values }) =>
      '<section><strong>' +
      title +
      '</strong>' +
      values
        .map(
          (value, index) =>
            '<div class="row"><span>' +
            [216, 135, 72][index] +
            ' px</span><div><i style="width:' +
            value / 1000 +
            '%"></i></div><b>' +
            format(value) +
            '</b></div>',
        )
        .join('') +
      '</section>',
  )
  .join('');
const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PathOfBydlo · LOD</title>
<style>
*{box-sizing:border-box}body{font:13px/1.45 var(--font-sans,system-ui,sans-serif);margin:0;color:var(--foreground,inherit);font-variant-numeric:tabular-nums}
.charts,.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.charts{margin:12px 0 18px}strong{font-weight:600}header{font-size:14px;font-weight:600}
.row{display:grid;grid-template-columns:51px 1fr 57px;gap:6px;height:24px;align-items:center}b{text-align:right;font-weight:550}
.row>div,i{display:block;height:10px;border-radius:3px;background:var(--muted,#90909024)}
.row:nth-of-type(1) i{background:var(--muted-foreground,#888)}.row:nth-of-type(2) i{background:var(--chart-3,#a98adb)}.row:nth-of-type(3) i{background:var(--chart-2,#239689)}
.controls{display:flex;gap:6px;margin:8px 0;flex-wrap:wrap}
select{border:1px solid var(--border,#9998);border-radius:var(--radius,6px);font:inherit;color:inherit;background:var(--card,transparent);padding:4px;min-width:0}
figure{margin:0}figcaption{margin:2px 0 6px;font-size:12px}
.view{overflow:hidden;position:relative;aspect-ratio:1.42;border-radius:var(--radius,8px)}
img{position:absolute;width:360%;left:50%;top:50%;transform:translate(-54%,-39%);image-rendering:pixelated}
.far img{width:620%;transform:translate(-52%,-44%)}
footer{font-size:12px;color:var(--muted-foreground,inherit);margin:8px 0}
@media(max-width:510px){.charts{grid-template-columns:1fr}.pair{gap:6px}.view{aspect-ratio:1}.row{height:22px}}
</style>
<header>Треугольники босса при разной высоте на экране · Astra</header>
<div class="charts">${charts}</div>
<strong>Получение урона · тик 20</strong>
<div class="controls"><select id="boss" aria-label="Босс"><option>Королева пауков</option><option>Многорукий колосс</option></select><select id="distance" aria-label="Высота на экране"><option>135 px</option><option>72 px</option></select></div>
<div class="pair"><figure><figcaption>Контроль · RC-02</figcaption><div class="view"><img alt="Контрольный кадр"></div></figure><figure><figcaption>RC-02 с LOD</figcaption><div class="view"><img alt="Кадр с LOD"></div></figure></div>
<footer>Увеличенные фрагменты игровых кадров. Камера и поза в каждой паре одинаковые.</footer>
<script>
const cases=${JSON.stringify(cases)};
const boss=document.querySelector('#boss'),distance=document.querySelector('#distance');
function show(){
 document.querySelector('.pair').classList.toggle('far',!!distance.selectedIndex);
 document.querySelectorAll('img').forEach((img,i)=>img.src=cases[boss.selectedIndex].images[distance.selectedIndex][i]);
}
boss.onchange=distance.onchange=show;show();
</script></html>`;
writeFileSync(join(dir, 'compare.html'), html);
