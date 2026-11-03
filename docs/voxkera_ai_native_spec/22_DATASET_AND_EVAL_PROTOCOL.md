# Research protocol: проверить, есть ли выигрыш перед голым Babylon/Three.js + Agent

## Вопрос

Помогает ли Voxkera Skill + strict recipe + compiler/editor быстрее и дешевле создавать узнаваемые анимируемые ассеты из 2D референсов, чем generic code generation с теми же AI-моделями?

## Dataset

### Pilot: 12 ref images

- 3 простых humanoid stylized, 3 creatures, 3 articulated props, 3 intentionally out-of-scope.
- Каждая картинка с достаточным разрешением, правами на тестовую публикацию, без водяных знаков или личных фото без разрешения.
- Для каждого заранее независимый human reviewer составляет 3–10 must-have visual features; не подглядывать в generated output.

### Main: 40 ref images

- 10 humanoid / 10 nonhumanoid / 10 props / 10 buildings/out-of-scope; record source rights/attribution/visibility, complexity and no-3D-information cases.
- For ambiguous cases prepare 2-view version if copyright allows, to isolate single-view limitation.
- Keep holdout set not used for prompt iteration.

## Experimental groups

A: same model with Babylon/Three.js prompt, generic TypeScript-generated code.
B: same model with portable Voxkera Skill, strict v1 JSON, same no-tools time/token budget.
C (second phase): same model+agent tools Voxkera CLI/Studio with render correction loop.

Avoid comparing B with A where B has visual review but A does not; use separate budget equalization. Replicates 3 per reference or repeated generation with configured seeds; randomize runs, exact versions recorded.

## Endpoints

Primary: time-to-first-*game-ready* asset, with structural+compile success plus human-approved visual fidelity and required animation behavior. Secondary: first-pass validation rate, tokens spent, correction count, editor repair time, memory/CPU compile cost, stability after 10 edit cycles, number of unknown fields, fail-closed behavior.

## Metrics that need nuance

- Silhouette IoU on camera-aligned silhouettes (secondary; can't see face differences);
- bounding box / part proportions tolerance;
- palette area similarity with neutral light;
- identity checklist completion (primary visual criterion);
- articulated pose stress test with visual manual pass;
- cost: actual billed tokens or chat limit consumption when known; when not visible say `unmeasured`, not `free`.

## Human review

Blinded pairwise review: ref + output from A or B without tool label, same camera if possible. Score 0–4 for silhouette, key features, palette, rig readiness; list top 3 defects. At least 2 reviewers for pilot, adjudicate disagreements. Out-of-scope classification tested separately (correct early refusal can count as success, not visual failure).

## Analysis

Report per-class rates and 95% confidence interval with small-sample warnings; don't rely solely on grand average. Median and p90 of time/tokens, scatter plot of complexity vs gain, failure taxonomy. Include counterexamples where generic Three.js does better. Evaluate costs of portable skill text itself (context tokens), and quality degradation with smaller chat models.

## Decision thresholds (proposed, adjustable before experiment)

Proceed with product promise if primary successful completion improves by ≥15 percentage points (pilot directional) OR total median task effort decreases ≥25% with comparable visual scores. These are **pre-declared goals**, not results. If not achieved: simplify SKILL, improve image observation primitives, or narrow target audience instead of marketing unsupported claim.

## Reproducibility report

One JSON row per experiment: reference hash, license label, agent/model name/version, input prompt, skill version, rendering stack, experiment group, time/tokens, status, generated file hash, validation output, screenshot paths, blind review scores, limitations. No sharing confidential/user-provided image bytes automatically.
