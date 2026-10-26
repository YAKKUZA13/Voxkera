import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const names = ['engine-recipe','engine-terrain','engine-scene','voxel-core','voxel-babylon','scene-babylon'];
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
export function run(args, cwd = root) {
  const result = spawnSync(process.execPath, args, {cwd, encoding:'utf8', windowsHide:true, timeout:240_000});
  if (result.status !== 0) throw new Error(`${args.join(' ')}\n${result.stdout}\n${result.stderr}\n${result.error??''}`);
  return result.stdout;
}
export function npm(args, cwd = root) {
  if(!process.env.npm_execpath) throw new Error('Run through npm run <script>');
  return run([process.env.npm_execpath,...args],cwd);
}
export function walk(dir) {return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en')).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);}
export function removeOwned(dir, parent) {
  const resolvedParent=fs.realpathSync(parent), absolute=path.resolve(dir);
  if(path.dirname(absolute)!==resolvedParent || fs.lstatSync(absolute).isSymbolicLink() || fs.realpathSync(absolute)!==absolute) throw new Error(`Unsafe output directory: ${dir}`);
  fs.rmSync(absolute,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
