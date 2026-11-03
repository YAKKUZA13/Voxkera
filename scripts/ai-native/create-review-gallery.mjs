// Package actual E1 captures into a local, self-contained review document.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { root, readJson } from '../lib.mjs';

const output = path.join(root, 'artifacts/ai-native/e1');
const captures = readJson(path.join(output, 'captures.json'));
const titles = { 'black-gold-knight': 'Рыцарь по вашему референсу', 'moss-courier': 'Лесной курьер', 'reef-ray': 'Рифовый скат', 'signal-lantern': 'Сигнальный фонарь' };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const png = (dir, capture) => {
  const bytes = fs.readFileSync(path.join(dir, capture.file));
  assert.equal(hash(bytes), capture.sha256, 'Capture no longer matches its evidence');
  return `data:image/png;base64,${bytes.toString('base64')}`;
};
const style = '<style>*{box-sizing:border-box}body{margin:0;padding:32px;background:#eae9e3;color:#252b2d;font:16px system-ui}h1{margin:0 0 8px;font-size:30px}h2{font-size:20px;margin:0}p{line-height:1.5}header{margin-bottom:24px}main{display:grid;grid-template-columns:1fr 1fr;gap:20px}article{background:white;border-radius:8px;padding:20px;overflow:hidden}small{color:#596264}figure{margin:12px 0 0;background:#050505;border-radius:4px;overflow:hidden}img{display:block;width:100%;height:auto}figcaption{background:white;color:#596264;padding:8px 0;font-size:13px}.views{display:grid;grid-template-columns:1fr 1fr;gap:12px}a{color:#24605a}.meta{margin:8px 0}.note{background:#faf3df;padding:12px;border-radius:4px;font-size:14px}@media(max-width:800px){main{grid-template-columns:1fr}body{padding:16px}}</style>';
const models = captures.map(item => {
  const summary = readJson(path.join(root, item.summary)), dir = path.dirname(path.join(root, item.summary));
  assert.equal(hash(fs.readFileSync(path.join(root, summary.recipe))), summary.recipeSha256, 'Re-render changed source before making gallery');
  return { ...summary, dir };
}).sort((a, b) => (a.id === 'black-gold-knight' ? -1 : b.id === 'black-gold-knight' ? 1 : 0));
const view = (model, key, title) => `<figure><img src="${png(model.dir, model.captures[key])}" alt="${title}"><figcaption>${title}</figcaption></figure>`;
const cards = models.map(model => {
  const recipe = Buffer.from(fs.readFileSync(path.join(root, model.recipe))).toString('base64');
  return `<article><h2>${titles[model.id]}</h2><p class="meta"><small>${model.metrics.parts} частей · ${model.metrics.voxels.toLocaleString('ru-RU')} вокселей · Character v1</small></p>${view(model, 'three-quarter', 'Общий вид')}
  <div class="views">${view(model, 'front', 'Спереди')}${model.reference ? `<figure><img style="background:#eee" src="${png(model.dir, model.reference)}" alt="Исходный референс"><figcaption>Оригинальный тестовый референс</figcaption></figure>` : view(model, 'back', 'Сзади — геометрия выведена предположительно')}</div>
  <p><a download="${model.id}.json" href="data:application/json;base64,${recipe}">Скачать JSON модели</a></p></article>`;
});
const html = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Voxkera E1 — результаты</title>' + style
  + '<header><h1>Voxkera E1: модели для просмотра</h1><p>Реальные снимки Babylon.js. JSON проверен и скомпилирован; результаты готовы для визуального просмотра.</p><p class="note">Рыцарь — упрощённая воксельная интерпретация. Плащ состоит из жёстких панелей; наклонная броня и узоры переданы ступенчато. Исходное изображение из чата не включено в файлы.</p></header><main>' + cards.join('') + '</main></html>';
fs.writeFileSync(path.join(output, 'review.html'), html);
const knight = models.find(model => model.id === 'black-gold-knight');
const knightHtml = '<!doctype html><html lang="ru"><meta charset="utf-8">' + style + `<header><h1>Рыцарь — четыре ракурса</h1><p>Воксельная интерпретация вашего референса · ${knight.metrics.parts} частей · ${knight.metrics.voxels.toLocaleString('ru-RU')} вокселей</p></header><div class="views">`
  + ['front', 'three-quarter', 'side', 'back'].map((key, i) => view(knight, key, ['Спереди', 'Три четверти', 'Сбоку', 'Сзади'][i])).join('') + '</div></html>';
fs.writeFileSync(path.join(output, 'knight.html'), knightHtml);
const pages = [['overview', html], ['knight', knightHtml]];
const correctionFile = path.join(root, 'skills/voxkera-assets/assets/black-gold-knight.correction.json');
if (fs.existsSync(correctionFile)) {
  const correction = readJson(correctionFile);
  if (correction.after.recipeSha256 === knight.recipeSha256) {
    assert.equal(hash(fs.readFileSync(path.join(root, correction.before.recipe))), correction.before.recipeSha256);
    const previous = readJson(path.join(root, correction.before.renderManifest));
    assert.equal(previous.recipeSha256, correction.before.recipeSha256);
    const before = { ...previous, dir: path.dirname(path.join(root, correction.before.renderManifest)) };
    const comparison = '<!doctype html><html lang="ru"><meta charset="utf-8">' + style
      + '<header><h1>Плечи шире на 20% — до и после</h1><p>Изменены только наплечники. Те же ракурсы и настройки освещения; кадрирование автоматически подстраивается под габариты модели.</p></header><div class="views">'
      + view(before, 'front', 'До — спереди') + view(knight, 'front', 'После — спереди')
      + view(before, 'three-quarter', 'До — три четверти') + view(knight, 'three-quarter', 'После — три четверти') + '</div></html>';
    fs.writeFileSync(path.join(output, 'shoulders-before-after.html'), comparison);
    pages.push(['shoulders-before-after', comparison]);
  }
}
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const executablePath = process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined);
const browser = await chromium.launch({ headless: true, executablePath });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  for (const [name, content] of pages) {
    await page.setContent(content, { waitUntil: 'load' });
    assert.ok(await page.locator('img').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0)));
    await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true });
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
console.log('PASS self-contained review.html, knight.html and contact sheets from hash-verified screenshots');
