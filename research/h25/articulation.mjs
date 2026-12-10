import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';

export function snapshotArticulation(articulation, rows) {
  if (!articulation) return;
  const { parents, joints } = articulation;
  if (!(parents instanceof Int32Array) || !(joints instanceof Float32Array) ||
      parents.length !== rows || joints.length !== rows * 4 || joints.some(value => !Number.isFinite(value))) {
    throw new RangeError('Invalid native articulation table');
  }
  for (let row = 0; row < rows; row++) {
    let parent = parents[row], depth = 0;
    while (parent >= 0 && parent < rows && ++depth <= 32) parent = parents[parent];
    if (parent !== -1) throw new RangeError('Invalid, cyclic or over-deep native articulation');
  }
  return { parents: parents.slice(), joints: joints.slice() };
}

/** CPU oracle and presentation fallback share the same source poses and row ordering. */
export function createCpuArticulation(base, articulation) {
  const { parents, joints } = articulation;
  const local = new Matrix(), shift = new Matrix(), pose = new Matrix(), rotation = new Quaternion();
  const unit = Vector3.One(), origin = Vector3.Zero();
  function localAt(row, seconds, output) {
    const offset = row * 4;
    const angle = Math.sin(seconds * 2 + joints[offset + 3]);
    Quaternion.RotationYawPitchRollToRef(joints[offset + 1] * angle, joints[offset] * angle,
      joints[offset + 2] * angle, rotation);
    Matrix.ComposeToRef(unit, rotation, origin, shift);
    Matrix.FromArrayToRef(base, row * 16, local);
    shift.multiplyToRef(local, output);
  }
  return (row, seconds, amplitude, destination) => {
    localAt(row, seconds, pose);
    let root = row;
    while (parents[root] !== -1) {
      root = parents[root];
      localAt(root, seconds, destination);
      pose.multiplyToRef(destination, pose);
    }
    const phase = seconds * 2 + (root % 17) * .173;
    const translation = pose.getTranslation();
    pose.setTranslationFromFloats(translation.x + Math.sin(phase) * amplitude,
      translation.y + Math.cos(phase) * amplitude * .25, translation.z);
    destination.copyFrom(pose);
  };
}
