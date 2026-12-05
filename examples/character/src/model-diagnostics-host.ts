import { modelDiagnosticsReport, type DiagnosticRevision, type ModelBatchObservation,
  type ModelDiagnosticsReport } from '../../benchmark-support/model-diagnostics.js';
import type { createModelBenchmark } from './model-benchmark.js';
import './model-diagnostics.css';

declare const __VOXKERA_MODEL_DIAGNOSTICS_REVISION__: DiagnosticRevision | null;

type Benchmark = ReturnType<typeof createModelBenchmark>;
type ProfileRequest = { step: 'start' } | { step: 'stop'; operationId: string | null };
type ProfileReference = { samples: number; artifact: string };
type DiagnosticsWindow = Window & { __voxkeraModelCpuProfiler?: (request: ProfileRequest) => Promise<ProfileReference | null> };
type NativeTool = {
  name: string;
  description: string;
  inputSchema: object;
  annotations?: { readOnlyHint: true };
  execute(args: unknown, options?: { signal: AbortSignal }): unknown;
};
type NativeContext = { registerTool(tool: NativeTool, options: { signal: AbortSignal }): unknown };

const scenarios = ['unique-16', 'shared-16'] as const;
const emptySchema = { type: 'object', properties: {}, additionalProperties: false };
const scenarioSchema = { type: 'object', properties: { scenario: { type: 'string', enum: scenarios } },
  required: ['scenario'], additionalProperties: false };

export function mountModelDiagnostics(container: HTMLElement, enabled: boolean, webmcp: boolean,
  createBenchmark: (observe: (observation: ModelBatchObservation) => void) => Benchmark) {
  const profiler = (window as DiagnosticsWindow).__voxkeraModelCpuProfiler;
  const revision = __VOXKERA_MODEL_DIAGNOSTICS_REVISION__ ?? undefined;
  const lifetime = new AbortController();
  let latest: ModelDiagnosticsReport | undefined;
  let active: AbortController | undefined;
  let loaded = false;
  let sequence = 0;

  container.innerHTML = `
    <section class="model-diagnostics" aria-label="Runtime model diagnostics">
      <h2>Runtime model diagnostics</h2>
      <p data-model-diagnostics-status role="status">No completed operation yet.</p>
      <div data-model-diagnostics-controls>
        <label>Scenario <select data-model-diagnostics-scenario>
          <option value="unique-16">16 unique models</option>
          <option value="shared-16">16 instances, one template</option>
        </select></label>
        <p>Press D during generation to measure camera input.</p>
        <button type="button" data-model-diagnostics-run>Run benchmark</button>
        <button type="button" data-model-diagnostics-profile>Capture CPU profile</button>
        <button type="button" data-model-diagnostics-cancel>Cancel</button>
      </div>
      <pre aria-label="Operation report" tabindex="0" data-model-diagnostics-report></pre>
    </section>`;
  const panel = container.querySelector<HTMLElement>('.model-diagnostics')!;
  const status = panel.querySelector<HTMLElement>('[data-model-diagnostics-status]')!;
  const report = panel.querySelector<HTMLElement>('[data-model-diagnostics-report]')!;
  const runButton = panel.querySelector<HTMLButtonElement>('[data-model-diagnostics-run]')!;
  const profileButton = panel.querySelector<HTMLButtonElement>('[data-model-diagnostics-profile]')!;
  const cancelButton = panel.querySelector<HTMLButtonElement>('[data-model-diagnostics-cancel]')!;
  const scenarioSelect = panel.querySelector<HTMLSelectElement>('[data-model-diagnostics-scenario]')!;
  panel.querySelector<HTMLElement>('[data-model-diagnostics-controls]')!.hidden = !enabled;
  profileButton.hidden = !profiler;
  function syncControls() {
    runButton.disabled = profileButton.disabled = scenarioSelect.disabled = Boolean(active);
    cancelButton.disabled = !active || active.signal.aborted;
  }
  syncControls();

  const benchmark = createBenchmark(observation => {
    latest = modelDiagnosticsReport(`${observation.timeOrigin}-${++sequence}`, revision, observation);
    report.textContent = JSON.stringify(latest, null, 2);
    status.textContent = `Operation ${latest.outcome}.`;
  });

  async function loadSources() {
    if (loaded) return;
    const response = await fetch(new URL('characters/black-gold-knight.json', document.baseURI), { signal: lifetime.signal });
    if (!response.ok) throw new Error('Benchmark fixture is unavailable');
    const fixture = await response.json();
    await benchmark.setSources(Array.from({ length: 16 }, (_, index) => {
      const recipe = structuredClone(fixture);
      if (index) {
        recipe.id = `knight-variant-${String(index).padStart(2, '0')}`;
        recipe.palette.find((entry: { id: string }) => entry.id === 'armor').color[0] = (14 + index) / 100;
      }
      return JSON.stringify(recipe);
    }));
    loaded = true;
  }

  function getSnapshot() { return latest ? structuredClone(latest) : { error: 'no_operation' } as const; }
  function getInput() {
    return latest ? structuredClone({ version: latest.version, operationId: latest.operationId, clock: latest.clock, input: latest.input })
      : { error: 'no_operation' } as const;
  }
  function cancel() {
    if (!enabled) return { error: 'diagnostics_disabled' } as const;
    if (!active || active.signal.aborted) return { error: 'no_active_operation' } as const;
    active.abort(new DOMException('Benchmark cancelled', 'AbortError'));
    status.textContent = 'Cancelling…';
    syncControls();
    return { status: 'cancelling' } as const;
  }

  async function run(args: unknown, capture: boolean, external?: AbortSignal) {
    if (!enabled || lifetime.signal.aborted) return { error: 'diagnostics_disabled' } as const;
    if (active) return { error: 'operation_in_progress' } as const;
    if (capture && !profiler) return { error: 'cpu_profiler_unavailable' } as const;
    const scenario = args && typeof args === 'object' && Object.keys(args).length === 1 && 'scenario' in args ? args.scenario : undefined;
    if (scenario !== 'unique-16' && scenario !== 'shared-16') return { error: 'invalid_scenario' } as const;
    active = new AbortController();
    const signal = AbortSignal.any(external ? [active.signal, lifetime.signal, external] : [active.signal, lifetime.signal]);
    const previous = latest;
    syncControls();
    status.textContent = 'Operation running.';
    try {
      await loadSources();
      if (capture) await profiler!({ step: 'start' });
      let profile: ProfileReference | null = null;
      try {
        await benchmark.run(16, scenario === 'unique-16' ? 'unique' : 'shared', false, 'start', signal);
      } catch (error) {
        if (latest === previous) throw error;
      } finally {
        if (capture) profile = await profiler!({ step: 'stop', operationId: latest !== previous ? latest!.operationId : null });
      }
      const snapshot = getSnapshot();
      return capture ? { report: snapshot, profile } : snapshot;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Operation could not start.';
      return { error: 'operation_unavailable' } as const;
    } finally {
      active = undefined;
      syncControls();
    }
  }

  const tools = {
    get_pipeline_snapshot: getSnapshot,
    get_input_latency: getInput,
    run_benchmark: (args: unknown) => run(args, false),
    capture_cpu_profile: (args: unknown) => run(args, true),
    cancel_benchmark: cancel,
  };
  runButton.addEventListener('click', () => { void tools.run_benchmark({ scenario: scenarioSelect.value }); });
  profileButton.addEventListener('click', () => { void tools.capture_cpu_profile({ scenario: scenarioSelect.value }); });
  cancelButton.addEventListener('click', cancel);

  const context = (document as Document & { modelContext?: NativeContext }).modelContext;
  if (webmcp && context) {
    const definitions: NativeTool[] = [
      { name: 'get_pipeline_snapshot', description: 'Read the latest settled runtime model operation.',
        inputSchema: emptySchema, annotations: { readOnlyHint: true }, execute: getSnapshot },
      { name: 'get_input_latency', description: 'Read input timings for the latest runtime model operation.',
        inputSchema: emptySchema, annotations: { readOnlyHint: true }, execute: getInput },
    ];
    if (enabled) definitions.push({ name: 'run_benchmark', description: 'Run one model batch and read its operation report.',
      inputSchema: scenarioSchema, execute: (args, options) => run(args, false, options?.signal) });
    if (enabled && profiler) definitions.push({ name: 'capture_cpu_profile', description: 'Repeat a model batch with CPU profiling.',
      inputSchema: scenarioSchema, execute: (args, options) => run(args, true, options?.signal) });
    for (const definition of definitions) {
      void Promise.resolve().then(() => {
        if (!lifetime.signal.aborted) return context.registerTool(definition, { signal: lifetime.signal });
      }).catch(error => {
        if (!lifetime.signal.aborted) status.textContent = `WebMCP registration failed: ${String(error)}`;
      });
    }
  }
  return { benchmark, tools, dispose: () => lifetime.abort(new DOMException('Diagnostics disposed', 'AbortError')) };
}
