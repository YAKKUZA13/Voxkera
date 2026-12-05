import assert from 'node:assert/strict';

// Rules are calibrated using only the calibration corpus. The judge never passes case labels here.
export const focal = {
  main: ['input.handlerWaitMs', 'input.longestTaskMs'],
  resources: ['ownership.meshesAfterCleanup', 'ownership.geometriesAfterCleanup'],
  upload: ['upload.calls', 'upload.bytes'],
  queue: ['scheduling.overtakes', 'scheduling.oldestWaitMs'],
  allocation: ['allocation.buffers', 'allocation.bytes'],
  prepared: ['publication.peakCount', 'publication.peakBytes', 'publication.longestWaitMs'],
};

export const get = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);

export function analyze(reports) {
  const matches = [];
  for (const [family, fields] of Object.entries(focal)) {
    const [baseline, incident, recovery] = ['baseline', 'incident', 'recovery']
      .map(window => fields.map(field => get(reports[window], field)));
    if (![...baseline, ...incident, ...recovery].every(Number.isFinite)) continue;
    const [a, b] = incident;
    const [r, s] = [Math.max(baseline[0], recovery[0]), Math.max(baseline[1], recovery[1])];
    const match = {
      main: a > r * 2 && b > s * 2 && a - r > 20,
      resources: a > r && b > s && r === 0 && s === 0,
      upload: a >= 4 * r && b >= 4 * s && incident[1] > 0,
      queue: a >= 2 && r === 0 && b - s > 20,
      allocation: a > 4 * r && b > 4 * s && r > 0,
      prepared: a >= 4 * r && b >= 4 * s && incident[2] > Math.max(baseline[2], recovery[2]) + 20,
    }[family];
    if (match) matches.push({ family, evidence: fields.slice(0, 2).map((field, index) => ({ window: 'incident', field, value: incident[index] })) });
  }
  return matches.length === 1 ? matches[0] : { family: 'undetermined', candidates: matches.map(match => match.family) };
}

export function verifyIntervention({ family, reports, reference }) {
  const [base, fault, recovery] = ['baseline', 'incident', 'recovery'].map(window => reports[window]);
  for (const actual of Object.values(reference)) {
    assert.deepEqual(actual.checksum, reference.baseline.checksum);
    assert.equal(actual.sceneRestored, true);
  }
  // Compare a direct witness of the mechanism, independently of the classifier thresholds.
  const witnesses = {
    main: () => [base.input.longestTaskMs, fault.input.longestTaskMs, recovery.input.longestTaskMs],
    resources: () => [base.ownership.geometriesAfterCleanup, fault.ownership.geometriesAfterCleanup, recovery.ownership.geometriesAfterCleanup],
    upload: () => [base.upload.calls, fault.upload.calls, recovery.upload.calls],
    queue: () => [base.scheduling.overtakes, fault.scheduling.overtakes, recovery.scheduling.overtakes],
    allocation: () => [base.allocation.bytes, fault.allocation.bytes, recovery.allocation.bytes],
    prepared: () => [base.publication.peakCount, fault.publication.peakCount, recovery.publication.peakCount],
  };
  const values = witnesses[family]();
  assert.ok(values.every(Number.isFinite));
  assert.ok(values[1] > Math.max(values[0], values[2]), `${family}: ${values}`);
  if (family === 'main') {
    const incident = reference.incident;
    const event = incident.engineInput.eventAt.value;
    const handler = incident.engineInput.handledAt.value;
    assert.ok(incident.longTasks.value.some(task => task.start <= event && task.start + task.durationMs >= handler - 2));
  }
  return values;
}
