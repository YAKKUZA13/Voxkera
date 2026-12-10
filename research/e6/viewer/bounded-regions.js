import { getCharacterTemplateFootprint } from '@voxkera/voxel-babylon';
import { ResourceLeaseCache } from '../resource-leases.mjs';

/** Source entries are indexed by region. Only the active region owns actor leases. */
export function createBoundedRegions(manifest, load) {
  const source = new Map(), regions = new Map();
  for (const asset of manifest.assets) source.set(asset.sha256, asset);
  for (const item of manifest.instances) {
    let region = regions.get(item.zone);
    if (!region) regions.set(item.zone, region = []);
    region.push(item);
  }
  const byId = new Map(manifest.assets.map(asset => [asset.id, asset.sha256]));
  const cache = new ResourceLeaseCache(async (hash, signal) => {
    const asset = source.get(hash);
    const template = await load(asset, signal);
    return {
      value: template,
      costBytes: asset.bytes + getCharacterTemplateFootprint(template).geometryBytes,
      inUse: () => template.liveInstances > 0,
      dispose: () => template.dispose(),
    };
  }, { maxEntries: 64, maxPending: 6, maxBytes: 32 * 1024 * 1024 });
  let generation = 0, closed = false, live = [], staging = [];
  let turn = Promise.resolve();
  const release = entries => {
    for (const { instance, lease } of entries) {
      instance?.dispose();
      lease.release();
    }
  };
  const assertCurrent = generationAtStart => {
    if (generationAtStart !== generation) throw new DOMException('Region was superseded', 'AbortError');
  };
  async function activate(zone, current) {
      assertCurrent(current);
      const items = regions.get(zone) ?? [];
      const next = staging = [];
      try {
        for (let offset = 0; offset < items.length; offset += 6) {
          assertCurrent(current);
          const batch = items.slice(offset, offset + 6).map(item => {
            const entry = { item, lease: cache.acquire(byId.get(item.assetId)), instance: undefined };
            next.push(entry);
            return entry;
          });
          const settled = await Promise.allSettled(batch.map(async entry => {
            const template = await entry.lease.ready;
            assertCurrent(current);
            entry.instance = template.instantiate();
            entry.instance.root.setEnabled(false);
            entry.instance.root.position.set(...entry.item.position);
          }));
          const failed = settled.find(item => item.status === 'rejected');
          if (failed) throw failed.reason;
        }
        assertCurrent(current);
        release(live);
        for (const { instance } of next) instance.root.setEnabled(true);
        live = next;
        return live.map(entry => entry.instance);
      } catch (error) {
        release(next);
        throw error;
      } finally {
        staging = [];
      }
  }
  return {
    async activate(zone) {
      if (closed) throw new DOMException('Regions are closed', 'AbortError');
      const current = ++generation;
      release(staging);
      const next = turn.then(() => activate(zone, current));
      turn = next.catch(() => {});
      return next;
    },
    stats() { return { ...cache.stats(), activeInstances: live.length }; },
    close() {
      if (closed) return;
      closed = true;
      generation++;
      release(staging);
      release(live);
      live = [];
      cache.close();
    },
  };
}
