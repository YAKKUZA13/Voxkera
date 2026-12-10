import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Node } from '@babylonjs/core/node.js';

/** Parenting transfers disposal ownership to the socket, and detach restores it. */
export function attachToCharacterSocket(socket: TransformNode, child: TransformNode, modelScale = 1, anchor?: TransformNode) {
  if (child.isDisposed() || child.getScene() !== socket.getScene()) throw new Error('Invalid attachment/socket');
  if (!Number.isFinite(modelScale) || modelScale <= 0) throw new Error('Attachment scale must be positive');
  for (let node: Node | null = socket; node; node = node.parent) {
    if (node === child) throw new Error('Attachment would create a hierarchy cycle');
  }
  if (anchor && anchor !== child && !anchor.isDescendantOf(child)) throw new Error('Attachment anchor must belong to child hierarchy');
  child.computeWorldMatrix(true);
  const localAnchor = anchor
    ? Vector3.TransformCoordinates(anchor.getAbsolutePosition(), child.getWorldMatrix().clone().invert())
    : Vector3.Zero();
  child.parent = socket;
  child.position.copyFrom(localAnchor.scale(-modelScale));
  child.rotation.setAll(0);
  child.scaling.setAll(modelScale);
  child.rotationQuaternion = null;
  return () => { if (!child.isDisposed() && child.parent === socket) child.parent = null; };
}
