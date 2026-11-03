# Executable harness: спецификация среды и интеграций

## Цель

Chat-only Skill ограничен выдачей JSON. Для агента в репозитории нужен повторяемый pipeline `inspect package → validate → compile → browser review → patch recipe → rerun`. Хост должен выполнять механическую работу вместо LLM: переносить JSON, вычислять hashes, проверять budget, строить камеры, упаковывать PNG, хранить состояние.

## Proposed files (после repository audit)

```text
packages/
  engine-recipe/                   # existing source of truth
  voxel-core/                      # existing compiler
  voxel-babylon/                   # existing renderer
scripts/
  ai-native/
    validate.mts                    # proposed, CLI adapter
    inspect.mts                     # proposed, typed summary
    render.mts                      # proposed, orchestration
    write-report.mts               # proposed, evidence + status
examples/character/
  src/...
  # existing viewer route expanded with deterministic test hooks
skills/voxkera-assets/
  SKILL.md
  references/...
tests/ai-native/
  fixtures/
  capture.spec.ts
  validation.spec.ts
```

No fixed path mandate before checking real directory structure; adapt to current architecture. Avoid new workspace package until command surface is stable.

## Harness components

**Validator Adapter:** reads file up to byte ceiling, routes `character-v1` to `loadCharacterRecipe`, then compile via `compileCharacterAsset` with actual signature, reports errors, counts. Implement `--json` deterministic output and strict exits. Track start-end timing via `performance.now()` only for metrics, not correctness.

**Browser Preview Host:** parameterized route loads *validated local* recipe, builds Babylon template and instance via public API; camera presets derive from actual bounds, neutral lighting; no gameplay simulation. Exposes test hook with readiness and camera operations but not arbitrary eval of JSON. Need use existing example wherever possible.

**Capture Runner:** Playwright launch fixed Chromium/version/viewport/DPR; wait for real ready state, set named camera angle, wait at least deterministic draw frame(s), screenshot. Additional orbit/silhouette passes optional. On errors, save trace and console logs. Don't assert `toHaveScreenshot` as visual identity; use it for regression only.

**Review Recorder:** writes JSON state with actual source SHA256, compiler version, screenshot basename and status. For visual grading, human/agent must actually inspect side-by-side; if unavailable mark `notEvaluated`.

**Correction Driver:** consumes explicit issue `targetPartId/path`, takes fresh source hash, patches local source, revalidates and re-renders; if baseline hash mismatched => conflict, never overwrites. Cap iterations; log each change.

## Browser route requirements

The recipe must be loaded from a local asset fixture or explicit local upload (no arbitrary path from URL). If using Vite dev server, serve only well-defined fixture directory and protect path traversal. `window.__voxkeraTest` can be introduced (proposed) with only safe operations: `isReady`, `setView(name)`, `setClipTime(id,time)`, `stats()`. Use `window.__voxkeraReady` only after async compilation and Babylon `scene.render()` emitted stable frame. Production build should exclude debug hook or guard it.

## Race conditions / determinism

- Wait for fonts/assets and loading completion;
- pause tick/frame-driven animations for still review;
- freeze particle randomness and lighting time, seed procedural generators;
- fixed canvas size and device scale factor;
- disable CSS transitions in preview UI only (not model animation when testing movement);
- explicitly call `render` after camera movement before screenshot;
- viewport and screenshot file sizes checked by code.

## Proposed runner pseudo-code (ADAPT before implementation)

```ts
import { test, expect } from '@playwright/test';

test('character reference captures', async ({ page }) => {
  await page.goto('/?fixture=warden&review=1');
  await page.waitForFunction(() => (window as any).__voxkeraTest?.isReady === true);
  for (const view of ['front', 'side', 'back', 'three-quarter'] as const) {
    await page.evaluate((v) => (window as any).__voxkeraTest.setView(v), view);
    await page.evaluate(() => (window as any).__voxkeraTest.renderStableFrame());
    await expect(page.locator('canvas')).toHaveScreenshot(`warden-${view}.png`);
  }
});
```

**Notice:** test hook methods/URL are not implemented, pseudo-code is only an interface proposal. Agent MUST implement verified hooks and nonblank rendering assertion. Snapshots can vary across OS/GPU: pin CI environment.

## Artifact output layout

```text
artifacts/ai-native/<recipe-hash>/
  summary.json
  validation.json
  compile.json
  review-profile.json
  front.png
  side.png
  back.png
  three-quarter.png
  motion/
    idle-t0.png
    idle-tmid.png
```

Avoid overwriting output for different hashes. Don't commit per-user private refs or sensitive image data.

## Error recovery

- Syntax invalid → error and no browser job;
- Semantic invalid → pointer and no mesh compilation;
- Compile fail → report cell counts if available, not browser;
- Browser crashes → keep validation pass but render `failed`;
- Visual ambiguity → `needsReview`/`needsInput`, not infinite correction;
- Model API lacks required feature → `unsupported`, point to RFC.

## Definition of Done

Local execution commands documented; automated tests with one valid and 10 invalid fixtures; four real PNG; invalid input never executes code; reports verify hash and actual screenshot dimensions; no new required cloud service; main package API remains untouched unless necessary.
