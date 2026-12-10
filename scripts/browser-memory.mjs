import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

async function processMetrics(processes, gpuMemory) {
  if (process.platform === 'win32') {
    const ids = processes.map(item => item.id).filter(Number.isSafeInteger);
    if (!ids.length) return new Map();
    const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const processCommand = `$ids = @(${ids.join(',')}); $rows = Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64,WorkingSet64,PeakWorkingSet64`;
    const counters = String.raw`
      $samples = @(Get-Counter -Counter '\GPU Process Memory(*)\Dedicated Usage','\GPU Process Memory(*)\Shared Usage' -ErrorAction SilentlyContinue |
        ForEach-Object { $_.CounterSamples } | Where-Object { $_.Status -in 0,1 -and $_.InstanceName -match '^pid_(\d+)_' -and $ids -contains [int]$Matches[1] } |
        Select-Object Path,InstanceName,CookedValue)
    `;
    const command = `${processCommand}; ${gpuMemory ? counters : '$samples = @()'}; ConvertTo-Json -InputObject @{ rows = @($rows); gpu = @($samples) } -Compress`;
    const { stdout } = await execute(executable, ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 10_000 });
    const { rows, gpu } = JSON.parse(stdout);
    const metrics = new Map(rows.map(row => [row.Id, { privateBytes: row.PrivateMemorySize64, residentBytes: row.WorkingSet64,
      peakResidentBytes: row.PeakWorkingSet64, ...(gpuMemory && { gpuMemory: null }) }]));
    for (const sample of gpu) {
      const id = Number(/^pid_(\d+)_/.exec(sample.InstanceName)?.[1]);
      const row = metrics.get(id);
      if (!row) continue;
      const memory = row.gpuMemory ??= { dedicatedBytes: 0, sharedBytes: 0 };
      if (sample.Path.endsWith('dedicated usage')) memory.dedicatedBytes += Math.round(sample.CookedValue);
      else if (sample.Path.endsWith('shared usage')) memory.sharedBytes += Math.round(sample.CookedValue);
    }
    return metrics;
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

export async function createBrowserMemoryProbe(browser, page, { gpuMemory = false } = {}) {
  const browserSession = await browser.newBrowserCDPSession();
  const pageSession = await page.context().newCDPSession(page);
  return {
    async snapshot() {
      const [heap, dom, { processInfo }] = await Promise.all([
        pageSession.send('Runtime.getHeapUsage'),
        pageSession.send('Memory.getDOMCounters'),
        browserSession.send('SystemInfo.getProcessInfo'),
      ]);
      let metrics;
      let processMetricsError;
      try {
        metrics = await processMetrics(processInfo, gpuMemory);
      } catch (error) {
        if (process.platform !== 'win32' || !error.killed || error.signal !== 'SIGTERM') throw error;
        processMetricsError = 'Windows process memory sampling timed out';
      }
      return { heap, dom, ...(gpuMemory && { gpuSource: process.platform === 'win32' ? 'Windows GPU Process Memory counters' : null }),
        ...(processMetricsError && { processMetricsError }),
        processes: processInfo.map(({ id, type, cpuTime }) => ({
        id, type, cpuTime, ...metrics?.get(id),
      })) };
    },
    collectGarbage() { return pageSession.send('HeapProfiler.collectGarbage'); },
    async close() {
      await Promise.allSettled([browserSession.detach(), pageSession.detach()]);
    },
  };
}
