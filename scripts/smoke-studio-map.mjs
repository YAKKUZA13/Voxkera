import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { studioAI } from '../examples/character/studio-ai.mjs';
import { root } from './lib.mjs';

const output = path.join(root, 'artifacts/studio-map');
fs.mkdirSync(output, { recursive: true });
const inputs = [];
// Exercise the real HTTP handler, without requiring an account or spending tokens in CI.
const server = await preview({
  root: path.join(root, 'examples/character'), configFile: false, logLevel: 'silent',
  preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
  plugins: [{ name: 'review-test', configurePreviewServer(server) {
    server.middlewares.use('/api/studio/review', studioAI(async input => {
      inputs.push(input);
      if (inputs.length === 1) throw new Error('test failure');
      return 'Ответ <b>текстом</b>';
    }));
  } }],
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const errors = [];
let browser;
try {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  browser = await chromium.launch({ executablePath: process.env.TOWER_CHROME || (fs.existsSync(chrome) ? chrome : undefined),
    args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width:1280, height:720 } });
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(15000);
  await page.goto(origin);
  await page.waitForSelector('[data-ready=true]');
  const frame = page.locator('.region-frame'), input = page.locator('.region-note textarea');
  const send = page.locator('.region-note button[type=submit]');
  const drag = async (x,y,toX,toY,button = 'left') => {
    await page.mouse.move(x,y);
    await page.mouse.down({ button });
    await page.mouse.move(toX,toY,{ steps:4 });
    await page.mouse.up({ button });
  };
  await page.screenshot({path:path.join(output,'map.png')});
  await page.mouse.click(640,360);
  assert.ok(await frame.isHidden());
  await drag(616,407,481,264);
  assert.deepEqual(await frame.boundingBox(), {x:481,y:264,width:135,height:143});
  assert.ok(await input.evaluate(e => e === document.activeElement));
  assert.ok(await send.isDisabled());
  await input.fill('Добавь света');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.insertText('вокруг огня');
  assert.equal(inputs.length,0);
  await page.screenshot({path:path.join(output,'selection.png')});
  await page.keyboard.press('Enter');
  await page.getByText('Нет ответа от Codex', {exact:false}).waitFor();
  assert.equal(await input.inputValue(),'Добавь света\nвокруг огня');
  await send.click();
  await page.getByText('Ответ <b>текстом</b>').waitFor();
  assert.equal(inputs.length,2);
  assert.deepEqual(inputs[0],inputs[1]);
  assert.equal(inputs[0].provider,'codex');
  const {comment,context,crop} = inputs[0];
  assert.equal(comment,'Добавь света\nвокруг огня');
  assert.equal(crop.readUInt32BE(16),135);
  assert.equal(crop.readUInt32BE(20),143);
  fs.writeFileSync(path.join(output,'crop.png'),crop);
  assert.deepEqual(context.objects.map(o => o.id),['barrier/-3']);
  assert.ok(context.cells.some(c => c.blocked && c.x === -3 && c.z === 0));
  assert.equal(context.footprintXZ.length,4);
  await page.keyboard.press('Escape');
  assert.ok(await frame.isHidden());
  await drag(500,350,600,390,'right');
  assert.ok(await frame.isHidden());
  await page.mouse.wheel(0,-120);
  await page.getByText('111%').waitFor();
  await drag(580,280,720,450);
  await page.getByLabel('Агент').selectOption('opencode');
  await input.fill('Координаты');
  await page.keyboard.press('Enter');
  await page.getByText('Ответ <b>текстом</b>').waitFor();
  assert.equal(inputs[2].provider,'opencode');
  assert.ok(inputs[2].context.objects.some(o => o.id === 'barrier/-3'));
  assert.notDeepEqual(inputs[2].context.camera, context.camera);
  await page.keyboard.press('Escape');
  await page.keyboard.press('f');
  await page.getByText('100%').waitFor();
  await page.setViewportSize({width:390,height:844});
  await drag(42,330,358,510);
  const box = await page.locator('.region-note').boundingBox();
  assert.ok(box.x>=0 && box.x+box.width<=390 && box.y+box.height<=844);
  await page.screenshot({path:path.join(output,'narrow.png')});
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1280,height:720});
  await page.locator('.map-models').click();
  await page.waitForSelector('body[data-character-ready=warden]');
  const view = await page.locator('canvas').boundingBox();
  await drag(view.x+view.width*.35,view.y+view.height*.2,view.x+view.width*.65,view.y+view.height*.7);
  await page.getByLabel('Агент').selectOption('omp');
  await input.fill('Детали');
  await page.keyboard.press('Enter');
  await page.getByText('Ответ <b>текстом</b>').waitFor();
  assert.equal(inputs[3].provider,'omp');
  assert.equal(inputs[3].context.character,'warden');
  assert.ok(inputs[3].context.parts.includes('head'));
  const post = (originHeader) => fetch(origin + '/api/studio/review', {
    method:'POST', headers:{Origin:originHeader,'Content-Type':'application/json'},body:'{}',
  });
  assert.equal((await post('https://example.com')).status,403);
  assert.equal((await post(origin)).status,400);
  for (const provider of ['unknown','__proto__','constructor', ['codex']]) {
    const response = await fetch(origin + '/api/studio/review', {
      method:'POST', headers:{Origin:origin,'Content-Type':'application/json'},
      body: JSON.stringify({provider, comment, context, image:'data:image/png;base64,'+crop.toString('base64')}),
    });
    assert.equal(response.status,400);
  }
  assert.equal(inputs.length,4);
  assert.deepEqual(errors,[]);
  console.log('PASS Studio map, crop, world context, retry, pan, zoom, phone layout, character and origin guard');
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
