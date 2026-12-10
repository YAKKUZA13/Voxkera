import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { root, names, readJson, walk } from './lib.mjs';
const graph=new Map(), fileGraph=new Map();
const versions=new Map(names.map(name=>{const m=readJson(path.join(root,'packages',name,'package.json'));return [m.name,m.version];}));
for(const name of names) {
  const dir=path.join(root,'packages',name), m=readJson(path.join(dir,'package.json'));
  assert.equal(m.name,`@voxkera/${name}`); assert.equal(typeof m.private,'boolean'); assert.equal(m.type,'module');
  if(!m.private){assert.equal(m.publishConfig?.access,'public');assert.equal(m.publishConfig?.registry,'https://registry.npmjs.org/');assert.notEqual(m.license,'UNLICENSED');assert.ok(fs.existsSync(path.join(dir,'LICENSE')),'A release must include its selected license');}
  assert.deepEqual(Object.keys(m.exports),['.']);
  assert.deepEqual(m.exports['.'],{types:'./dist/index.d.ts',import:'./dist/index.js',default:'./dist/index.js'});
  assert.ok(m.files.includes('dist')&&!m.files.includes('src'));
  graph.set(m.name,Object.keys(m.dependencies??{}).filter(dep=>dep.startsWith('@voxkera/')));
  const adapter=name.endsWith('-babylon');
  if(adapter) {assert.equal(m.peerDependencies['@babylonjs/core'],'7.54.3');assert.equal(m.devDependencies['@babylonjs/core'],'7.54.3');assert.ok(!m.dependencies['@babylonjs/core']);}
  else assert.ok(!m.dependencies?.['@babylonjs/core']&&!m.peerDependencies?.['@babylonjs/core']);
  for(const file of walk(path.join(dir,'src')).filter(p=>p.endsWith('.ts'))) {
    const source=fs.readFileSync(file,'utf8'), ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    fileGraph.set(file,[]);
    function visit(node) {
      let spec;
      if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier) spec=node.moduleSpecifier.text;
      else if(ts.isImportTypeNode(node))spec=node.argument.literal?.text;
      else if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword){
        const argument=node.arguments[0];
        // The Worker loads a V05 module supplied by the host application's backend configuration.
        const wasmLoader=name==='voxel-babylon'&&path.basename(file)==='runtime-rust-kernel.ts'&&
          ts.isIdentifier(argument)&&argument.text==='url';
        assert.ok(ts.isStringLiteral(argument)||wasmLoader,`${file}: computed import requires review`);
        if(ts.isStringLiteral(argument)) spec=argument.text;
      }
      if(spec){
        assert.ok(!/(@tower\/|shared|client\/|server\/)/.test(spec),`${file}: reverse dependency ${spec}`);
        if(spec.startsWith('.')) {
          const target=path.resolve(path.dirname(file),spec.replace(/\.js$/,'.ts'));
          assert.ok(target.startsWith(path.join(dir,'src')+path.sep),`${file}: escaped package src`);
          assert.ok(fs.existsSync(target),`Missing ${target}`);fileGraph.get(file).push(target);
        } else {
          const dep=spec.startsWith('@')?spec.split('/').slice(0,2).join('/'):spec.split('/')[0];
          assert.ok(Object.hasOwn(m.dependencies??{},dep)||Object.hasOwn(m.peerDependencies??{},dep),`${m.name}: undeclared ${dep}`);
          if(dep.startsWith('@voxkera/')) {assert.equal(spec,dep,'No engine deep imports');assert.equal(m.dependencies[dep],versions.get(dep),'Use the exact sibling package version');}
        }
      }
      ts.forEachChild(node,visit);
    }
    visit(ast);
    assert.ok(!/\b(VOXEL_BUILDERS|towerBase|towerAccent|relicAccent|enemyEye|SLOT_CATALOG)\b/.test(source),`${file}: game API leaked`);
  }
}
function acyclic(g) {
  const visited=new Set(),active=new Set();
  function visit(n,trail){assert.ok(!active.has(n),`Cycle: ${[...trail,n].join(' -> ')}`);if(visited.has(n))return;active.add(n);for(const to of g.get(n)??[])visit(to,[...trail,n]);active.delete(n);visited.add(n);}
  for(const n of g.keys())visit(n,[]);
}
acyclic(graph);acyclic(fileGraph);
console.log(`PASS six package boundaries, peer dependencies, public roots, no reverse imports or source/package cycles (${fileGraph.size} source files)`);
