import { z } from 'zod';
import { characterDesignSchema, parseDesign } from '../schema.mjs';
import { compileGeometry, geometrySchema } from './geometry/index.mjs';
import { compileWithDetail, detailSchema } from './detail/index.mjs';

// Only the base is edited by the visual search. Keep the selected features
// and the requested budget fixed throughout every retry.
export const designV2Schema = z.strictObject({
  kind: z.literal('character-design'),
  formatVersion: z.literal(2),
  base: characterDesignSchema,
  geometry: geometrySchema,
  detail: detailSchema.optional(),
});
export const designV2JsonSchema = () =>
  z.toJSONSchema(designV2Schema, { io: 'input', target: 'draft-2020-12' });

export function prepareDesignV2(input) {
  const design = designV2Schema.parse(input);
  const base = parseDesign(design.base);
  const build = (candidate, decorate) => compileGeometry(candidate, design.geometry, decorate);
  const compile = (candidate) =>
    design.detail ? compileWithDetail(candidate, design.detail, build) : build(candidate);
  return { base, compile };
}
export function compileDesignV2(input) {
  const { base, compile } = prepareDesignV2(input);
  return compile(base);
}
