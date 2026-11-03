# Compiler, validation и диагностические контракты

## Validation layers

1. **Input gate:** ограничить размер bytes *до* parse; текущий `loadCharacterRecipe` проверяет `json.length` (JS code units), а HTTP/file bytes ограничивать отдельно до `readFile` в CLI. Reject invalid UTF-8 if relevant, enforce JSON object, finite numbers.
2. **Structural Zod:** `characterRecipeSchema` / generated draft 2020-12; `strictObject`, type/ranges/enum/array cardinality.
3. **Semantic:** unique IDs, roots, parent graph cycles, socket owners, palette references, clip track owners, key order, budgets; использовать `validateCharacterRecipe`, не fork logic.
4. **Compile:** `compileCharacterAsset` from voxel-core; actual generated cells/meshing boundaries; no empty meshes; stable result.
5. **Runtime validation:** Babylon template instantiation + attachments + animation time sampling + dispose in browser.
6. **Visual review:** отдельно; schema pass ≠ fidelity pass.

## Error model для CLI (предлагаемый)

```json
{
  "ok": false,
  "stage": "semantic",
  "errors": [
    {
      "code": "UnknownParent",
      "path": "/parts/2/parent",
      "severity": "error",
      "message": "Part references missing parent 'neck'",
      "suggestion": "Use an existing part id or add the parent"
    }
  ],
  "stats": null
}
```

**Важно:** `UnknownParent` — пример нового unified code, не заявление, что его уже выдаёт Voxkera. В P0 сохранять оригинальный `code` из `CharacterAssetIssue`, добавляя `stage`, `severity` только в CLI envelope. `path` по RFC6901 JSON Pointer (escape `~0`,`~1`); errors sorted by path/code при deterministic test.

## Compiler/correctness invariants

- Root exactly one; tree acyclic; all referenced IDs exist.
- Geometry with `box` has min<=max for each axis; voxel coordinates inclusive. Ellipsoid radii finite positive.
- Non-empty generated geometry; no overflow from enormous AABB; no exceeding candidate/meshing host ceilings.
- Referential integrity across palette, part, socket, clip, event.
- Deterministic result; same source and seed produce identical bytes or normalized geometry digest, given stable runtime and ordering.
- Animation `time>=0`, keys ascending, clip duration >0, key rotation radians.
- Never silently clamp bad inputs: error with JSON Pointer and explanation.

## Structural vs semantic schema separation

Zod-to-JSON Schema helps editors, but cannot enforce graph cycles, global budget from every shape or actual meshing cost. Therefore, exporting JSON Schema is insufficient: portable agent is advisory, executable agent calls both validators and compiler.

## Canonicalization

**Proposed:** versioned `canonicalizeCharacterRecipeV1` for stable diffs/hashes without changing semantics. Respect authored part ordering only if it influences compiled output; sort object keys, but NEVER reorder shape layers if `last color wins` and NEVER reorder animation keys. Preserve unused palette entries unless explicitly optimizer. Canonicalizer may change formatting, not geometry.

## Source maps / incremental compilation

Future Studio can map `partId/shapeIndex → JSON pointer` to turn click selection into source edits. Do not cache compiled mesh solely by recipe `id`; use SHA-256 of relevant subtree + compiler version + palette/material mapping + compile flags. Cache invalidation on pivot/part dependency changes. Start with full recompilation; incremental compile only if profiling justifies.

## Tests

Unit cases: invalid JSON, >1 MB text, depth/array-size caps, duplicate IDs, missing parent, cycles, sparse far apart shapes, empty ellipsoid rasterization, palette mismatch, clip bounds, float nonfinite (via object input), unknown fields, negative budget, off-by-one inclusive box, determinism 100 reruns. For every issue test path/code, no hang and bounded execution.

Fuzz cases: property-based generator of valid/invalid recipes, 1k+ randomized executions within CI budget, parser timeout and crash monitoring; execute only local code, no generated JS.

## API compatibility guardrails

- `loadCharacterRecipe` continues to return current union and not throw for malformed input.
- `characterRecipeJsonSchema` draft 2020-12 snapshot remains compatible.
- `compileCharacterAsset` is called through public package export.
- New tool-level `validateAnyAsset` MUST dispatch based on explicit out-of-band dialect or detecting *strictly validated* version fields; no ambiguous guessing.
