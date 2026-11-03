import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { characterRecipeJsonSchema, createCharacterAuthoringPrompt } from '@voxkera/engine-recipe';

const { values } = parseArgs({ options: {
  brief: { type: 'string' }, 'brief-file': { type: 'string' }, output: { type: 'string' },
} });
if (values.brief && values['brief-file']) throw new Error('Use --brief or --brief-file, not both');
const root = fileURLToPath(new URL('../', import.meta.url));
const brief = values['brief-file'] ? readFileSync(values['brief-file'], 'utf8') : values.brief;
const output = resolve(values.output ?? join(root, 'artifacts/character-authoring'));
mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'chat-prompt.md'), createCharacterAuthoringPrompt(brief));
writeFileSync(join(output, 'character.schema.json'), JSON.stringify(characterRecipeJsonSchema(), null, 2) + '\n');
writeFileSync(join(output, 'starter.json'), readFileSync(join(root, 'packages/engine-recipe/skills/tower-assets/assets/starter.json')));
console.log(`Chat authoring kit: ${output}\nAttach chat-prompt.md to an ordinary chat. Paste the returned JSON into the character editor.\nThe starter is an example, not required anatomy; schema validation alone is not compile/visual approval.`);
