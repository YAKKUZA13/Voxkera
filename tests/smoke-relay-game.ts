import assert from 'node:assert/strict';
import { RelayGame, cellLocations, relay, traversable } from '../examples/asset-game/src/game-state.js';
const g = new RelayGame();
assert.equal(g.interact(), 'none'); assert.equal(g.order(3, 0), false); assert.equal(g.order(Infinity, 1), false);
for (let i = 0; i < cellLocations.length; i++) {
  const cell = cellLocations[i]!; assert.ok(g.order(cell.x, cell.z));
  for (let n = 0; n < 600; n++) { g.step(1/60); assert.ok(traversable(g.position.x, g.position.z)); }
  assert.ok(Math.hypot(g.position.x-cell.x,g.position.z-cell.z)<.01); assert.equal(g.interact(), 'pickup'); assert.equal(g.carrying, i);
  assert.equal(g.interact(), 'none'); assert.ok(g.order(relay.x, relay.z));
  for (let n = 0; n < 600; n++) { g.step(1/60); assert.ok(traversable(g.position.x, g.position.z)); }
  assert.equal(g.interact(), i === 2 ? 'complete' : 'deliver'); assert.equal(g.delivered.size, i+1);
}
assert.equal(g.won,true); assert.equal(g.interact(),'none'); assert.equal(g.order(0,0),false);
const keyboard = new RelayGame(); for(let n=0;n<1000;n++)keyboard.step(.1,1,0); assert.ok(traversable(keyboard.position.x,keyboard.position.z));
assert.throws(()=>keyboard.step(Infinity)); assert.throws(()=>keyboard.step(.5));
console.log('PASS relay gameplay: actual public navigator routes around barriers, explicit pickup/delivery, win state, duplicate interaction guards and bounded keyboard movement');
