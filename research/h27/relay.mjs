import assert from 'node:assert/strict';

export const deliveryRoute = [[-6, 4], [0, 5], [6, 4]];
const resourceKeys = ['meshes', 'nodes', 'materials', 'geometries'];

export async function replayRelay(browser, origin, { viewport, sourceHash, frameStats, characterRendering }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    const events = [];
    page.on('pageerror', error => errors.push(error.message));
    const state = () => page.evaluate(() => window.__relay.state());
    const drain = async () => {
      const batch = await page.evaluate(() => window.__relayTrace.drain());
      assert.equal(batch.dropped, 0, 'Relay trace overflowed');
      events.push(...batch.events);
      return batch.timeOrigin;
    };
    async function move(x, z) {
      const point = await page.evaluate(([x, z]) => window.__relay.project(x, z), [x, z]);
      assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, point), 'CANVAS');
      await page.mouse.click(point.x, point.y);
      await page.waitForFunction(([x, z]) => {
        const { position } = window.__relay.state();
        return Math.hypot(position.x - x, position.z - z) < .15;
      }, [x, z]);
      await drain();
    }

    const query = new URLSearchParams({ 'game-test': '1', 'replay-trace': '1' });
    if (characterRendering) query.set('character-rendering', characterRendering);
    await page.goto(`${origin}/?${query}`);
    await page.waitForFunction(hash => document.body.dataset.gameReady === hash && window.__relay?.state().ready, sourceHash);
    const timeOrigin = await drain();
    const initial = await state();
    assert.equal(initial.instances, 3);
    if (characterRendering === 'instance') assert.equal(initial.nativeInstances, 3);
    assert.equal(initial.geometryShared, true);
    assert.deepEqual(initial.delivered, []);
    await page.locator('#game').focus();
    await page.keyboard.down('ArrowUp');
    try {
      await page.waitForFunction(({ x, z }) => {
        const { position } = window.__relay.state();
        return Math.hypot(position.x - x, position.z - z) > .05;
      }, initial.position);
    } finally { await page.keyboard.up('ArrowUp'); }
    await drain();
    const input = events.find(event => event.operation === 'input' && event.phase === 'start' && event.code === 'ArrowUp');
    const inputFrame = input && events.find(event => event.task === input.task && event.phase === 'input-rendered');
    assert.ok(inputFrame && input.eventAt <= input.at && input.at <= inputFrame.at);
    const startedAt = await page.evaluate(() => performance.now());
    const deliveries = [];
    for (const [index, [x, z]] of deliveryRoute.entries()) {
      await move(x, z);
      await page.keyboard.press('KeyE');
      await page.waitForFunction(index => window.__relay.state().carrying === index, index);
      const carried = await state();
      const anchorError = Math.hypot(...carried.point.map((value, dimension) => value - carried.anchor[dimension]));
      assert.ok(anchorError < 1e-6);
      await move(0, -5);
      await page.keyboard.press('KeyE');
      await page.waitForFunction(count => window.__relay.state().delivered.length === count, index + 1);
      deliveries.push({ index, at: await page.evaluate(() => performance.now()), anchorError });
    }
    const won = await state();
    assert.deepEqual(won.delivered, [0, 1, 2]);
    assert.ok(won.won && await page.locator('#finish').isVisible());
    await page.waitForFunction(frames => window.__relay.state().frames > frames && window.__relay.state().won, won.frames);
    const completedAt = await page.evaluate(() => performance.now());
    await page.locator('#restart').click();
    await page.waitForFunction(() => window.__relay.state().ready && !window.__relay.state().won);
    const restarted = await state();
    assert.deepEqual(restarted.delivered, []);
    for (const key of resourceKeys) assert.equal(restarted[key], initial[key], key);
    await drain();
    assert.deepEqual(errors, []);
    const frames = events.filter(event => event.phase === 'frame' && event.at >= startedAt && event.at <= completedAt);
    const intervals = frames.map(frame => frame.intervalMs).filter(Number.isFinite);
    assert.ok(intervals.length > 0);
    return { timeOrigin, deliveries, events, metrics: { driverRouteMs: completedAt - startedAt,
      inputToHandlerMs: input.at - input.eventAt, inputToFrameMs: inputFrame.at - input.eventAt,
      frameIntervalMs: frameStats(intervals), delivered: won.delivered.length } };
  } finally { await context.close(); }
}
