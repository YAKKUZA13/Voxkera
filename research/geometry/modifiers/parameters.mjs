import { z } from 'zod';
import { fail } from '../primitives.mjs';

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const definition = (type, numeric) =>
  z.strictObject({ id, type: z.literal(type), min: numeric, max: numeric, value: numeric });
const declarations = z
  .array(
    z.discriminatedUnion('type', [
      definition('integer', z.int()),
      definition('number', z.number()),
    ]),
  )
  .max(32);

// Only replace scalar references inside operations, in the private JSON.parse
// result. No expression language, dynamic property paths or external bindings.
export function resolveParameters(raw) {
  const parsed = declarations.safeParse(raw.parameters);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    fail('/parameters/' + first.path.join('/'), 'InvalidParameter', first.message);
  }
  const values = new Map();
  for (const [i, d] of parsed.data.entries()) {
    const path = '/parameters/' + i;
    if (values.has(d.id)) fail(path + '/id', 'DuplicateParameter', 'Parameter already declared');
    if (d.min > d.max) fail(path + '/max', 'ParameterRange', 'Reversed range');
    if (d.value < d.min || d.value > d.max)
      fail(path + '/value', 'ParameterRange', 'Outside inclusive range', {
        value: d.value,
        min: d.min,
        max: d.max,
      });
    values.set(d.id, d);
  }
  function visit(obj, path, depth) {
    if (!obj || typeof obj !== 'object') return;
    if (depth > 20) fail(path, 'InvalidEdit', 'Excessive data nesting');
    for (const [key, v] of Object.entries(obj)) {
      const where = path + '/' + key;
      if (v && typeof v === 'object' && Object.hasOwn(v, 'param')) {
        if (typeof v.param !== 'string' || Object.keys(v).length !== 1)
          fail(where, 'InvalidReference', 'Expected a single parameter name');
        const d = values.get(v.param);
        if (!d) fail(where, 'UnknownParameter', 'Missing parameter declaration');
        if (d.type === 'number' && !/\/knots\/\d+\/\d+$/.test(where))
          fail(where, 'ParameterType', 'Only Sweep knot components accept number');
        obj[key] = d.value;
      } else visit(v, where, depth + 1);
    }
  }
  visit(raw.operations, '/operations', 0);
  delete raw.parameters;
  return parsed.data;
}
