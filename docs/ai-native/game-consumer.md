# SPEC-02/05/10: Studio asset in a playable consumer

**Copper Relay** in `examples/asset-game` is a separate game application. The
player collects three energy cells and returns each to the relay using click-to-
move/WASD and explicit interaction. Barriers constrain navigation; touch buttons,
camera orbit/zoom, restart and a completion state provide a complete small loop.
It retains Studio's requested burgundy/midnight visual direction. Frequent actions
remain on screen; asset metadata is in a secondary details view.

## Source delivery

The default owl is the exact canonical file exported by the split/merge Studio
step, including the new `head-shell` child. Source SHA-256:

`af262c8b2e6ad0509de5bebaba8ae6e39493d82239dcd2d976239958c70a0508`

The export is copied byte-for-byte into the game's public asset directory. The
end-to-end browser check independently performs the actual split again in Studio,
downloads the result, checks those bytes and imports them into the game. The
consumer computes the same hash from the original file bytes before instantiation.
No re-export, geometry lowering or bespoke mesh reconstruction occurs in between.

The reusable app-local loader uses public load/compile/template APIs, fatal UTF-8
decoding, source/byte ceilings, explicit content roles and cancellation guards.
The game needs named scan/flap/alert clips and a chest point. This is its content
contract, not a claim that every valid v1 asset suits this particular game. Invalid,
incompatible, oversized and superseded imports preserve the last good family.

## Runtime boundary

- Engine package imports use only public roots. No Studio/Tower source imports.
- Three owl instances share one compiled template/geometry with independent
  animation time. Actor/root transforms place the normalized asset on the floor.
- A separately authored strict v1 cell prop attaches to `chest-effect` via its
  declared anchor, follows movement and is disposed on delivery/reset.
- The public `GridNavigator` supplies deterministic obstacle-avoiding routes.
  App code owns collision constraints, pickup/delivery distance, inventory and
  victory. Clip markers only provide notifications.
- Restart and asset replacement dispose old instances before closing templates.
  Page teardown removes inputs/render observers and releases scene/engine resources.
- Tower gameplay and engine package versions/exports remain unchanged. This demo
  does not establish a second production consumer for the ritual-generator
  promotion gate, or production scheduler/device performance.

## Verification and limits

Root build/typecheck include both Studio and the game. The deterministic unit
test exercises actual public navigation, collisions, pickup/delivery and victory.
The game browser harness copies the app outside workspaces, installs freshly
packed public packages, rejects symlinked engine dependencies, then typechecks /
builds and runs that isolated consumer. It records real UI gameplay rather than
teleporting or invoking hidden game actions. Test-only hooks expose diagnostics,
coordinate projection and bounded capture, behind `?game-test=1`.

Acceptance includes the identical Studio/consumer source hash, shared geometry,
independent poses, three completed deliveries, <1e-6 attachment-anchor error,
restart resource counts, failed-load/race isolation, no browser errors/external
requests, actual 64/128 PNG backing buffers and mobile input/layout. The video
starts with Studio editing/export and ends after the game objective completes.
These are technical and rendered-artifact checks; human likeness/animation
plausibility and physical phone/network/GPU acceptance remain unclaimed.

Full CI and all eleven browser suites passed. The final game run used isolated
tarballs, with no symlinked engine dependencies, and typechecked/built that copy.
[The report](evidence/game-consumer-browser.json) binds exact source/code/media
hashes and tarball integrities. Logs: `artifacts/ai-native/game-consumer/{ci-final,browser}.log`.
`GAME_WORKSPACE=1` is only a faster local test option; it is not sufficient for
artifact-only delivery evidence.

[Studio → game video](../media/ai-native/studio-to-game.mp4) records the real edit,
export, import and three deliveries. Actual [64 px](../media/ai-native/game-64.png)
and [128 px](../media/ai-native/game-128.png) PNGs use the game's live camera and
native backing-buffer sizes; nonblank gates do not substitute for human review.

![Studio owl carrying an energy cell in the game](../media/ai-native/game-carrying.png)
