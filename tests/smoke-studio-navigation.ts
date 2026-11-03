import assert from 'node:assert/strict';
import { pointerRange } from '../examples/character/src/source-navigation.js';
const text = JSON.stringify({ parts: [{ id: 'head', pivot: [0, -2.5, 3], shapes: [] }], 'a/b': { '~quoted"': 'x\\y' } }, null, 2);
for (const [pointer, value] of [['/parts/0/id', 'head'], ['/parts/0/pivot/1', -2.5], ['/parts/0/shapes', []], ['/a~1b/~0quoted"', 'x\\y']] as const) {
  const range = pointerRange(text, pointer); assert.ok(range, pointer); assert.deepEqual(JSON.parse(text.slice(...range)), value);
}
assert.equal(pointerRange(text, '/parts/9'), undefined);
assert.equal(pointerRange('{bad', '/parts'), undefined);
assert.equal(pointerRange(text, 'parts'), undefined);
assert.deepEqual(pointerRange(text, '/'), [0, text.length]);
console.log('PASS Studio JSON Pointer navigation: nested values, escaped keys, missing paths and malformed drafts');
