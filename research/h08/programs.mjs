export const programs = [
  { loops: 1, factor: 2, exit: 'normal' },
  { loops: 2, factor: -1, exit: 'early' },
  { loops: 4, factor: 3, exit: 'throw' },
  { loops: 3, factor: 0, exit: 'normal' },
  { loops: 5, factor: 2, exit: 'early' },
  { loops: 1, factor: -2, exit: 'throw' },
];

export function source() {
  const functions = programs.map(({ loops, factor, exit }, index) => {
    const branch = {
      normal: '',
      early: 'if (salt < 0) return [sum, alias.value];',
      throw: "if (salt < 0) throw new RangeError('branch');",
    }[exit];
    return `
export function program${index}(input: number, salt: number) {
  const root = new Entry();
  const child = new Entry();
  root.value = input;
  child.value = salt;
  root.child = child;
  const alias = root.child;
  if (!alias) throw new Error('lost child');
  const [offset, bound] = [salt, ${loops}];
  const term = (index: number) => index % 2 === 0 ? input : offset;
  let sum = root.value;
  try {
    for (let i = 0; i < bound; i++) sum += term(i) * ${factor};
    root.child = null;
    ${branch}
    return [sum + 1, alias.value];
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return [sum, -alias.value];
  }
}`;
  });
  return `import { f64, ref, struct } from '@arv/threads';
interface Entry {
  value: number;
  child: Entry | null;
}
const Entry = struct<Entry>({ value: f64, child: ref<Entry>() });
${functions.join('\n')}
export const evaluate = [${programs.map((_, index) => `program${index}`).join(', ')}];
`;
}

export function reference(index, input, salt) {
  const { loops, factor, exit } = programs[index];
  const even = Math.ceil(loops / 2);
  const sum = input + factor * (even * input + (loops - even) * salt);
  if (salt < 0 && exit === 'early') return [sum, salt];
  if (salt < 0 && exit === 'throw') return [sum, -salt];
  return [sum + 1, salt];
}
