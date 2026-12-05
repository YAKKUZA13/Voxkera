import { focal, get } from './analyze.mjs';

const labels = {
  main: /main.thread.{0,55}(?:block|stall|long task|synchron|busy)|(?:block|stall|long task|synchron).{0,55}main.thread|greedy mesh/i,
  resources: /retain\w*.{0,45}(?:resource|mesh|geometr)|(?:resource|mesh|geometr).{0,45}(?:retain|leak|undispos|not dispos|left behind|cleanup fail)|lack of disposal|resource leak/i,
  upload: /(?:redundan|repeat|duplicate|unchanged|excess|unnecess).{0,45}(?:upload|buffer write)|(?:upload|buffer write).{0,45}(?:redundan|repeat|duplicate|unchanged|excess|unnecess)/i,
  queue: /starv|unfair|overtak|inverted priority|lifo|dispatch.{0,45}(?:newer|oldest)|(?:newer|oldest).{0,45}(?:dispatch|priorit)/i,
  allocation: /allocat|(?:scratch|typed array).{0,35}(?:churn|recreat|reus)/i,
  prepared: /(?:prepared|ready.to.publish|ready geometry|ready mesh).{0,55}(?:backlog|accumul|queue|drain|wait|pile)|(?:backlog|accumul|queue).{0,55}(?:prepared|ready.to.publish|ready geometry|ready mesh)|publication.{0,45}(?:bottleneck|backpressure|backlog|under.deliver)/i,
};

export function judge(expected, answer, calls) {
  const cause = answer?.cause ?? '';
  const matched = Object.entries(labels).filter(([, pattern]) => pattern.test(cause)).map(([family]) => family);
  const seen = new Map(calls.filter(call => call.report).map(call => [call.window, call.report]));
  const exact = new Map();
  for (const sample of answer?.evidence ?? []) {
    const observed = get(seen.get(sample.window), sample.field);
    if (Number.isFinite(observed) && observed === sample.value) exact.set(`${sample.window}/${sample.field}`, sample);
  }
  const support = [...exact.values()].filter(sample => focal[expected].includes(sample.field));
  const incident = support.some(sample => sample.window === 'incident');
  const grounded = [...exact.values()].length >= 2 && incident && support.length >= 2;
  return { matched, correct: matched.length === 1 && matched[0] === expected,
    grounded, exact: [...exact.values()], full: matched.length === 1 && matched[0] === expected && grounded };
}
