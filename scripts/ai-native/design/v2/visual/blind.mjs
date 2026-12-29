import { randomInt } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyReview } from './index.mjs';
import { sha } from './evidence.mjs';
import assert from 'node:assert/strict';

// Send only pairs.html. Keys and hashes stay with the experimenter.
export async function makePairs(out, inputs) {
  const pairs = [];
  for (const { dir, compile } of inputs) {
    const { summary, sha256 } = await verifyReview({ out: dir, compile });
    const read = (path) => {
      const bytes = readFileSync(join(dir, path));
      assert.equal(sha(bytes), summary.hashes[path]);
      return bytes;
    };
    const feature = JSON.parse(read('target.json')).feature;
    const [base, ...tries] = summary.history;
    for (const attempt of tries.filter((t) => t.frames && !t.reasons.includes('framing changed'))) {
      const [A, B] = randomInt(2) ? [base, attempt] : [attempt, base];
      pairs.push({ feature, A, B, read, sha256 });
    }
  }
  assert(pairs.length, 'No comparable pairs');
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  const key = [];
  const body = pairs
    .map(({ feature, A, B, read, sha256 }, i) => {
      key.push({ number: i + 1, sha256, A: A.index, B: B.index });
      const views = [
        'arena',
        'impact',
        'front',
        'quarter',
        'side',
        'back',
        'clip-walk-step',
        'clip-boss-slam',
      ];
      const pictures = views
        .map(
          (view) =>
            '<div>' +
            [A, B]
              .map((item, j) => {
                const src = read(item.frames + '/' + view + '.png').toString('base64');
                return (
                  '<figure><figcaption>' +
                  'AB'[j] +
                  '</figcaption><img src="data:image/png;base64,' +
                  src +
                  '"></figure>'
                );
              })
              .join('') +
            '</div>',
        )
        .join('');
      const questions = [
        'Где лучше виден указанный признак в покое?',
        'Где он лучше различим с игровой камеры?',
        'Где лучше видны просветы между деталями при ударе?',
        'Где лучше различимы контуры в профиль?',
      ];
      const answers = questions
        .map(
          (question, j) =>
            '<fieldset><legend>' +
            question +
            '</legend>' +
            ['A', 'B', 'Равенство', 'Не видно']
              .map(
                (choice) =>
                  '<label><input type="radio" name="p' + i + '-' + j + '">' + choice + '</label>',
              )
              .join(' ') +
            '</fieldset>',
        )
        .join('');
      return (
        '<section><h2>№ ' +
        (i + 1) +
        ' · ' +
        feature.replaceAll('&', '&amp;').replaceAll('<', '&lt;') +
        '</h2>' +
        pictures +
        answers +
        '</section>'
      );
    })
    .join('');
  mkdirSync(out);
  writeFileSync(join(out, 'key.json'), JSON.stringify(key, null, 2) + '\n');
  writeFileSync(
    join(out, 'pairs.html'),
    `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Сравнение в бою</title>
<style>body{font:18px system-ui;color:#eef;background:#1c2026;max-width:1920px;margin:auto}div{display:flex}figure{margin:3px;flex:1;min-width:0;text-align:center}img{max-width:100%}fieldset{margin:1em auto;max-width:48em}section{margin:2em 1em}label{padding:1em}</style>
<h1>Сравнение в бою</h1><p>Выберите вариант по указанному признаку. Запишите номер и ответ отдельно. Эта страница не отправляет и не сохраняет ответы.</p>${body}</html>`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [out, ...dirs] = process.argv.slice(2);
  await makePairs(
    out,
    dirs.map((dir) => ({ dir })),
  );
}
