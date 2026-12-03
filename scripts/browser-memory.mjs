import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

async function processMetrics(processes) {
  if (process.platform === 'win32') {
    const ids = processes.map(item => item.id).filter(Number.isSafeInteger);
    if (!ids.length) return new Map();
    const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const command = `$rows = Get-Process -Id ${ids.join(',')} -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64,WorkingSet64,PeakWorkingSet64; ConvertTo-Json -InputObject @($rows) -Compress`;
    const { stdout } = await execute(executable, ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 10_000 });
    return new Map(JSON.parse(stdout).map(row => [row.Id, { privateBytes: row.PrivateMemorySize64, residentBytes: row.WorkingSet64,
      peakResidentBytes: row.PeakWorkingSet64 }]));
  }
  if (process.platform === 'linux') {
    return new Map(await Promise.all(processes.map(async ({ id }) => {
      try {
        const status = await readFile(`/proc/${id}/status`, 'utf8');
        const rss = /^VmRSS:\s+(\d+) kB$/m.exec(status);
        const hwm = /^VmHWM:\s+(\d+) kB$/m.exec(status);
        return [id, { residentBytes: rss ? Number(rss[1]) * 1024 : undefined,
          peakResidentBytes: hwm ? Number(hwm[1]) * 1024 : undefined }];
      } catch (error) {
        if (error.code === 'ENOENT') return [id, {}];
        throw error;
      }
    })));
  }
  return new Map();
}

export async function createBrowserMemoryProbe(browser, page) {
  const browserSession = await browser.newBrowserCDPSession();
  const pageSession = await page.context().newCDPSession(page);
  return {
    async snapshot() {
      const [heap, dom, { processInfo }] = await Promise.all([
        pageSession.send('Runtime.getHeapUsage'),
        pageSession.send('Memory.getDOMCounters'),
        browserSession.send('SystemInfo.getProcessInfo'),
      ]);
      const metrics = await processMetrics(processInfo);
      return { heap, dom, processes: processInfo.map(({ id, type, cpuTime }) => ({
        id, type, cpuTime, ...metrics.get(id),
      })) };
    },
    collectGarbage() { return pageSession.send('HeapProfiler.collectGarbage'); },
    async close() {
      await Promise.allSettled([browserSession.detach(), pageSession.detach()]);
    },
  };
}
