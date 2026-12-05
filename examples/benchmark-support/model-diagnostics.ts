export type DiagnosticValue<T> =
  | { status: 'measured'; value: T }
  | { status: 'unavailable' | 'not-applicable' };

const measured = <T>(value: T | undefined): DiagnosticValue<T> =>
  value === undefined ? { status: 'unavailable' } : { status: 'measured', value };
const time = (value: number | undefined): DiagnosticValue<number> =>
  measured(Number.isFinite(value) ? value : undefined);
const interval = (from: number | undefined, to: number | undefined) =>
  time(from === undefined || to === undefined ? undefined : to - from);
const notApplicable = { status: 'not-applicable' } as const;

export type DiagnosticRevision = { commit: string; dirty: boolean };
export type ModelBatchMode = 'unique' | 'shared';
export type PipelineMode = 'sync' | 'worker-2' | 'worker-4';
type PipelineState = {
  waiting: number; preparing: number; preparedCount: number; preparedBytes: number;
  sourceBytes: number; reservedBytes: number; spawning: number;
  publication: { queuedSteps: number };
};

export type ModelJobObservation = {
  model: string;
  compileMs: number;
  compileStartedAt?: number;
  compileEndedAt?: number;
  meshMs?: number;
  packMs?: number;
  cloneMs?: number;
  submitMs?: number;
  templateWaitMs?: number;
  spawnWaitMs?: number;
  spawnCpuMs?: number;
  templateReadyAt?: number;
  spawnReadyAt?: number;
  worker?: {
    dispatchedAt: number; preparedAt: number; queueMs: number;
    transportMs: number; inputBytes: number; outputBytes: number;
  };
};

export type ModelBatchObservation = {
  batch: ModelBatchMode;
  count: number;
  pipeline: PipelineMode;
  timeOrigin: number;
  outcome: 'completed' | 'cancelled' | 'failed';
  failure?: string;
  startedAt: number;
  acceptedAt?: number;
  readyAt?: number;
  settledAt: number;
  requestedInputPhase: string;
  observedInputPhase?: string;
  load?: {
    input?: { at: number; handledAt: number; renderedAt?: number };
    longTasks: { start: number; durationMs: number }[];
    longTasksSupported: boolean;
  };
  jobs: readonly (ModelJobObservation | undefined)[];
  pipelineAtStart?: PipelineState;
  pipelineAtSettlement?: PipelineState;
};

function pipelineState(state: PipelineState | undefined) {
  if (!state) return notApplicable;
  return measured({
    waiting: state.waiting, preparing: state.preparing, preparedCount: state.preparedCount,
    preparedBytes: state.preparedBytes, sourceBytes: state.sourceBytes, reservedBytes: state.reservedBytes,
    spawning: state.spawning, awaitingPublication: state.publication.queuedSteps,
  });
}

export function modelDiagnosticsReport(operationId: string, revision: DiagnosticRevision | undefined, data: ModelBatchObservation) {
  const { batch, count, pipeline, timeOrigin, outcome, failure, startedAt, acceptedAt, readyAt, settledAt, load } = data;
  const input = load?.input;
  function reportJob(job: ModelJobObservation | undefined, index: number) {
    if (!job) return { index, status: 'unavailable' as const };
    const worker = job.worker;
    return {
      index, status: 'measured' as const, model: job.model,
      queue: pipeline === 'sync' ? notApplicable : worker ? measured({
        enqueuedAt: worker.dispatchedAt - worker.queueMs - timeOrigin,
        dispatchedAt: worker.dispatchedAt - timeOrigin, durationMs: worker.queueMs,
      }) : measured(undefined),
      preparation: {
        compileMs: time(job.compileMs), meshMs: time(job.meshMs), packMs: time(job.packMs),
        compileStartedAt: time(job.compileStartedAt), compileEndedAt: time(job.compileEndedAt),
        cloneMs: pipeline === 'sync' ? time(job.cloneMs) : notApplicable,
      },
      transport: pipeline === 'sync' ? notApplicable : worker ? measured({
        receivedAt: worker.preparedAt - timeOrigin, durationMs: worker.transportMs,
        inputBytes: worker.inputBytes, outputBytes: worker.outputBytes,
      }) : measured(undefined),
      publication: {
        templateCpuMs: time(job.submitMs), templateWaitMs: pipeline === 'sync' ? notApplicable : time(job.templateWaitMs),
        spawnCpuMs: time(job.spawnCpuMs), spawnWaitMs: pipeline === 'sync' ? notApplicable : time(job.spawnWaitMs),
        templateReadyAt: time(job.templateReadyAt), spawnReadyAt: time(job.spawnReadyAt),
      },
    };
  }
  return {
    version: 1 as const, operationId, revision: measured(revision),
    scenario: { batch, count }, pipeline, outcome, failure: failure ?? null,
    clock: { source: 'performance.timeOrigin' as const, unit: 'ms' as const, timeOrigin },
    timeline: { startedAt, acceptedAt: time(acceptedAt), readyAt: time(readyAt), settledAt },
    input: {
      requestedPhase: data.requestedInputPhase, observedPhase: measured(data.observedInputPhase),
      eventAt: time(input?.at), handledAt: time(input?.handledAt), renderedAt: time(input?.renderedAt),
      handlerWaitMs: interval(input?.at, input?.handledAt), inputToFrameMs: interval(input?.at, input?.renderedAt),
    },
    longTasks: measured(load?.longTasksSupported ? load.longTasks : undefined),
    queue: { start: pipelineState(data.pipelineAtStart), settlement: pipelineState(data.pipelineAtSettlement) },
    jobs: Array.from({ length: batch === 'shared' ? 1 : count }, (_, index) => reportJob(data.jobs[index], index)),
  };
}

export type ModelDiagnosticsReport = ReturnType<typeof modelDiagnosticsReport>;
