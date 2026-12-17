import { fixtures, worker } from './build.mjs';
import { runInNewContext } from 'node:vm';
const self = { postMessage(reply, transfer) {
  if (reply.error) throw Error(reply.error);
  for (const [site, bytes] of Object.entries(reply.stats)) totals[site] = (totals[site] ?? 0) + bytes;
  structuredClone(reply, { transfer });
}};
const totals = {};
runInNewContext(await worker(false), { self, performance, TextDecoder, TextEncoder });
for (const { text } of await fixtures())
  await self.onmessage({ data: { source: new TextEncoder().encode(text), maxPreparedBytes: 2 ** 28 } });
console.log(totals);
