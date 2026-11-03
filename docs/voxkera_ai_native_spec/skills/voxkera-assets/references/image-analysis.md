# Visual intake / silhouette specification

## Observation-before-inference protocol

1. State visible object type, reference view and camera (front/side/3Q, uncertain if ambiguous).
2. Macro: bounding silhouette, proportions H:W:D estimated, body mass, balance, stance, dominant asymmetry.
3. Meso: head/face/limbs/accessory count and attachment sites, relative placements and dominant color masses.
4. Micro: eyes/markings/bright accent, seam, spikes, ears, horn, surface highlights. Prioritize only distinguishing features.
5. Split *observed* from *inferred* back/sides. Don't invent hidden precise color/texture as source fact.
6. Choose stylization target (voxel/low-poly), and how much of detail can be expressed by box/ellipsoid v1.
7. Classify missing capabilities: smooth bend, tapered organic tubes, realistic fabric, complex transparent depth, PBR textures. Report inability; allow user-approved approximation.

## Detail inventory worksheet

```text
Object type:
Input view:
Likely forward axis (assumption): +Z
Proportions (relative; not exact 3D reconstruction):
Major masses:
Named parts and parent relationships:
Mandatory identity features (max 10):
Optional fine details:
Color regions / material ambiguity:
Articulation requirements:
Sockets and attachments:
Visible reference evidence:
Hidden geometry (inferred):
Unsupported requested features:
Minimum approved visual views:
```

## Translation to shapes

- Center mass: ellipsoid; append box for armor or offset silhouette.
- Face/eye region: small box shapes attached to head part, not free-floating rest transforms.
- Limbs: separate parts if independently animated, with pivot at joint in model absolute units.
- Horn/antenna: can be stepped boxes for simple voxel style; note unsolved smooth taper as limitation.
- Large accessory: own part or socket-attached distinct asset, depending on rigid motion.

## Priority correction strategy

1. Missing/wrong big silhouette -> change core radius or box dimensions.
2. Wrong part count/proportions -> adjust hierarchy and centers.
3. Wrong critical identity -> change defining feature.
4. Wrong pivot/socket -> fix anchors before adding animation.
5. Colors -> adjust palette without reallocating geometry.
6. Fine detail only after all prior gates.

Review true-game camera at final small display size; overly detailed modeling can reduce readability. Keep output evidence-separated.
