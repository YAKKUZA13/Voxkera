// Generate a standalone chart only from validated pairs. Keep independent
// endpoints separate and expose both orders instead of pooling frame samples.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { checkFolder } from './regression-check.mjs';

const [root] = process.argv.slice(2);
assert(root, 'Expected RC-06 root containing stage, proof, boss and boss-proof');
const [stage, proof, boss, combat] = ['stage', 'proof', 'boss', 'boss-proof'].map((task) =>
  checkFolder(join(root, task)),
);
for (const report of [proof, boss, combat]) {
  for (const key of ['device', 'hardware', 'browser', 'game', 'engine'])
    assert.deepEqual(report[key], stage[key]);
}
const entries = [...proof.results, ...combat.results].map((r) => {
  assert.deepEqual(r.issues, [], 'Unresolved correctness regression');
  const timed = (r.id.startsWith('S') ? stage : boss).results.filter((t) => t.id === r.id);
  assert(
    timed.length &&
      timed.every((t) => t.dungeon === r.dungeon && t.seed === r.seed && t.source === r.source),
  );
  const shot = r.frames.at(r.id.startsWith('S') ? -1 : 3);
  return {
    name: { '5-Astra': 'Королева', '6-Astra': 'Колосс' }[r.id] ?? r.id,
    draws: shot.draws,
    triangles: shot.triangles,
    gl: shot.glBytes,
    changed: r.frames.reduce((n, f) => n + f.changed, 0),
    times: timed.map((t) => [t.baseline, t.candidate]),
  };
});
const count = entries[0].times.length;
assert(entries.every((x) => x.times.length === count));
const html = `<!DOCTYPE html><html lang="ru"><meta charset="utf-8">
<style>
body{margin:0;font:14px/1.45 var(--font-sans,system-ui);color:var(--foreground)}
header,footer,.keys{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{justify-content:space-between}strong{font-size:15px}
select{max-width:100%;font:inherit;background:var(--card,transparent);color:inherit;border:1px solid var(--border,#bbb);border-radius:6px;padding:4px}
.keys{font-size:12px;margin:10px 0 8px}i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px}
.a{background:var(--chart-1,#6191e2)}.b{background:var(--chart-2,#17ad99)}
select[hidden]{display:none}article{display:grid;grid-template-columns:80px 1fr;align-items:center;height:53px;border-top:1px solid var(--border,#ddd)}
.row{display:grid;grid-template-columns:minmax(14px,1fr) 82px;align-items:center;height:20px;gap:6px}
em{display:block;height:9px;border-radius:2px}b{font-weight:500;text-align:right;font-variant-numeric:tabular-nums;font-size:13px}
footer{margin-top:8px;opacity:.8;font-size:12px}
@media(max-width:400px){article{grid-template-columns:72px 1fr;font-size:13px}header{gap:6px}}
</style>
<header><strong>PathOfBydlo · ${stage.device === 'software' ? 'программный WebGL' : 'аппаратный WebGL'}</strong>
<select id="metric" aria-label="Показатель">
<option value="draws">Вызовы отрисовки</option><option value="triangles">Треугольники</option><option value="gl">Буферы WebGL, МиБ</option>
<option value="p95">Кадр p95, мс</option><option value="p99">Кадр p99, мс</option><option value="cpu">CPU рендера p95, мс</option><option value="first">Загрузка, мс</option><option value="heap">Пик JS-кучи, МиБ</option></select></header>
<div class="keys"><span><i class="a"></i>Базовая версия</span><span><i class="b"></i>RC-02 + RC-05</span>
<select hidden id="block" aria-label="Блок">${Array.from({ length: count }, (_, i) => '<option value="' + i + '">Пара ' + (i + 1) + '</option>').join('')}</select></div>
<main></main><footer></footer><script>
const data=${JSON.stringify(entries)};
const metric=document.querySelector('#metric'), block=document.querySelector('#block');
const number=n=>n==null?'—':n.toLocaleString('ru-RU',{maximumFractionDigits:1});
function draw(){
const key=metric.value, fixed=['draws','triangles','gl'].includes(key);
block.hidden=fixed;
const rows=data.map(d=>fixed?d[key].map(x=>key==='gl'?x/1048576:x):d.times[+block.value].map(x=>
key==='first'?x.firstMs:key==='heap'?(x.peakSampledHeap==null?null:x.peakSampledHeap/1048576):key==='cpu'?x.cpu.p95:x.frame[key]));
const max=Math.max(1,...rows.flat());
document.querySelector('main').innerHTML=rows.map((pair,i)=>'<article><span>'+data[i].name+'</span><div>'+pair.map((v,j)=>'<div class="row"><em class="'+(j?'b':'a')+'" style="width:'+(100*v/max)+'%"></em><b>'+number(v)+'</b></div>').join('')+'</div></article>').join('');
document.querySelector('footer').textContent=fixed?'S1–S3 сняты на тике 60. Боссы Astra сняты на тике 96. В обоих случаях учитывается вся игровая сцена.':key==='first'?'S1–S3 от создания арены до первой отрисовки. Бой от создания рендерера до готовности сцены.':key==='heap'?'Максимум среди доступных выборок JS-кучи. Частота выборок в арене и бою различается.':'Для устойчивой оценки p95 и p99 в S1–S3 мало кадров. Сравните пары с разным порядком запуска.';
}
metric.onchange=block.onchange=draw;draw();
</script></html>`;
writeFileSync(join(root, 'compare.html'), html);
