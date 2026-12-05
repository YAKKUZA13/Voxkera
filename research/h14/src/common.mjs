export const WORDS = 7;
export const READY = 0;
export const GO = 1;
export const PROBE = 2;
export const now = () => performance.timeOrigin + performance.now();

export function spin(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {}
}

function word(lane, seq, index) {
  return Math.imul((lane + 1) * 131071 + seq * 11 + index, 0x9e3779b9) >>> 0;
}

export function packet(lane, seq, start) {
  return [lane, seq, start, word(lane, seq, 0), word(lane, seq, 1), word(lane, seq, 2), word(lane, seq, 3)];
}

export function verifyPacket(value, lane, seq) {
  return value.length === WORDS && value[0] === lane && value[1] === seq && Number.isFinite(value[2]) &&
    value[3] === word(lane, seq, 0) && value[4] === word(lane, seq, 1) &&
    value[5] === word(lane, seq, 2) && value[6] === word(lane, seq, 3);
}

export function observer(lanes, workMs) {
  const counts = Array(lanes).fill(0);
  const latencies = [];
  const depths = [];
  let finishedAt = 0;
  return {
    next(value, depth) {
      const receivedAt = now();
      const p = value[0];
      if (!Number.isInteger(p) || p < 0 || p >= lanes || !verifyPacket(value, p, counts[p])) {
        throw new Error('Invalid, duplicate or out-of-order packet');
      }
      if (counts[p] % 8 === 0) {
        latencies.push([p, receivedAt - value[2]]);
        depths.push(depth);
      }
      counts[p]++;
      if (workMs) spin(workMs);
      finishedAt = now();
    },
    report: () => ({ counts, latencies, depths, finishedAt, drained: true }),
  };
}
