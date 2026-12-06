import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { preview } from 'vite';

export function zoneFixture(source) {
  const responses = new Map();
  const route = [0, 1, 0, 1, 0, 2, 3];
  const delayMs = 80;
  const manifest = ['west', 'central', 'east', 'remote'].map((id, i) => {
    const recipe = JSON.parse(source);
    recipe.id = `zone-${id}`;
    recipe.palette[0].color[0] = .25 + i / 10;
    const bytes = Buffer.from(JSON.stringify(recipe));
    responses.set(`/__h27_zone/${id}.json`, bytes);
    return { id, x: i * 60, z: i % 2 * 20, radius: 5, bytes: bytes.length,
      hash: createHash('sha256').update(bytes).digest('hex') };
  });
  return { manifest, route, delayMs, responses };
}

export function serveZones(root, { responses, delayMs }) {
  return preview({
    root, configFile: false, logLevel: 'silent',
    preview: { host: '127.0.0.1', port: 0, strictPort: true },
    plugins: [{
      name: 'h27-zone-fixtures',
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          const bytes = responses.get(request.url);
          if (!bytes) return next();
          void delay(delayMs).then(() => {
            if (response.destroyed) return;
            response.writeHead(200, {
              'Content-Type': 'application/json', 'Content-Length': bytes.length, 'Cache-Control': 'no-store',
            });
            response.end(bytes);
          });
        });
      },
    }],
  });
}

export async function replayZones(browser, origin, { viewport, fixture }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin);
    await page.waitForFunction(() => window.__h27Zones);
    await page.evaluate(manifest => window.__h27Zones.start(manifest), fixture.manifest);
    await page.locator('#world').focus();
    const go = index => page.keyboard.press(`Digit${index + 1}`);
    const active = [];
    for (const [step, index] of fixture.route.entries()) {
      const zone = fixture.manifest[index];
      await go(index);
      if (step === fixture.route.length - 2) {
        // The next key is sent while this zone still waits for the controlled network response.
        await page.waitForFunction(id => window.__h27Zones.state().pending === id, zone.id);
        continue;
      }
      await page.waitForFunction(({ id, generation }) => window.__h27Zones.state().history.some(stamp =>
        stamp.zone === id && stamp.generation === generation && stamp.type === 'ready'), { id: zone.id, generation: step + 1 });
      const state = await page.evaluate(() => window.__h27Zones.state());
      assert.equal(state.active, zone.id);
      assert.equal(state.hash, zone.hash);
      assert.equal(state.actors, 3);
      assert.equal(state.assets.instances, 3);
      active.push({ zone: zone.id, generation: step + 1, resources: state.assets });
    }
    const { history, assets } = await page.evaluate(() => window.__h27Zones.state());
    const stamps = generation => history.filter(stamp => stamp.generation === generation);
    const cancelled = stamps(fixture.route.length - 1);
    assert.ok(cancelled.some(stamp => stamp.type === 'cancelled'));
    assert.ok(!cancelled.some(stamp => ['ready', 'published'].includes(stamp.type)));
    assert.ok(!history.some(stamp => stamp.type === 'failed'));
    assert.equal(assets.hits, 3);
    assert.equal(assets.pending, 0);
    const final = await page.evaluate(() => window.__h27Zones.close());
    assert.ok(['entries', 'leases', 'instances', 'geometryBytes', 'idleBytes', 'pending'].every(key => final[key] === 0));
    assert.deepEqual(errors, []);
    const transitions = active.map(({ generation }) => {
      const trace = stamps(generation);
      const request = trace.find(stamp => stamp.type === 'request');
      const readyAt = trace.find(stamp => stamp.type === 'ready').at;
      assert.ok(request.eventAt <= request.at && request.at <= readyAt);
      return { activeZone: readyAt - request.at, inputToReady: readyAt - request.eventAt };
    });
    const ready = transitions.map(item => item.activeZone);
    const metrics = {
      initialZoneReadyMs: ready[0], teleportReadyMs: ready.at(-1), activeZoneReadyMs: ready,
      inputToActiveZoneMs: transitions.map(item => item.inputToReady),
      cacheHits: assets.hits, bytesReceived: history.reduce((bytes, stamp) => bytes + (stamp.bytes ?? 0), 0),
      peakLogicalGeometryBytes: Math.max(...active.map(({ resources }) => resources.geometryBytes)),
    };
    return { metrics, history, active, final };
  } finally { await context.close(); }
}
