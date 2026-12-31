import './studio.css';

const query = new URLSearchParams(location.search);
// Keep existing deep links to the character editor, review and profiling tools.
const character = query.get('workspace') === 'character' ||
  ['review', 'capture-review', 'studio-test', 'model-benchmark', 'instance-benchmark', 'runtime-model-pipeline'].some(key => query.has(key));
if (character) void import('./character-main.js');
else void import('./map-studio.js');
