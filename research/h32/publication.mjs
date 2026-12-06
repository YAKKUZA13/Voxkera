export function createPublication(context) {
  const attempts = [];
  let drawCalls = 0;
  return {
    attempts,
    admit({ packet, entry, world, status, generation, requiresDevice = true }) {
      let reason = null;
      if (requiresDevice && context.state.lost) reason = 'device-lost';
      else if (status && status[6] !== generation) reason = 'generation-mismatch';
      else if (world && !world.isCurrent(packet.id, packet.dependencies)) reason = 'stale-halo';
      else if (status?.[5]) reason = 'face-overflow';
      const record = { chunk: packet?.id ?? null, generation, accepted: reason === null, reason };
      attempts.push(record);
      return reason === null ? entry : null;
    },
    draw(encoder, entries, options) {
      const accepted = entries.filter(Boolean);
      if (!accepted.length) return 0;
      const count = context.renderer.draw(encoder, accepted, options);
      drawCalls += count;
      return count;
    },
    get drawCalls() { return drawCalls; },
  };
}
