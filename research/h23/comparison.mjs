export class ContractError extends Error {
  constructor(kind, detail) {
    super(`${kind}: ${JSON.stringify(detail)}`);
    this.kind = kind;
    this.detail = detail;
  }
}

export function fail(kind, detail) {
  throw new ContractError(kind, detail);
}

export function comparePublication(expectedGeneration, packet) {
  if (packet.generation !== expectedGeneration) {
    fail('stale', { expected: expectedGeneration, actual: packet.generation });
  }
  return packet.geometry;
}

export function compareCase(backend, contract, { input, generation }, expected = contract.reference(input)) {
  const packet = backend.mesh(input, generation);
  try {
    const actual = comparePublication(generation, packet);
    return { ...contract.compare(input, actual, expected), executionPath: packet.path };
  } catch (error) {
    error.executionPath = packet.path;
    throw error;
  }
}
