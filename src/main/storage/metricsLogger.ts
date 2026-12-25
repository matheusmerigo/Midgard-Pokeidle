import fs from 'node:fs';
import path from 'node:path';

const MAX_LOG_BYTES = 2 * 1024 * 1024;

export interface MetricsProcessSample {
  type: string;
  cpu: { percentCPUUsage: number };
  memory: { privateBytes?: number; workingSetSize: number };
}

export class MetricsLogger {
  private readonly logPath: string;
  private readonly backupPath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string) {
    const dir = path.join(userDataDir, 'logs');
    this.logPath = path.join(dir, 'metrics.log');
    this.backupPath = `${this.logPath}.1`;
  }

  appendLine(line: string): void {
    this.queue = this.queue
      .catch(() => {})
      .then(async () => {
        await fs.promises.mkdir(path.dirname(this.logPath), { recursive: true });
        try {
          const st = await fs.promises.stat(this.logPath);
          if (st.size >= MAX_LOG_BYTES) {
            await fs.promises.rm(this.backupPath, { force: true }).catch(() => {});
            await fs.promises.rename(this.logPath, this.backupPath).catch(() => {});
          }
        } catch {
          // File does not exist yet.
        }
        await fs.promises.appendFile(this.logPath, `${line}\n`, 'utf8');
      })
      .catch(() => {});
  }

  logMetrics(metrics: MetricsProcessSample[]): void {
    const byType: Record<string, { count: number; cpu: number; memMB: number }> = {};
    let totalCpu = 0;
    let totalMB = 0;

    for (const proc of metrics) {
      const cpu = Number((proc.cpu?.percentCPUUsage ?? 0).toFixed(1));
      const memKB = proc.memory?.privateBytes ?? proc.memory?.workingSetSize ?? 0;
      const memMB = Math.round(memKB / 1024);
      totalCpu += cpu;
      totalMB += memMB;

      const bucket = byType[proc.type] ?? { count: 0, cpu: 0, memMB: 0 };
      bucket.count += 1;
      bucket.cpu = Number((bucket.cpu + cpu).toFixed(1));
      bucket.memMB += memMB;
      byType[proc.type] = bucket;
    }

    this.appendLine(
      JSON.stringify({
        ts: new Date().toISOString(),
        kind: 'metrics',
        totalMB,
        totalCpu: Number(totalCpu.toFixed(1)),
        byType,
      }),
    );
  }

  logCrash(
    kind: 'render-process-gone' | 'child-process-gone',
    target: string,
    reason: string,
    exitCode?: number,
  ): void {
    this.appendLine(
      JSON.stringify({
        ts: new Date().toISOString(),
        kind,
        target,
        reason,
        exitCode,
      }),
    );
  }

  logError(kind: 'uncaughtException' | 'unhandledRejection', err: unknown): void {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    this.appendLine(
      JSON.stringify({
        ts: new Date().toISOString(),
        kind,
        message: message.slice(0, 2000),
      }),
    );
  }
}
