import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';

const here = import.meta.dirname;
const tasks = JSON.parse(readFileSync(join(here,'tasks.json')));
const file = 'packages/voxel-core/src/voxel-greedy.ts';
const lines = readFileSync(file,'utf8').split(/\r?\n/);
const hash = text => createHash('sha256').update(text).digest('hex');
const folder = resolve(process.argv[2]);
mkdirSync(folder,{recursive:true});
const cli = spawnSync('codex',['--version'],{encoding:'utf8'}).stdout.trim();
const journal = row => appendFileSync(join(folder,'calls.ndjson'),JSON.stringify(row)+'\n');
const args = ['exec','--ignore-user-config','--ephemeral','--json','--disable','shell_tool',
  '--skip-git-repo-check','-s','read-only','-c','model_reasoning_effort="low"','-c','web_search="disabled"','-'];
for (const [index,[name,lo,hi,goal]] of tasks.entries()) {
  const modes = index%2 ? ['runner','ordinary'] : ['ordinary','runner'];
  for (const mode of modes) {
    const id = mode+'-'+name;
    const dest = join(folder,id+'.json');
    if (existsSync(dest)) continue;
    const ordinary = mode === 'ordinary';
    const source = lines.map((s,i) => ordinary || (i+1>=lo && i+1<=hi) || i<18 ? (i+1)+' '+s : '').filter(Boolean).join('\n');
    const prompt = [
      'Voxkera TypeScript mesher. Implement exactly one local experiment. '+goal,
      'Replace whole lines only in inclusive range '+lo+'..'+hi+'. Preserve all APIs and types. Use the smallest edits. No tools.',
      'Return raw JSON only: {"edits":[{"first":number,"last":number,"code":"replacement lines without numbers"}]'+
        (ordinary ? ',"metric":"median","minimumPercent":number' : '')+'}. Nonoverlapping edits. No markdown.',
      ordinary ? 'Inspect the implementation and preselect your own evaluation rule for this task. Choose metric median or p95 of all mesh calls across 6 fixtures, and a minimum percentage reduction between 0 and 100. Geometry must match.' :
        'Independent verification requires equal geometry, speed above noise and bounded regressions. Only supply edits.',
      source
    ].join('\n');
    const start = performance.now();
    const meta = {id,cli,sourceHash:hash(lines.join('\n')),promptHash:hash(prompt),at:new Date().toISOString()};
    journal({...meta,event:'started'});
    const run = spawnSync('codex',args,{cwd:folder,input:prompt,encoding:'utf8',timeout:120000,windowsHide:true,maxBuffer:2**22});
    const ms = performance.now()-start;
    const events = (run.stdout||'').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
    const usage = events.find(e=>e.type==='turn.completed')?.usage ?? null;
    const items = events.filter(e=>e.type==='item.completed').map(e=>e.item);
    const message = items.filter(e=>e.type==='agent_message').at(-1)?.text;
    try {
      if (run.status!==0 || !usage || !message || items.some(i=>/command|file_change|mcp_tool|web_search|collab/.test(i.type)))
        throw Error('Invalid CLI turn: '+(events.at(-1)?.type ?? run.error?.code));
      const proposal = JSON.parse(message.replace(/^\x60{3}(json)?\s*|\s*\x60{3}$/g,''));
      if (!proposal.edits?.length || (ordinary && (!['median','p95'].includes(proposal.metric) ||
        !(Number.isFinite(proposal.minimumPercent) && proposal.minimumPercent>=0 && proposal.minimumPercent<=100)))) throw Error('Invalid proposal');
      writeFileSync(dest,JSON.stringify(proposal,null,2)+'\n');
      journal({...meta,event:'finished',ms,usage,proposalHash:hash(JSON.stringify(proposal))});
      console.log(id,Math.round(ms),usage.input_tokens,usage.output_tokens);
    } catch (e) {
      journal({...meta,event:'failed',ms,usage,error:e.message.slice(0,120)});
      console.error(id,e.message.slice(0,120));
      if (!usage) process.exit(1);
    }
  }
}
