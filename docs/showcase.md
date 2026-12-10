# Showcase captures

## README gallery

| Image in `docs/media/showcase/` | Source |
|---|---|
| `tower-first-descent.png` | Tower gameplay screenshot of a selected worker squad in First Descent |
| `tower-mine-construction.png` | Tower gameplay screenshot of a mine under construction |
| `pathofbydlo-crypt-of-ashes.png` | Crypt of Ashes combat captured from the PathOfBydlo production browser build using Voxkera 0.3.0 |

## October 2026 capture archive

Nine fresh browser screenshots, captured on 26 October 2026. These are actual WebGL frames, not generated mockups or imported reference artwork. Source workspaces: `D:\projeckt\Voxkera` and `D:\projeckt\Tower`. Capture servers owned fresh ephemeral ports, so an existing checkout could not substitute for the tested one.

| Image in `docs/media/showcase/` | Source | Demonstrates |
|---|---|---|
| `character-attachments.png` | Voxkera production character example | Recipe editor, articulated pose, sockets and equipment |
| `character-creature.png` | Voxkera production character example | Non-humanoid recipe, separate parts/material regions |
| `materials-courtyard.png` | Tower Voxel Lab, Materials | Masonry generator, greedy geometry, emission and lighting stage |
| `scene-kit-ritual.png` | Tower Voxel Lab, Ritual | Scene-kit composition, instanced primitives, materials, emitters and shadows |
| `greedy-meshing.png` | Tower Voxel Lab, Greedy | Public voxel mesh API and geometry statistics on a Tower model |
| `rts-overview.png` | Tower browser regression | RTS integration, procedural buildings/units and game UI |
| `rts-fortress.png` | Tower browser regression | Tower-authored fortress using voxel geometry |
| `rts-meteor.png` | Tower browser regression | Projectile/impact visualization |
| `rts-frost.png` | Tower browser regression | Area-effect rendering |

The engine supplies contracts, geometry, animation, navigation algorithms and Babylon adapters. The ritual fixture, courtyard assembly, Tower models, terrain renderer, camera behavior, UI, combat, economy and AI are application/example code. Screenshots make no hardware performance, mobile or native WebGPU certification claim.

The [manifest](media/showcase/manifest.json) records hashes, dimensions, source workspaces and package integrities. Lab captures also validate non-empty canvas pixels and console/network/runtime state. The RTS images were produced during a passing browser interaction regression covering workers, orders, construction, objectives, spells, camera, three maps, resize and disposal. Images were visually inspected after capture.

## Reproduce locally

In Voxkera, run `npm ci` and `npm run build` first. In Tower, run `npm ci`, shared build, then:

```powershell
npm.cmd --workspace shared run build
npm.cmd run capture:engine

$env:TOWER_RTS_SMOKE_SCREENSHOT = 'D:\projeckt\Voxkera\docs\media\showcase\rts-overview.png'
$env:TOWER_RTS_ENEMY_SCREENSHOT = 'D:\projeckt\Voxkera\docs\media\showcase\rts-fortress.png'
$env:TOWER_RTS_SPELL_SCREENSHOT = 'D:\projeckt\Voxkera\docs\media\showcase\rts-meteor.png'
$env:TOWER_RTS_FROST_SCREENSHOT = 'D:\projeckt\Voxkera\docs\media\showcase\rts-frost.png'
npm.cmd run smoke:rts:browser
```

The capture script uses the standalone example's production build and Tower's Lab through installed package APIs. The screenshot helper is a repository development tool; Tower's application build never requires the sibling source checkout. Update the manifest after intentionally refreshing images.
