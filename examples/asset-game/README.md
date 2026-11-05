# Copper Relay

A small playable consumer of a real Studio-authored CharacterRecipeV1. Move the
owl, collect each of three cells, and return it to the relay. Click open ground
or use WASD/arrows, then E/Space or **Interact** to pick up/deliver. Drag to orbit,
scroll/pinch to zoom; touch direction buttons are available on small screens.

From the repository root:

```powershell
npm.cmd run build
npm.cmd --workspace @voxkera/example-asset-game run dev -- --port 5174
```

The default `public/assets/studio-owl.json` is byte-identical to
`docs/ai-native/evidence/studio-export-owl.json`, exported from Studio after a head
shape split. The game uses the public package roots and ordinary Babylon APIs;
it does not import Studio, `packages/*/src`, Tower gameplay or a special renderer
for this owl. Three instances share a template and keep independent animation.
A separately compiled cell attaches through the declared `chest-effect` point.

**Load Studio asset** accepts a full strict v1 recipe up to 1 MB. This game's
content contract needs `scan`, `flap`, `alert` clips and a `chest-effect` point.
These names are game configuration, not additional engine schema fields. Loading
a compatible asset restarts the route. Failed, stale or oversized loads preserve
the previous family. `src/asset-family.ts` provides the reusable bounded loader /
compiled-template lifecycle; `src/game-state.ts` owns game rules and uses the
public grid navigator. Engine animation markers are notifications, not delivery
or damage logic. The normalized template is centered vertically; the app places
the 1.8-unit actor at Y=.9 so its feet stand on the floor.

`npm.cmd run smoke:game` copies this app into an isolated directory, installs
packed public packages (not workspace links), typechecks/builds it and exercises
real Studio export → game import → gameplay. It records video, actual 64/128
backing-buffer PNGs, three deliveries, attachment alignment, restart teardown,
failed-load isolation, read races and mobile controls. Local development may use
`GAME_WORKSPACE=1` to skip the isolated install; delivery evidence must use the
default packed mode. Artifacts: `artifacts/ai-native/game-consumer/`.

This is a bounded playable example with static blockers, not a production game
or a new engine asset/zone scheduler. The full Scene Studio, independent visual
study and physical-device matrix remain separate specification work.
