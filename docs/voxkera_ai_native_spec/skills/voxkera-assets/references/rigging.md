# Articulation / rigging / animation guidance

## Hierarchy

Choose physical root and attach children to joint owners; **not all characters are humanoids**. Ensure exactly one root and no cycles. Identify each moving part by stable descriptive ID. Symmetry requires mirrored position AND mirrored rotation sense where applicable. Never duplicate left limb by rotating the right limb 180° without checking actual handedness.

## Absolute pivots

Rest geometry, `pivot` and socket locations use absolute model-grid coordinates. When child rotates, the joint is located at that absolute coordinate, not at parent-local `[0,0,0]`. For mouth/eyes static shapes keep them on head part. A non-moving decoration can stay in parent part to reduce drawcalls.

## Animations

- Define rest pose before clips.
- `time` seconds; angles in radians.
- For looped animations, match start and end poses (unless intentionally discontinuous).
- For walk cycle, limbs phase shifted and feet shouldn't detach visually; in rigid parts expect stylized motion.
- For hinged prop, rotation axis corresponds to actual hinge (e.g. door Y-axis).
- For attacks, `events` are cues to game, not damage or cooldown logic.
- Check track interpolation `linear` or `step` only; rotations Euler-component linear, not SLERP.

## Socket semantics

`socket.part` references existing owner. `socket.position` in absolute model grid coordinates, at rest. One socket for grip/effect/hat as needed; if no accessory, `sockets:[]`. Check attachment in motion. Avoid moving socket to correct broken geometry if actual cause is wrong parent/pivot.

## Failure examples

- Entire torso with limbs merged into one part: cannot walk meaningfully; split or admit nonanimated.
- Pivot at center of forearm, not elbow: unnatural rotation.
- Unknown clip `animations:["walk"]`: not v1 schema.
- Non-looping door-open clip returns to rest automatically: need runtime state handling/game logic, not assert permanent state.
- Creating `IK`: unsupported; prefer simple keyframed rigid-part motion or report limitation.

## Scene/runtime boundary

Character recipe only owns geometry, clips and sockets. Navigation, health, damage, collider physics and AI navigation are separate game systems. Tests should ensure detach/dispose lifecycle semantics for equipment.
