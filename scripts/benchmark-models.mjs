import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const counts = [1, 4, 16];
const geometryKeys = ['geometries', 'vertices', 'triangles', 'geometryBytes'];
const geometry = result => Object.fromEntries(geometryKeys.map(key => [key, result[key]]));
const knightFingerprint = {
  geometry: '77199d58828466a1f28aeafc4a646eff33f3df22ec855a1fbfc48841417cc13f',
  color: '41c363b6039ce4351d547edf1d8f491d66a0a1fec80ca7ce46fedb3b074d4011',
};

export function modelFixtures(bytes, size = Math.max(...counts)) {
  assert.ok(Number.isInteger(size) && size >= 1 && size <= 64);
  const parsed = loadCharacterRecipe(bytes.toString('utf8'));
  assert.ok(parsed.ok, JSON.stringify(parsed.errors));
  assert.equal(parsed.recipe.id, 'black-gold-knight');
  const canonicalHash = sha256(JSON.stringify(parsed.recipe, null, 2) + '\n');
  const variants = Array.from({ length: size }, (_, index) => {
    const recipe = structuredClone(parsed.recipe);
    const armor = recipe.palette.find(entry => entry.id === 'armor');
    assert.ok(armor);
    // Keep the part tree, material IDs, and voxel occupancy fixed.
    if (index) {
      recipe.id = `knight-variant-${String(index).padStart(2, '0')}`;
      armor.color[0] = (14 + index) / 100;
    }
    const text = JSON.stringify(recipe);
    return { id: recipe.id, hash: sha256(text), bytes: Buffer.byteLength(text), text };
  });
  assert.equal(new Set(variants.map(variant => variant.hash)).size, variants.length);
  return { bytes, sourceHash: sha256(bytes), canonicalHash, variants };
}

function measure(sample, label, trace, phases) {
  let previous = trace.startedAt;
  for (const phase of phases) {
    assert.ok(trace[phase] >= previous, `Invalid timing order for ${label}.${phase}`);
    sample(`${label}.${phase.replace(/At$/, 'Ms')}`, trace[phase] - trace.startedAt);
    previous = trace[phase];
  }
}

export async function replayModels(browser, origin, block, settings, fixtures, sample, record) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
    await page.goto(`${origin}/?studio-test=1&model-benchmark=import`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.dataset.characterReady === 'warden' && window.__voxkeraDiagnostics().ready);
    const importTimeOrigin = await page.evaluate(() => performance.timeOrigin);
    const input = page.locator('#character-import');
    let revision = 0, reference, studioBaseline;
    for (let index = 0; index < settings.imports; index++) {
      await input.setInputFiles({ name: 'black-gold-knight.json', mimeType: 'application/json', buffer: fixtures.bytes });
      const handle = await page.waitForFunction(previous => {
        const diagnostics = window.__voxkeraStudio();
        return diagnostics?.modelImport?.revision > previous ? diagnostics : false;
      }, revision);
      const { sourceHash, modelImport } = await handle.jsonValue();
      await handle.dispose();
      assert.deepEqual(errors, []);
      revision = modelImport.revision;
      assert.equal(sourceHash, fixtures.canonicalHash);
      assert.equal(modelImport.id, 'black-gold-knight');
      assert.equal(modelImport.bytes, fixtures.bytes.length);
      for (const key of geometryKeys) assert.ok(modelImport[key] > 0, `Empty knight ${key}`);
      reference ??= modelImport;
      assert.deepEqual(geometry(modelImport), geometry(reference), 'Knight import changed output geometry');
      assert.equal(modelImport.voxels, reference.voxels);
      const fingerprint = await page.evaluate(() => window.__voxkeraModelFingerprint());
      assert.deepEqual(fingerprint, knightFingerprint, 'Knight buffers differ from the scalar baseline');
      const studio = await page.evaluate(() => window.__voxkeraDiagnostics());
      const resources = { meshes: studio.meshes, nodes: studio.nodes, materials: studio.materials, geometries: studio.geometries };
      studioBaseline ??= resources;
      assert.deepEqual(resources, studioBaseline, 'Studio resources changed across knight imports');
      const temperature = index === 0 ? 'first' : 'repeated';
      measure(sample, `knight-import-${temperature}`, modelImport, ['fileReadAt', 'compiledAt', 'mountedAt', 'acceptedAt', 'readyRenderAt']);
      record({ block, operation: 'knight-import', temperature, inputHash: fixtures.sourceHash, sourceHash,
        timeOrigin: importTimeOrigin, ...modelImport, fingerprint, resources, correct: true });
    }

    await page.goto(`${origin}/?model-benchmark=batch`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__voxkeraModelBatch !== undefined);
    await page.exposeBinding('__voxkeraDriveInput', ({ page }) => page.keyboard.press('KeyD'));
    await page.evaluate(texts => window.__voxkeraModelBatch.setSources(texts), fixtures.variants.map(value => value.text));
    const batchTimeOrigin = await page.evaluate(() => window.__voxkeraModelBatch.timeOrigin);
    const cases = [];
    const presetColors = new Map([[fixtures.variants[0].hash, knightFingerprint.color]]);
    for (let repeat = 0; repeat < settings.batchRepeats; repeat++) {
      for (let offset = 0; offset < counts.length; offset++) {
        const count = counts[(offset + repeat + block - 1) % counts.length];
        const modes = (repeat + block) % 2 ? ['shared', 'unique'] : ['unique', 'shared'];
        for (const mode of modes) {
          const batch = await page.evaluate(({ count, mode, verify }) => window.__voxkeraModelBatch.run(count, mode, verify),
            { count, mode, verify: repeat === 0 });
          assert.deepEqual(errors, []);
          const unique = mode === 'shared' ? 1 : count;
          const expected = fixtures.variants.slice(0, unique).map(({ id, hash, bytes }) => ({ id, hash, bytes }));
          assert.deepEqual(batch.jobs.map(({ id, hash, bytes }) => ({ id, hash, bytes })), expected);
          assert.deepEqual(batch.liveInstances, mode === 'shared' ? [count] : Array(count).fill(1));
          assert.equal(batch.models.length, count);
          for (const [index, model] of batch.models.entries()) {
            assert.equal(model.hash, expected[mode === 'shared' ? 0 : index].hash);
            assert.deepEqual(geometry(model), geometry(reference), 'Model geometry differs from the Studio import');
            assert.equal(model.activeMeshes, model.geometries, 'All model parts must be active in the rendered frame');
          }
          for (const key of geometryKeys) assert.equal(batch.output[key], reference[key] * unique, `Unexpected unique ${key}`);
          if (batch.fingerprints) {
            assert.equal(batch.fingerprints.length, unique);
            batch.fingerprints.forEach((fingerprint, index) => {
              const { hash } = expected[index];
              assert.equal(fingerprint.geometry, knightFingerprint.geometry, 'Geometry values or material ranges changed');
              if (!presetColors.has(hash)) presetColors.set(hash, fingerprint.color);
              assert.equal(fingerprint.color, presetColors.get(hash), 'A palette variant changed between batches');
            });
            assert.equal(new Set(batch.fingerprints.map(item => item.color)).size, unique, 'A palette variant did not affect vertex colors');
          }
          assert.deepEqual(batch.afterDisposal, batch.baseline, 'Batch disposal changed the baseline scene');
          assert.equal(batch.remainingInstances, 0);
          const label = `batch-${mode}-${count}`;
          measure(sample, label, batch, ['compiledAt', 'templatesReadyAt', 'acceptedAt', 'readyRenderAt']);
          sample(`${label}.templateBuildMs`, batch.templatesReadyAt - batch.compiledAt);
          sample(`${label}.instantiateMs`, batch.acceptedAt - batch.templatesReadyAt);
          sample(`${label}.disposeMs`, batch.disposedAt - batch.disposeStartedAt);
          for (const key of ['cloneMs', 'meshingMs', 'partitionMs', 'submitMs']) {
            sample(`${label}.${key}`, batch.jobs.reduce((total, job) => total + job.timing[key], 0));
          }
          const { input, frames, gpu, longTasks, longTasksSupported } = batch.load;
          assert.ok(input?.renderedAt >= input?.handledAt, 'Trusted keyboard input did not reach a rendered frame');
          const inputQueuedDuringBuild = input.at >= batch.startedAt && input.at <= batch.acceptedAt;
          sample(`${label}.inputToRenderMs`, input.renderedAt - input.at);
          if (inputQueuedDuringBuild) sample(`${label}.queuedInputToRenderMs`, input.renderedAt - input.at);
          const gaps = frames.flatMap(frame => frame.intervalMs === undefined ? [] : [frame.intervalMs]);
          assert.ok(gaps.length);
          sample(`${label}.maxFrameGapMs`, Math.max(...gaps));
          sample(`${label}.missed60HzSlots`, gaps.reduce((total, gap) => total + Math.max(0, Math.round(gap * 60 / 1000) - 1), 0));
          for (const frame of frames) sample(`${label}.sceneRenderMs`, frame.sceneMs);
          for (const frame of gpu) if (frame.start >= batch.acceptedAt) sample(`${label}.gpuFrameMs`, frame.gpuMs);
          if (longTasksSupported) {
            sample(`${label}.longTasks`, longTasks.length);
            sample(`${label}.longTaskMs`, longTasks.reduce((total, entry) => total + entry.durationMs, 0));
          }
          const inputBytes = batch.jobs.reduce((total, job) => total + job.bytes, 0);
          const voxels = batch.jobs.reduce((total, job) => total + job.voxels, 0);
          assert.equal(voxels, reference.voxels * unique);
          if (repeat === 0) cases.push({ mode, count, inputBytes, voxels, ...batch.output });
          record({ block, operation: 'model-batch', repeat: repeat + 1, timeOrigin: batchTimeOrigin,
            inputBytes, voxels, ...batch, inputQueuedDuringBuild, correct: true });
        }
      }
    }
    return { block, imports: settings.imports, batchRepeats: settings.batchRepeats, cases };
  } finally {
    await context.close();
  }
}
