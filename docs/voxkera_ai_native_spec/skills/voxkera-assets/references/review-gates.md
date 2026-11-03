# Verification and visual quality gates

## Chat-only

After output recipe, explicitly say: Structural validation **not run**; compiler **not run**; browser preview **not rendered**; back-side inferred; which features unsupported. In chat-only, do not invent screenshots, hashes, validator errors or claims of accuracy.

## Executable agent

1. Confirm repository checkout and package version.
2. Run `loadCharacterRecipe` / repo `validate:character`, inspect exact error paths and fix source JSON.
3. Run `compileCharacterAsset`, inspect generated voxels, bounds, actual cell budgets.
4. Render actual Babylon scene via existing example and capture 4 named views; freeze camera/lighting/scale.
5. Evaluate silhouette and identity features from screenshots; do not equate compile success with visual fidelity.
6. Sample clips at multiple times and check sockets/attachments/rest.
7. Update sidecar report with screenshot paths, version/hash and human/agent judgment, status may be `notReviewed`.

## Gate matrix

| Gate | Mechanism | Failure |
|---|---|---|
| type/structure | Zod/JSON Schema | unknown field, bad range |
| graph | semantic validator | parent/socket/clip unknown |
| resource work | compile | too many cells, empty mesh |
| geometry | browser screenshot/manual | silhouette mismatch |
| identity | reference comparison | missing mandatory features |
| animation | pose stress / attachment | detached limbs, clipping |
| performance | profile | stalls/memory (only if measured) |

## Bounded corrections

Prefer local changes to failed part IDs. Hard failures first. Max 3 iterations per problematic pass by default, then stop or request more info. Store side-by-side diff evidence only if genuine images created. Never mark unseen back pose 'accurate'.

## Deliverable template

```text
Recipe file / JSON:
Dialect: character-v1
Structural: pass | fail | notRun
Compiler: pass | fail | notRun
Screenshots: [paths] | none
Visual: approved | needsChanges | notReviewed
Critical features: [pass/fail/unknown per item]
Assumptions / hidden geometry:
Unsupported capabilities:
Next correction:
```
