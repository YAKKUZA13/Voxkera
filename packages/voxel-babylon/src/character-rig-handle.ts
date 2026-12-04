import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CharacterAnimator, type CompiledCharacterAsset, type CharacterPartPose } from '@voxkera/voxel-core';
import type { CharacterGeometryMetadata, CharacterInstance, CharacterMaterialOverrides } from './character-types.js';

type RigDefinition = Pick<CompiledCharacterAsset['recipe'], 'clips' | 'sockets'> & {
  parts: Omit<CompiledCharacterAsset['recipe']['parts'][number], 'shapes'>[];
};

export function createCharacterRigHandle(rig: RigDefinition, root: TransformNode,
  parts: Map<string, TransformNode>, metadata: CharacterGeometryMetadata,
  materials: { setMaterialOverrides(value: CharacterMaterialOverrides): void; clearMaterialOverrides(): void },
  release: () => void): CharacterInstance {
  const rest = new Map([...parts].map(([id, node]) => [id, node.position.clone()]));
  const animator = new CharacterAnimator(rig.clips, rig.parts.map(part => part.id));
  const sockets = new Map<string, TransformNode>();
  for (const definition of rig.sockets) {
    const part = rig.parts.find(part => part.id === definition.part)!;
    const socket = new TransformNode(`socket:${definition.id}`, root.getScene());
    socket.parent = parts.get(definition.part)!;
    socket.position.set(...definition.position.map((v, axis) => v - part.pivot[axis]!) as [number, number, number]);
    sockets.set(definition.id, socket);
  }
  let disposed = false;
  root.onDisposeObservable.addOnce(() => { disposed = true; release(); });
  const live = () => { if (disposed) throw new Error('Character rig has been disposed'); };
  function resetPose() {
    live();
    for (const [id, node] of parts) { node.position.copyFrom(rest.get(id)!); node.rotationQuaternion = null; node.rotation.setAll(0); }
  }
  function apply(pose: readonly CharacterPartPose[]) {
    live();
    if (!Array.isArray(pose)) throw new Error('Character pose must be an array');
    const seen = new Set<string>();
    for (const entry of pose) {
      if (!entry || !parts.has(entry.part) || seen.has(entry.part)) throw new Error('Pose parts must be known and unique');
      seen.add(entry.part);
      for (const value of [entry.rotation, entry.translation]) if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw new Error('Pose transforms must be finite triples');
    }
    resetPose();
    for (const entry of pose) {
      const node = parts.get(entry.part)!, position = rest.get(entry.part)!;
      node.rotation.set(entry.rotation[0], entry.rotation[1], entry.rotation[2]);
      node.position.set(position.x + entry.translation[0], position.y + entry.translation[1], position.z + entry.translation[2]);
    }
  }
  return {
    root, metadata, parts: parts as ReadonlyMap<string, TransformNode>, sockets: sockets as ReadonlyMap<string, TransformNode>,
    applyPose: apply,
    setMaterialOverrides(value) { live(); materials.setMaterialOverrides(value); },
    clearMaterialOverrides() { live(); materials.clearMaterialOverrides(); },
    resetPose() { live(); animator.stop(); resetPose(); },
    play(id: string, options?: { fadeSeconds?: number; restart?: boolean }) { live(); animator.play(id, options); },
    advance(dt: number) { live(); const frame = animator.advance(dt); apply(frame.pose); return frame.events; },
    stop() { live(); animator.stop(); resetPose(); },
    sampleClip(id: string, time: number) { live(); apply(animator.seek(id, time)); },
    /** Parenting transfers hierarchy-disposal ownership; detach restores independence. */
    attach(socketId: string, child: TransformNode, modelScale = 1, anchor?: TransformNode) {
      live(); const socket = sockets.get(socketId);
      if (!socket || child.isDisposed() || child.getScene() !== root.getScene()) throw new Error('Invalid attachment/socket');
      if (!Number.isFinite(modelScale) || modelScale <= 0) throw new Error('Attachment scale must be positive');
      for (let node: import('@babylonjs/core/node.js').Node | null = socket; node; node = node.parent) {
        if (node === child) throw new Error('Attachment would create a hierarchy cycle');
      }
      if (anchor && anchor !== child && !anchor.isDescendantOf(child)) throw new Error('Attachment anchor must belong to child hierarchy');
      child.computeWorldMatrix(true);
      const localAnchor = anchor ? Vector3.TransformCoordinates(anchor.getAbsolutePosition(), child.getWorldMatrix().clone().invert()) : Vector3.Zero();
      child.parent = socket; child.position.setAll(0); child.rotation.setAll(0); child.scaling.setAll(modelScale);
      child.rotationQuaternion = null; child.position.copyFrom(localAnchor.scale(-modelScale));
      return () => { if (!child.isDisposed() && child.parent === socket) child.parent = null; };
    },
    dispose() { if (!disposed) root.dispose(false, false); },
  };
}
