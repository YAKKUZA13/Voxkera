# RFC — Expressiveness roadmap: от двух примитивов к пригодному языку моделирования

**Status:** exploration / NOT approved implementation. Результаты исследования fidelity определят приоритет.

## Почему новый примитив должен быть осознанным

Сейчас `box` и `ellipsoid` — дешёвые и понятные primitive cells. Генерация может не воспроизводить хвосты, волосы, плащи, рога, кривые деревья. Наивное решение — тысячами tiny boxes или procedural TypeScript per asset — уничтожит компактность рецепта, повысит budget/latency, сделает Studio неудобным. Вместо этого требуется небольшой композиционный DSL с математически определёнными генераторами.

## Candidate primitive A — tapered sweep

Вход: knots/control points `p[i]∈R³`, `radius[i]>0`, optional twist, voxel-space step/resolution, profile type circle/ellipse. Build continuous centerline curve from knot interpolation, sample along arc length, fill voxels whose centers fall within local cross-section radius around closest sampled segment. For a general curve, collision/nearest-distance test approximate; quality depends on sampling step. Ensure deterministic sample positions and globally bounded `bbox + expansion` before allocation.

**Use cases:** horn/tail/branch/handle/hair strand, non-flexibly attached static or independently animated part. **Not:** continuous bending skinning without a deformer.

**Algorithm outline:**

1. Validate knot count and finite bounds; reject zero-length/duplicate segments where tangent undefined.
2. Compute conservative world/model AABB, expand by maxRadius+voxel margin.
3. Estimate candidate voxels from product of AABB edges; compare host budgets before sampling.
4. For each voxel cell center, compute min distance to segment(s), including interpolated radius; mark filled iff within radius and optional axial profile.
5. Optional taper smoothing only after test cases prove no holes.
6. Stable palette assignment and shape order precedence.

**Tests:** straight rod, 90° elbow, S-curve, radius taper to narrow but non-zero tip, duplicate knots reject, degenerate crossings, strong curvature, same input determinism, hit end caps, `candidateCells` ceiling.

## Candidate primitive B — extruded profile

Input: 2D polygon profile in local plane + axis path/length + optional bevel/step. Build signed distance / point-in-polygon local occupancy; limit polygon vertex count and self-intersections; ensure normal orientation. **Use:** shields, roofs, wings, banners, armor facets. Additional shape complexity impacts schema and editor controls.

## Candidate primitive C — symmetry operator

Mirror a named authored sub-tree about plane x=0; **must preserve chirality** for left/right attachments and independently addressable IDs. Mechanical geometry mirror is not automatically correct for animation rotation values. In Character v1, no such operator exists — initial work would be a **preprocessor authoring tool** that expands into ordinary v1 shapes, without introducing unsupported JSON keys. It should map origins, pivots, socket ownership and clip track targets with stable IDs.

## Candidate primitive D — sparse voxel paint layer

Requires a versioned container (run-length chunked encoding) and explicit deterministic overlay semantics (add/remove/recolor). Advantages: manual correction of eye/surface/ear without reauthoring ellipsoids. Disadvantages: bloats JSON, interaction with mesher, rig ownership and collision. Should only follow editor usage evidence.

## Geometric budgets

When a single shape expands into a large sparse region, the cost may be dominated by candidate AABB enumeration, not occupied voxel count. Every primitive MUST have `estimateWork`, `actualWork`, safe reject and test worst-case input; no bypass. Prefer region chunking or analytically bounded local field evaluation. Cheap deterministic bounding boxes computed before allocation.

## Shape composition semantics

Specify unions, subtraction, color overwrite and overlap policy explicitly. Current v1 shapes inside one part use last color wins; adding CSG changes semantics and is not a silent extension. Rigs attach at part boundary; do not merge moving parts into one voxel volume just for meshing efficiency.

## Prototype spike protocol

- Select 10 refs failing under box/ellipsoid;
- Implement candidate primitive **in a private branch** outside v1 schema;
- Generate equivalent assets with and without primitive;
- Compare recipe bytes, model tokens, compile ms, voxel cells, editor adjustment time, feature review scores;
- Only merge when measurable gain and valid migrator/versioning exists.

## Release policy

New shape kinds require a **new versioned schema / opt-in dialect**, capabilities manifest and clear fallback. Legacy `loadCharacterRecipe` must reject new fields instead of silently misunderstanding them; never `formatVersion:1` with unknown shapes. Data conversion must preserve or explicitly flag visual/animation loss.
