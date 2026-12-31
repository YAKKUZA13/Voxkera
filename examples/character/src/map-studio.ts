import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Vector3, Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import '@babylonjs/core/Culling/ray.js';
import { createVoxelStage } from '@voxkera/voxel-babylon';
import { blocked, grid } from '../../asset-game/src/arena-layout.js';
import { regionReview } from './region-review.js';
import { intersects } from './screen-bounds.js';
import { relayScene } from './relay-scene.js';
import './map-studio.css';

document.title = 'Voxkera Studio · Copper Relay';
document.documentElement.lang = 'ru';
document.body.innerHTML = `
  <div class="map-surface">
    <canvas id="canvas" tabindex="0" aria-label="Карта Copper Relay. Выделите область мышью"></canvas>
    <div class="map-brand">
      <svg viewBox="0 0 40 44" aria-hidden="true"><path fill="currentColor" d="M1 3l8 4v13l7 6V12l4-10 4 10v14l7-6V7l8-4v21L20 42 1 24Z"/></svg>
      <div>VOXKERA<span>STUDIO</span></div>
    </div>
    <div class="map-title">Copper Relay</div>
    <a class="map-models" href="?workspace=character">Персонажи <span>↗</span></a>
    <div class="map-hint" role="status">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path stroke-dasharray="4 2" d="M20 9V3H3v17h6"/><path fill="currentColor" d="m11 11 10 4-4 2-2 4z"/>
      </svg>
      <strong>Выделите область для анализа</strong>
      <span>ПКМ · сдвиг</span><span>Колесо · масштаб</span>
    </div>
    <div class="map-zoom">
      <button aria-label="Отдалить">−</button>
      <button aria-label="Показать всю карту" title="Показать всю карту (F)">100%</button>
      <button aria-label="Приблизить">+</button>
    </div>
  </div>`;
const canvas = document.querySelector('canvas')!;
const host = canvas.parentElement!;
const engine = new Engine(canvas, true, { preserveDrawingBuffer: true });
const scene = new Scene(engine);
const home = new Vector3(0,1.55,0);
const camera = new ArcRotateCamera('review', -1.08, .83, 35, home.clone(), scene);
const stage = createVoxelStage(scene, camera, { viewHeight: 18, pixelHeight: 0, shadowMapSize: 2048,
  fillIntensity: .58, keyIntensity: .92, glowIntensity: .62 });
stage.key.shadowMinZ = 1;
stage.key.shadowMaxZ = 55;
stage.shadows.bias = .001;
scene.clearColor = new Color4(.055,.058,.067,1);
stage.fill.diffuse.set(.69,.75,.93);
stage.fill.groundColor.set(.19,.16,.2);
const arena = relayScene(scene, stage);
const [minus, fit, plus] = host.querySelectorAll('button');
let zoom = 1;
let dirty = true;
function resize() {
  engine.resize();
  dirty = true;
  const aspect = canvas.clientWidth / canvas.clientHeight;
  stage.setViewHeight(Math.max(22.5, 26 / aspect) / zoom);
  fit.textContent = Math.round(zoom*100) + '%';
  minus.disabled = zoom <= .65;
  plus.disabled = zoom >= 5;
}
function ground(x: number, y: number) {
  const ray = scene.createPickingRay(x, y, Matrix.Identity(), camera);
  return ray.origin.add(ray.direction.scale(-ray.origin.y / ray.direction.y));
}
function changeZoom(factor: number, x = canvas.clientWidth/2, y = canvas.clientHeight/2) {
  const before = ground(x,y);
  zoom = Math.min(5, Math.max(.65, zoom * factor));
  resize();
  camera.target.addInPlace(before.subtract(ground(x,y)));
}
function resetCamera() {
  zoom = 1;
  camera.target.copyFrom(home);
  resize();
}
plus.onclick = () => changeZoom(1.25);
minus.onclick = () => changeZoom(.8);
fit.onclick = resetCamera;
window.addEventListener('keydown', e => {
  if (!host.dataset.selecting && !e.ctrlKey && !e.metaKey && e.code === 'KeyF') resetCamera();
});
canvas.onwheel = e => {
  e.preventDefault();
  if (!host.dataset.selecting) changeZoom(e.deltaY > 0 ? .9 : 1/.9, e.offsetX, e.offsetY);
};
canvas.oncontextmenu = e => e.preventDefault();
let pan: {id: number; point: Vector3} | undefined;
canvas.addEventListener('pointerdown', e => {
  if (host.dataset.selecting || (e.button !== 2 && e.button !== 1)) return;
  canvas.setPointerCapture(e.pointerId);
  pan = { id: e.pointerId, point: ground(e.offsetX,e.offsetY) };
  canvas.style.cursor = 'grabbing';
});
canvas.addEventListener('pointermove', e => {
  if (e.pointerId === pan?.id) {
    camera.target.addInPlace(pan.point.subtract(ground(e.offsetX,e.offsetY)));
    dirty = true;
  }
});
canvas.addEventListener('lostpointercapture', e => {
  if (e.pointerId === pan?.id) { pan = undefined; canvas.style.cursor = ''; }
});
const review = regionReview(canvas, {
  describe(rect) {
    const { x, y, width, height } = rect;
    const footprintXZ = [ground(x,y), ground(x+width,y), ground(x+width,y+height), ground(x,y+height)]
      .map(p => [p.x, p.z].map(v => Number(v.toFixed(2))));
    const objects = arena.objects.filter(o => o.hit(rect)).map(({id,x,z}) => ({id,x,z}));
    const cells = [];
    for (let row=0; row<grid.rows; row++) for (let col=0; col<grid.cols; col++) {
      const x = col-(grid.cols-1)/2, z = row-(grid.rows-1)/2;
      if (intersects(scene, rect, [new Vector3(x,0,z)])) cells.push({ x,z, blocked:blocked(col,row) });
    }
    const unit = { one:'клетка', few:'клетки', many:'клеток', other:'клеток' } as Record<string,string>;
    const count = cells.length + ' ' + unit[new Intl.PluralRules('ru').select(cells.length)];
    return {
      label: 'Copper Relay · ' + (cells.length ? count : 'фрагмент карты'),
      context: { map: 'Copper Relay', grid, footprintXZ, cells, objects, camera: camera.position.asArray() },
    };
  },
});
let dimensions: {w:number; h:number; scale:number};
function layout() {
  resize();
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const scale = h / ((camera.orthoTop! - camera.orthoBottom!) * zoom);
  if (dimensions) review.reproject(dimensions.w, dimensions.h, scale/dimensions.scale);
  dimensions = {w,h,scale};
}
window.addEventListener('resize', layout);
engine.onContextRestoredObservable.add(() => { dirty = true; });
layout();
engine.runRenderLoop(() => {
  if (!dirty) return;
  scene.render();
  if (scene.isReady()) {
    dirty = false;
    host.dataset.ready = 'true';
  }
});
window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  review.dispose();
  engine.stopRenderLoop();
  arena.dispose();
  stage.dispose();
  scene.dispose();
  engine.dispose();
});
