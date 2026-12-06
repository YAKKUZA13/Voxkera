const values = (rows, key) => rows.map(row => row.metrics?.[key]).filter(Number.isFinite);

export function stats(input) {
  const sorted = input.toSorted((a, b) => a - b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { n: sorted.length, p50: at(.50), p95: at(.95), p99: at(.99), max: sorted.at(-1) ?? null };
}

function effect(reference, candidate, name, quantile) {
  const base = Map.groupBy(reference, row => row.block);
  const treatment = Map.groupBy(candidate, row => row.block);
  const blocks = [];
  for (const [id, source] of base) {
    const a = stats(values(source, name))[quantile];
    const b = stats(values(treatment.get(id) ?? [], name))[quantile];
    if (a !== null && b !== null) blocks.push({ id, baseline: a, candidate: b, ratio: b > 0 ? a / b : null,
      percentChange: a > 0 ? (b / a - 1) * 100 : null });
  }
  return { quantile, blocks, better: blocks.filter(block => block.candidate < block.baseline).length,
    ratio: stats(blocks.map(block => block.ratio).filter(Number.isFinite)),
    percentChange: stats(blocks.map(block => block.percentChange).filter(Number.isFinite)) };
}

export function summarize(rows, config) {
  const success = rows.filter(row => row.outcome === 'completed');
  const measurements = success.filter(row => row.metrics && row.phase !== 'cold');
  const scenarios = [];
  for (const [scenario, records] of Map.groupBy(measurements, row => row.scenario)) {
    const baseline = records.filter(row => row.variant === 'chunk');
    const variants = {};
    for (const [name, group] of Map.groupBy(records, row => row.variant)) {
      const keys = new Set(group.flatMap(row => Object.keys(row.metrics)));
      variants[name] = { trials: group.length, metrics: Object.fromEntries([...keys].map(key => [key, stats(values(group, key))])) };
      if (name !== 'chunk' && name !== 'default') {
        variants[name].vsChunk = Object.fromEntries([
          ['readyMs', 'p95'], ['editReadyMs', 'p95'], ['fullReadyMs', 'p95'], ['inputFrameMs', 'p95'],
          ['inputWorkFrameMs', 'p95'], ['outsideInputFrameMs', 'p95'],
          ['maxFrameGapMs', 'p95'], ['glPeakBytes', 'p95'], ['glUploadBytes', 'p50'], ['transferBytes', 'p50'],
          ['meshCpuMs', 'p50'], ['drawCalls', 'p50'],
        ].filter(([key]) => keys.has(key)).map(([key, quantile]) => [key, effect(baseline, group, key, quantile)]));
      }
    }
    scenarios.push({ scenario, variants });
  }
  const correctness = success.filter(row => row.proof || row.details || row.detail || row.output?.audit);
  return {
    revision: config.revision, environmentId: config.environmentId, campaign: config.campaign,
    expectedBlocks: config.blocks, repeats: config.repeats, rows: rows.length, completed: success.length,
    failed: rows.filter(row => row.outcome !== 'completed').map(({ error, ...row }) =>
      ({ variant: row.variant, scenario: row.scenario, block: row.block, trial: row.trial, error })),
    correctness: { checked: correctness.length, phases: Object.fromEntries([...Map.groupBy(correctness, row => row.scenario)]
      .map(([scenario, samples]) => [scenario, samples.length])) },
    scenarios, missingMetrics: {
      displayedFrame: 'Browser scene render completion rather than display-present time',
      processMemory: 'Only logical GL and published/packet bytes in measured loop',
      compactionMs: 'Mask allocates and merges a full packet. Brick does not compact. No relocation pass',
      cpuAllocationTotal: 'GL buffer create/delete only. JavaScript heap allocations not attributed by operation',
    },
  };
}
