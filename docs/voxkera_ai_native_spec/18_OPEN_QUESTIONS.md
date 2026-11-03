# Open decisions / unresolved risks

Не давать кодинг-агенту импровизировать решение этих пунктов без измерений или ADR.

| Decision | Проблема | Default until research | Action |
|---|---|---|---|
| D-01 | Соответствует ли example editor нашему будущему Studio? | reuse existing character example | audit components/state flow |
| D-02 | Можно ли представить static prop без натянутого `kind:'character'`? | avoid false capabilities, mark P0 limitation | test static root with empty clips; RFC new schema |
| D-03 | Как SDK отделяет v1 Character от v3 Building? | explicit dialect in tool envelope | design registry only after audit |
| D-04 | Какой формат canonical IR? | internal working type, not `RecipeV2` | reconcile compileCharacterAsset result |
| D-05 | Нужно ли вводить material metadata? | palette+surface existing | benchmark actual distinguishing features |
| D-06 | Достаточно ли box/ellipsoid для целевой стилистики? | P0 limited, no false claims | 20 ref benchmark to choose new primitives |
| D-07 | Как гарантировать readable compact chat instruction? | skill+reference+single-sheet portable prompt | test common chat UIs, token sizes |
| D-08 | Кто оценивает visual fidelity? | manual / blinded reviewer before ML scores | review rubric and agreement experiment |
| D-09 | Как хранить reference images? | local opt-in/sidecar hashes | privacy & license policy |
| D-10 | Когда animated prop имеет полноценный clip? | only when meaningful | profile schema RFC |
| D-11 | Нужно ли переносить ritual generators в engine? | only generic reusable generator | Tower baseline, second consumer demonstration |
| D-12 | Нужно ли перегенерировать geometry при editor move? | full compile in MVP | profile incremental patches |
| D-13 | Безопасное delete/dispose shared mesh template? | existing ownership rules | tests on 1000 instances |
| D-14 | Даст ли streaming заметную пользу? | no until benchmark | E6 performance spike |
| D-15 | Нужен ли glTF export? | defer; keep source recipe | measure interoperability use-case |
| D-16 | Надо ли рендерить через WebGPU? | Babylon WebGL baseline | only if measured bottleneck |
| D-17 | Как бороться с back-side hallucinations? | sidecar uncertainties + human correction | benchmark multi-view request |
| D-18 | Как обновлять skills во внешних клиентах? | manual repo copy first | installer compatibility/consent design |

## Key decisions currently made

- v1 and v3 are both retained;
- no new unsupported recipe fields in P0;
- skill focused on existing character asset pipeline;
- Babylon current adapter;
- build/render evidence gate;
- visual editing is bidirectional, source-backed;
- no speculative JS call-stack streaming.

## Triggers for escalation

Any public schema change, breaking lifecycle behavior, new dependency with native module, undocumented cloud spend, external copyright asset, or render backend migration needs separate approval + ADR.
