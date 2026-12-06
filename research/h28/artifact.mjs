import { characterRecipeJsonSchema, characterShapeBounds } from '@voxkera/engine-recipe';
import { canonicalRecipeText, sha256 } from '../../research/e6/content-cache.mjs';
import { execute, format, irVersion, lower, options, planBytes, readSource } from './ir.mjs';

export const compilerVersion = 'h28-character-plan-1';
export const target = 'ts-le-f64-v1';
export const maxArtifactBytes = 4 * 1024 * 1024;
const maxSourceBytes = 1_000_000;
const magic = 0x38325856;
const encode = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });
const headerBytes = 16 + Object.keys(format).length * 4;
const align = num => Math.ceil(num / 8) * 8;
const variants = Object.keys(options);
let schemaPromise;
const schema = () => schemaPromise ??= sha256(canonicalRecipeText(characterRecipeJsonSchema()));
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const clock = () => performance.now();

class ArtifactError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function require(predicate, code) {
  if (!predicate) throw new ArtifactError(code);
}

function normalizedSource(source) {
  require(typeof source === 'string' && source.length <= maxSourceBytes && encode.encode(source).length <= maxSourceBytes, 'SourceBytes');
  return readSource(source);
}

async function identity(source, recipe, variant) {
  require(littleEndian && Object.hasOwn(options, variant), 'TargetOrVariant');
  const [schemaHash, rawHash, normalizedHash] = await Promise.all([
    schema(), sha256(source), sha256(canonicalRecipeText(recipe)),
  ]);
  return { compilerVersion, target, irVersion, variant, schemaHash, rawHash, normalizedHash };
}

function encodePlan(plan, binding) {
  const descriptor = encode.encode(JSON.stringify(binding));
  let size = align(headerBytes + descriptor.length);
  for (const array of Object.values(plan)) size = align(size + array.byteLength);
  require(size <= maxArtifactBytes, 'ArtifactBytes');
  const blob = new Uint8Array(size);
  const header = new DataView(blob.buffer);
  header.setUint32(0, magic, true);
  header.setUint32(4, irVersion, true);
  header.setUint32(8, variants.indexOf(binding.variant), true);
  header.setUint32(12, descriptor.length, true);
  blob.set(descriptor, headerBytes);
  let offset = align(headerBytes + descriptor.length);
  Object.values(plan).forEach((view, index) => {
    header.setUint32(16 + index * 4, view.byteLength, true);
    blob.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), offset);
    offset = align(offset + view.byteLength);
  });
  return blob;
}

function readPlan(blob, binding) {
  require(blob.byteLength >= headerBytes && blob.byteLength <= maxArtifactBytes, 'ArtifactBytes');
  const header = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  require(header.getUint32(0, true) === magic && header.getUint32(4, true) === irVersion, 'FormatVersion');
  require(variants[header.getUint32(8, true)] === binding.variant, 'VariantMismatch');
  const descriptorLength = header.getUint32(12, true);
  require(descriptorLength <= 1024 && headerBytes + descriptorLength <= blob.byteLength, 'DescriptorBounds');
  let descriptor;
  try { descriptor = JSON.parse(decode.decode(blob.subarray(headerBytes, headerBytes + descriptorLength))); }
  catch { throw new ArtifactError('DescriptorEncoding'); }
  require(descriptor && Object.keys(descriptor).length === Object.keys(binding).length &&
    Object.keys(binding).every(key => descriptor[key] === binding[key]), 'IdentityMismatch');

  let offset = align(headerBytes + descriptorLength);
  const plan = Object.fromEntries(Object.entries(format).map(([field, Typed], index) => {
    const bytes = header.getUint32(16 + index * 4, true);
    require(bytes % Typed.BYTES_PER_ELEMENT === 0 && offset + bytes <= blob.byteLength, 'PayloadBounds');
    const view = new Typed(blob.buffer, blob.byteOffset + offset, bytes / Typed.BYTES_PER_ELEMENT);
    offset = align(offset + bytes);
    return [field, view];
  }));
  require(offset === blob.byteLength, 'TrailingBytes');
  return plan;
}

function boundsMatch(list, offset, expected) {
  return expected.every((value, i) => Object.is(value, list[offset + i]));
}

function monotone(values, last) {
  return values[0] === 0 && values.at(-1) === last && values.every((value, index) => !index || value >= values[index - 1]);
}

function validatePlan(normalized, plan, variant) {
  const { recipe } = normalized;
  const { axes } = options[variant];
  const count = plan.opcodes.length;
  const programs = plan.programStarts.length - 1;
  require(programs > 0 && programs <= recipe.parts.length && plan.partPrograms.length === recipe.parts.length &&
    plan.programStarts.length === programs + 1 && monotone(plan.programStarts, count) &&
    plan.materials.length === count && plan.bounds.length === count * 6 && plan.parameters.length === count * 6 &&
    plan.termStarts.length === count + 1 && monotone(plan.termStarts, plan.terms.length), 'ArrayShape');
  require(new Set(plan.partPrograms).size === programs && plan.partPrograms.every(index => index < programs), 'ProgramIndex');
  const palettes = new Map(recipe.palette.map(({ id }, index) => [id, index]));
  for (const [part, program] of plan.partPrograms.entries()) {
    const span = recipe.parts[part].shapes;
    require(plan.programStarts[program + 1] - plan.programStarts[program] === span.length, 'ProgramLength');
    for (const [index, shape] of span.entries()) {
      const row = plan.programStarts[program] + index;
      const isEllipsoid = shape.kind === 'ellipsoid';
      const { min, max } = characterShapeBounds(shape);
      require(plan.opcodes[row] === Number(isEllipsoid) && plan.materials[row] === palettes.get(shape.color), 'OpcodeOrMaterial');
      require(boundsMatch(plan.bounds, row * 6, [...min, ...max]), 'ShapeBounds');
      require(boundsMatch(plan.parameters, row * 6, isEllipsoid ? [...shape.center, ...shape.radii] : [0, 0, 0, 0, 0, 0]), 'ShapeParameters');
      let offset = plan.termStarts[row];
      if (axes && isEllipsoid) for (let axis = 0; axis < 3; axis++) {
        for (let value = min[axis]; value <= max[axis]; value++) {
          const expected = ((value - shape.center[axis]) / shape.radii[axis]) ** 2;
          require(plan.terms[offset++] === expected, 'AxisTerm');
        }
      }
      require(offset === plan.termStarts[row + 1], 'AxisTermLength');
    }
  }
}

export async function buildArtifact(source, variant, signal) {
  signal?.throwIfAborted();
  const { normalized, ...stages } = normalizedSource(source);
  if (!normalized.ok) return { result: normalized, ...stages };
  const binding = await identity(source, normalized.recipe, variant);
  signal?.throwIfAborted();
  const { plan, ...layout } = lower(normalized, variant);
  const bytes = encodePlan(plan, binding);
  const manifest = { ...binding, artifactSha256: await sha256(bytes) };
  signal?.throwIfAborted();
  return { bytes, manifest, ...stages, ...layout };
}

export async function compileArtifact(source, variant, artifact, signal) {
  signal?.throwIfAborted();
  let normalized, stages;
  ({ normalized, ...stages } = normalizedSource(source));
  if (!normalized.ok) return { result: normalized, ...stages, path: 'input-rejected' };
  const began = clock();
  let plan, path = 'artifact', reason;
  try {
    require(artifact?.bytes instanceof Uint8Array && artifact.bytes.byteLength <= maxArtifactBytes, 'ArtifactBytes');
    const binding = await identity(source, normalized.recipe, variant);
    const blob = artifact.bytes.slice();
    const manifest = artifact.manifest;
    require(manifest && Object.keys(binding).every(key => manifest[key] === binding[key]), 'ManifestIdentity');
    require(await sha256(blob) === manifest.artifactSha256, 'ArtifactDigest');
    signal?.throwIfAborted();
    const candidate = readPlan(blob, binding);
    validatePlan(normalized, candidate, variant);
    plan = candidate;
  } catch (error) {
    if (!(error instanceof ArtifactError)) throw error;
    path = 'fallback';
    reason = error.code;
  }
  const validatedAt = clock();
  plan ??= lower(normalized, variant).plan;
  const prepared = clock();
  const result = execute(normalized, plan, signal);
  return { result, path, reason, ...stages, artifactValidationMs: validatedAt - began,
    fallbackLowerMs: prepared - validatedAt, executionMs: clock() - prepared, irBytes: planBytes(plan) };
}

function topologyKey(recipe) {
  return JSON.stringify([recipe.palette.map(item => item.id), recipe.parts.map(part => part.shapes)],
    (_, value) => typeof value === 'number' && Object.is(value, -0) ? '-0' : value);
}

export class CompilerCache {
  #entries = new Map();
  #bytes = 0;
  #hits = 0;
  #misses = 0;
  #evicted = 0;
  #closed = false;
  #limits;
  constructor({ maxEntries = 16, maxBytes = 4 * 1024 * 1024, topology = false } = {}) {
    require(Number.isInteger(maxEntries) && maxEntries >= 1 && maxEntries <= 128 &&
      Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes <= 16 * 1024 * 1024, 'CacheBudget');
    this.#limits = { maxEntries, maxBytes, topology };
  }

  stats() {
    return { entries: this.#entries.size, logicalBytes: this.#bytes, hits: this.#hits, misses: this.#misses, evicted: this.#evicted };
  }

  close() {
    this.#entries.clear();
    this.#bytes = 0;
    this.#closed = true;
  }

  async compile(source, variant, signal) {
    signal?.throwIfAborted();
    require(!this.#closed, 'CacheClosed');
    require(Object.hasOwn(options, variant), 'TargetOrVariant');
    const began = clock();
    require(typeof source === 'string' && source.length <= maxSourceBytes, 'SourceBytes');
    const sourceBytes = encode.encode(source).length;
    require(sourceBytes <= maxSourceBytes, 'SourceBytes');
    let normalized, stage, key;
    if (this.#limits.topology) {
      ({ normalized, ...stage } = readSource(source));
      if (!normalized.ok) return { result: normalized, ...stage, path: 'input-rejected' };
      key = `${variant}:${topologyKey(normalized.recipe)}`;
    } else key = `${variant}:${await sha256(source)}`;
    signal?.throwIfAborted();
    require(!this.#closed, 'CacheClosed');
    const keyMs = clock() - began;
    const previous = this.#entries.get(key);
    if (previous) {
      this.#hits++;
      this.#entries.delete(key);
      this.#entries.set(key, previous);
      const started = clock();
      const result = execute(normalized ?? structuredClone(previous.normalized), previous.plan, signal);
      return { result, path: 'cache-hit', keyMs, ...stage, passes: stage?.passes ?? 0, executionMs: clock() - started,
        irBytes: planBytes(previous.plan) };
    }
    this.#misses++;
    if (!normalized) ({ normalized, ...stage } = readSource(source));
    if (!normalized.ok) return { result: normalized, ...stage, keyMs, path: 'input-rejected' };
    const { plan, ...layout } = lower(normalized, variant);
    const bytes = planBytes(plan) + encode.encode(key).byteLength +
      (this.#limits.topology ? 0 : encode.encode(JSON.stringify(normalized.recipe)).byteLength);
    if (bytes <= this.#limits.maxBytes) {
      while (this.#entries.size && (this.#entries.size >= this.#limits.maxEntries || this.#bytes + bytes > this.#limits.maxBytes)) {
        const [oldKey, old] = this.#entries.entries().next().value;
        this.#entries.delete(oldKey);
        this.#bytes -= old.bytes;
        this.#evicted++;
      }
      this.#entries.set(key, { plan, normalized: this.#limits.topology ? null : structuredClone(normalized), bytes });
      this.#bytes += bytes;
    }
    const started = clock();
    const result = execute(normalized, plan, signal);
    return { result, path: 'cache-miss', keyMs, ...stage, ...layout, executionMs: clock() - started };
  }
}
