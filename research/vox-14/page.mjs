import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createCharacterAssetTemplate } from '@voxkera/voxel-babylon';
import { readChatRecipe } from '../../examples/character/src/chat-io.ts';
import knight from '../../examples/character/public/characters/black-gold-knight.json';
import { diagnostics } from './tools.mjs';

const count = 16;
const sources = Array.from({ length: count }, (_, index) => {
  const recipe = structuredClone(knight);
  if (index) {
    recipe.id = `knight-variant-${String(index).padStart(2, '0')}`;
    recipe.palette.find(entry => entry.id === 'armor').color[0] = (14 + index) / 100;
  }
  return JSON.stringify(recipe);
});

const engine = new Engine(document.querySelector('#scene'), true);
const scene = new Scene(engine);
const camera = new ArcRotateCamera('batch-camera', Math.PI / 2, Math.PI / 2, 8, Vector3.Zero(), scene);
new HemisphericLight('batch-fill', Vector3.Up(), scene);
engine.runRenderLoop(() => scene.render());

const output = document.querySelector('#result');
const buttons = [...document.querySelectorAll('button')];
const longTasks = [];
new PerformanceObserver(list => longTasks.push(...list.getEntries())).observe({ entryTypes: ['longtask'] });
let lastReport;
let cpuReport;
let input;
let busy = false;
let models = [];
let templates = [];

function renderFrame() {
  return new Promise(resolve => scene.onAfterRenderObservable.addOnce(() => resolve(performance.now())));
}

window.addEventListener('keydown', event => {
  if (!event.isTrusted || event.code !== 'KeyD' || !input || input.handledAt !== undefined) return;
  input.eventAt = event.timeStamp;
  input.handledAt = performance.now();
  camera.alpha += 0.1;
  renderFrame().then(input.done);
});

async function prepareTemplates(assets, yieldBetweenTemplates) {
  for (const [index, asset] of assets.entries()) {
    if (yieldBetweenTemplates && index) await scheduler.yield();
    templates.push(createCharacterAssetTemplate(scene, asset));
  }
}

const ms = value => Math.round(value * 10) / 10;

async function runCase({ mode }, yieldBetweenTemplates = false) {
  if (!['unique', 'shared'].includes(mode)) throw new Error('Use unique or shared');
  if (busy) throw new Error('A batch is already running');
  busy = true;
  buttons.forEach(button => { button.disabled = true; });
  lastReport = undefined;
  cpuReport = undefined;
  output.textContent = `Generating ${mode} batch…`;
  try {
    models.forEach(model => model.dispose());
    templates.forEach(template => template.dispose());
    models = [];
    templates = [];
    camera.alpha = Math.PI / 2;
    await renderFrame();
    await new Promise(resolve => setTimeout(resolve, 0));
    longTasks.length = 0;
    const frame = new Promise(done => { input = { done }; });
    const started = performance.now();
    const inputSent = window.sendBenchmarkInput();
    const assets = sources.slice(0, mode === 'shared' ? 1 : count).map(source => {
      const parsed = readChatRecipe(source);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
      return parsed.asset;
    });
    const compiled = performance.now();
    await prepareTemplates(assets, yieldBetweenTemplates);
    const prepared = performance.now();
    for (let index = 0; index < count; index++) {
      const model = templates[mode === 'shared' ? 0 : index].instantiate();
      models.push(model);
      model.root.position.set((index % 4 - 1.5) * 1.4, (1.5 - Math.floor(index / 4)) * 1.25, 0);
    }
    const mounted = performance.now();
    await inputSent;
    const frameAt = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('No trusted camera input frame')), 5000);
      frame.then(time => { clearTimeout(timeout); resolve(time); });
    });
    await scene.whenReadyAsync();
    await new Promise(resolve => setTimeout(resolve, 50));
    const { eventAt, handledAt } = input;
    const summary = {
      mode, rendered: models.length, templates: templates.length,
      inputWaitMs: ms(handledAt - eventAt), inputToFrameMs: ms(frameAt - eventAt),
      eventDuringBuild: eventAt >= started && eventAt <= mounted,
    };
    lastReport = {
      summary,
      stages: {
        ...summary, recipeMs: ms(compiled - started), templateMs: ms(prepared - compiled),
        mountMs: ms(mounted - prepared), buildMs: ms(mounted - started),
        longTasksMs: longTasks.filter(entry => entry.startTime + entry.duration > started && entry.startTime < mounted)
          .map(entry => ms(entry.duration)),
      },
    };
    output.textContent = `${mode}: ${summary.rendered} models rendered from ${summary.templates} templates. `
      + `Camera input: ${summary.inputWaitMs} ms to handler, ${summary.inputToFrameMs} ms to frame. `
      + `Input arrived ${summary.eventDuringBuild ? 'during' : 'outside'} model generation.`;
    return summary;
  } finally {
    input = undefined;
    busy = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

function readCase({ section }) {
  if (section === 'cpu') return cpuReport ?? { error: 'Capture a CPU profile of a batch first.' };
  if (!['summary', 'stages'].includes(section)) throw new Error('Unknown report section');
  return lastReport?.[section] ?? { error: 'Run a batch first.' };
}

buttons.forEach(button => button.addEventListener('click', () => {
  runCase({ mode: button.id }).catch(error => { output.textContent = `Error: ${error.message}`; });
}));

window.benchmark = {
  run_case: args => runCase(args), read_case: readCase,
  yield_case: () => runCase({ mode: 'unique' }, true),
  setCpuReport: report => { cpuReport = report; },
};
if (new URLSearchParams(location.search).get('webmcp') === '1') {
  const context = document.modelContext;
  if (!context?.registerTool || !context.getTools || !context.executeTool) throw new Error('Native WebMCP unavailable');
  for (const tool of diagnostics) {
    await context.registerTool({ ...tool, execute: window.benchmark[tool.name] });
  }
}
output.textContent = 'Ready';
buttons.forEach(button => { button.disabled = false; });
