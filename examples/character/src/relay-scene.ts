import type { Scene } from '@babylonjs/core/scene.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { collectRigMeshes, createCharacterAssetRig, type createVoxelStage } from '@voxkera/voxel-babylon';
import { barriers, cellLocations, grid, relay, sentries } from '../../asset-game/src/arena-layout.js';
import owl from '../../asset-game/public/assets/studio-owl.json?raw';
import cell from '../../asset-game/public/assets/cell.json?raw';
import { readChatRecipe } from './chat-io.js';
import { intersects } from './screen-bounds.js';
import type { Rect } from './region-review.js';

// Batch the static masonry into one vertex-coloured mesh, and the flames into one unlit mesh.
function masonry(scene: Scene, name: string, luminous = false) {
  const box = VertexData.CreateBox({ size: 1 });
  const positions: number[] = [], colors: number[] = [], indices: number[] = [], normals: number[] = [];
  function add(x: number, y: number, z: number, w: number, h: number, d: number, hex: string, light = 1) {
    const color = Color3.FromHexString(hex).scale(light);
    const offset = positions.length / 3;
    for (let i = 0; i < box.positions!.length; i += 3) {
      positions.push(x + w * box.positions![i], y + h * box.positions![i+1], z + d * box.positions![i+2]);
      colors.push(color.r, color.g, color.b, 1);
    }
    for (const index of box.indices!) indices.push(offset + index);
    normals.push(...box.normals!);
  }
  function finish() {
    const mesh = new Mesh(name, scene);
    const data = new VertexData();
    Object.assign(data, { positions, indices, normals, colors });
    data.applyToMesh(mesh);
    const mat = new StandardMaterial(name, scene);
    mat.specularColor.setAll(0);
    if (luminous) { mat.disableLighting = true; mat.emissiveColor.set(1,.51,.12); }
    mesh.material = mat;
    return mesh;
  }
  return { add, finish };
}

export function relayScene(scene: Scene, stage: ReturnType<typeof createVoxelStage>) {
  const stone = masonry(scene, 'citadel'), fire = masonry(scene, 'embers', true);
  const box = stone.add;
  const iron = '#32313a', ash = '#77737a', gold = '#c39554', red = '#942931';
  const objects: { id: string; x: number; z: number; hit: (rect: Rect) => boolean }[] = [];
  function landmark(id: string, x: number, z: number, w: number, h: number, d: number) {
    const corners = [-1,1].flatMap(a => [-1,1].flatMap(b => [0,h].map(y =>
      new Vector3(x+a*w/2,y,z+b*d/2))));
    objects.push({ id, x, z, hit: rect => intersects(scene,rect,corners) });
  }
  let seed = 470;
  const variation = () => .78 + ((seed = (seed * 16807) % 2147483647) / 2147483647) * .32;
  const halfX = (grid.cols - 1) / 2, halfZ = (grid.rows - 1) / 2;
  box(0,-.55,0,grid.cols,1,grid.rows,iron);
  for (let x = -halfX; x <= halfX; x++) for (let z = -halfZ; z <= halfZ; z++) {
    const trim = Math.abs(x) === 8 || Math.abs(z) === 6;
    box(x,-.1,z,.973,.2,.973,trim ? '#48454c' : '#65636b', variation());
    if (trim && (x + z) % 2 === 0) box(x,.012,z,.15,.025,.15,gold);
  }
  // Worn carpet and brass seams follow the walkable lane between the two blockers.
  box(0,.01,0,2.55,.026,14.9,red);
  for (const side of [-1, 1]) {
    box(1.13*side,.03,0,.06,.02,14.9,gold);
    for (let i = -7; i <= 7; i++) box(side*.95,.03,i,.12,.02,.12,gold);
  }
  function pillar(x: number, z: number, h: number) {
    for (const [y,w,t,c] of [[.18,1.26,.36,iron],[.42,1.12,.15,ash],[h/2,.84,h,iron],
      [h-.32,.92,.1,gold],[h-.12,1.1,.24,ash],[h+.1,1.28,.2,iron]] as const) box(x,y,z,w,t,w,c);
    for (const s of [-1,1]) {
      box(x+.32*s,h/2,z,.17,h-.38,.94,'#57545f');
      box(x,h/2,z+.32*s,.94,h-.38,.17,'#57545f');
    }
  }
  function brazier(x: number, z: number, y: number) {
    box(x,y+.13,z,.59,.22,.59,iron);
    box(x,y+.22,z,.79,.09,.79,gold);
    box(x,y+.3,z,.72,.08,.72,iron);
    fire.add(x,y+.45,z,.51,.28,.51,'#f57825');
    fire.add(x,y+.66,z,.35,.36,.33,'#ffb840');
    fire.add(x+.05,y+.94,z,.15,.34,.16,'#ffe899');
  }
  for (const x of barriers) {
    landmark('barrier/' + x, x, 0, 2.1, 2.93, 3.5);
    box(x,.16,0,2.1,.32,3.5,iron);
    for (let i=0; i<4; i++) for (let j=-1;j<=1;j++)
      box(x,.43+i*.29,j*1.05,1.8,.275,1.03,ash,variation());
    box(x,1.44,0,2,.15,3.35,iron);
    box(x,1.55,0,2.04,.08,3.38,gold);
    box(x,1.68,0,1.96,.21,3.3,'#484550');
    box(x,1.8,0,1.18,.06,2.76,red);
    for (const z of [-1.12,1.12]) brazier(x,z,1.82);
    stage.addPointLight(new Vector3(x,3.2,0), new Color3(1,.34,.06), 5, 5);
  }
  for (const s of [-1,1]) {
    for (let i=0; i<15; i++) {
      const z = i-halfZ;
      box(s*9.5,-.35,z,.7,1.4,.98,iron,variation());
      box(s*9.5,.4,z,.79,.15,.98,ash,variation());
      if (i%2===0) box(s*9.5,.67,z,.64,.41,.62,iron);
    }
    for (const z of [-7,-2,3,7]) pillar(s*9.5,z,z===7 ? 3.6 : 1.65);
    for (let i=2; i<=9; i++) for (let j=0; j<7; j++) {
      box(i*s,.2+j*.4,7.6,.98,.38,.74,j===6 ? ash : '#514d58',variation());
    }
    pillar(5.5*s,7.45,3.8);
    pillar(2.2*s,7.4,4.4);
    // Stepped arch, tapered pennants, metal inlay.
    for (let i=0;i<5;i++) {
      box(s*(1.68-i*.37),3.12+i*.32,7.42,.49,.59,.96,ash);
      box(s*5.5,3.35-i*.54,6.9,1.05-i*.09,.56,.09,red);
    }
    box(s*5.5,2.4,6.84,.09,1.32,.05,gold);
    box(s*5.5,2.65,6.84,.5,.1,.05,gold);
    box(s*2.2,4.9,7.4,.53,.78,.53,iron);
    box(s*2.2,5.45,7.4,.22,.45,.22,gold);
    for (let i=0;i<9;i++) box(s*(i+1),-.48,-7.55,.98,1.13,.37,iron,variation());
  }
  for (let i=-5;i<=5;i++) {
    const h = 4.65-Math.abs(i)*.27;
    box(i*.31,h/2,7.78,.27,h,.24,'#31262a');
    box(i*.31,h+.1,7.4,.12,.2,.1,gold);
  }
  for (const h of [.48,2.54]) box(0,h,7.57,3.35,.17,.15,iron);
  landmark('gate', 0, 7.4, 4.5, 4.7, 1);
  function spawn(source: string, id: string, p: {x:number; z:number}, size: number) {
    const compiled = readChatRecipe(source);
    if (!compiled.ok) throw new Error('Invalid arena asset: ' + id);
    const rig = createCharacterAssetRig(scene, compiled.asset);
    rig.root.scaling.setAll(size);
    rig.root.position.set(p.x,size/2+.18,p.z);
    rig.root.rotation.y = Math.PI;
    const meshes = collectRigMeshes(rig.root);
    for (const mesh of meshes) stage.addMesh(mesh);
    objects.push({ id, ...p, hit: rect => meshes.some(mesh =>
      intersects(scene,rect,mesh.getBoundingInfo().boundingBox.vectorsWorld)) });
    return rig;
  }
  const rigs = [relay, ...sentries].map((p,i) => {
    box(p.x,.075,p.z,1.95,.11,1.95,gold);
    box(p.x,.14,p.z,1.78,.06,1.78,iron);
    return spawn(owl, 'copper-owl/' + i, p, 1.8);
  });
  cellLocations.forEach((p,i) => {
    box(p.x,.09,p.z,1.35,.17,1.35,gold);
    rigs.push(spawn(cell,'relay-cell/' + i,p,.82));
  });
  stage.addMesh(stone.finish());
  const flames = fire.finish();
  stage.glow?.addIncludedOnlyMesh(flames);
  return { objects, dispose() { rigs.forEach(rig => rig.dispose()); } };
}
