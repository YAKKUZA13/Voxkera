import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const counts = [1, 4, 16];
const geometryKeys = ['geometries', 'vertices', 'triangles', 'geometryBytes'];
const geometry = result => Object.fromEntries(geometryKeys.map(key => [key, result[key]]));

export function modelFixtures(bytes) {
  const parsed = loadCharacterRecipe(bytes.toString('utf8'));
  assert.ok(parsed.ok, JSON.stringify(parsed.errors));
  assert.equal(parsed.recipe.id, 'black-gold-knight');
  const canonicalHash = sha256(JSON.stringify(parsed.recipe, null, 2) + '\n');
  const variants = Array.from({ length: Math.max(...counts) }, (_, index) => {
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
      const studio = await page.evaluate(() => window.__voxkeraDiagnostics());
      const resources = { meshes: studio.meshes, nodes: studio.nodes, materials: studio.materials, geometries: studio.geometries };
      studioBaseline ??= resources;
      assert.deepEqual(resources, studioBaseline, 'Studio resources changed across knight imports');
      measure(sample, 'knight-import', modelImport, ['fileReadAt', 'compiledAt', 'mountedAt', 'acceptedAt', 'readyRenderAt']);
      record({ block, operation: 'knight-import', inputHash: fixtures.sourceHash, sourceHash,
        timeOrigin: importTimeOrigin, ...modelImport, resources, correct: true });
    }

    await page.goto(`${origin}/?model-benchmark=batch`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__voxkeraModelBatch !== undefined);
    await page.evaluate(texts => window.__voxkeraModelBatch.setSources(texts), fixtures.variants.map(value => value.text));
    const batchTimeOrigin = await page.evaluate(() => window.__voxkeraModelBatch.timeOrigin);
    const cases = [];
    for (let repeat = 0; repeat < settings.batchRepeats; repeat++) {
      for (let offset = 0; offset < counts.length; offset++) {
        const count = counts[(offset + repeat + block - 1) % counts.length];
        const modes = (repeat + block) % 2 ? ['shared', 'unique'] : ['unique', 'shared'];
        for (const mode of modes) {
          const batch = await page.evaluate(({ count, mode }) => window.__voxkeraModelBatch.run(count, mode), { count, mode });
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
          assert.deepEqual(batch.afterDisposal, batch.baseline, 'Batch disposal changed the baseline scene');
          assert.equal(batch.remainingInstances, 0);
          const label = `batch-${mode}-${count}`;
          measure(sample, label, batch, ['compiledAt', 'templatesReadyAt', 'acceptedAt', 'readyRenderAt']);
          sample(`${label}.templateBuildMs`, batch.templatesReadyAt - batch.compiledAt);
          sample(`${label}.instantiateMs`, batch.acceptedAt - batch.templatesReadyAt);
          sample(`${label}.disposeMs`, batch.disposedAt - batch.disposeStartedAt);
          const inputBytes = batch.jobs.reduce((total, job) => total + job.bytes, 0);
          const voxels = batch.jobs.reduce((total, job) => total + job.voxels, 0);
          assert.equal(voxels, reference.voxels * unique);
          if (repeat === 0) cases.push({ mode, count, inputBytes, voxels, ...batch.output });
          record({ block, operation: 'model-batch', repeat: repeat + 1, timeOrigin: batchTimeOrigin,
            inputBytes, voxels, ...batch, correct: true });
        }
      }
    }
    return { block, imports: settings.imports, batchRepeats: settings.batchRepeats, cases };
  } finally {
    await context.close();
  }
}
