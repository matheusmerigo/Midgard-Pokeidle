import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_STREAM_FLAGS,
  normalizeStreamFlags,
  STREAM_FLAG_KEYS,
  type StreamOptimizationFlags,
} from '../../shared/streamFlags';

const MAX_LOG_BYTES = 2 * 1024 * 1024;

export interface MetricsProcessSample {
  pid?: number;
  type: string;
  cpu: { percentCPUUsage: number };
  memory: { privateBytes?: number; workingSetSize: number };
}

export interface MetricsBucket {
  count: number;
  cpu: number;
  workingSetMB: number;
  privateMB: number;
}

export interface MetricsContext {
  streamPids?: Iterable<number>;
  gamePids?: Iterable<number>;
  streamFlags?: StreamOptimizationFlags;
}

export interface StreamFlagSummary {
  flagLabel: string;
  samples: number;
  avgStreamPrivateMB: number;
  avgStreamWorkingSetMB: number;
  avgStreamCpu: number;
  avgGpuMB: number;
  avgTotalMB: number;
  avgTotalCpu: number;
}

export function processMemoryMB(memory: MetricsProcessSample['memory']): number {
  const kb = memory.privateBytes && memory.privateBytes > 0 ? memory.privateBytes : memory.workingSetSize;
  return Math.round(kb / 1024);
}

function emptyBucket(): MetricsBucket {
  return { count: 0, cpu: 0, workingSetMB: 0, privateMB: 0 };
}

function addSampleToBucket(bucket: MetricsBucket, proc: MetricsProcessSample): void {
  const cpu = Number((proc.cpu?.percentCPUUsage ?? 0).toFixed(1));
  const workingSetMB = Math.round((proc.memory?.workingSetSize ?? 0) / 1024);
  const privateMB = processMemoryMB(proc.memory);
  bucket.count += 1;
  bucket.cpu = Number((bucket.cpu + cpu).toFixed(1));
  bucket.workingSetMB += workingSetMB;
  bucket.privateMB += privateMB;
}

export function formatActiveStreamFlags(raw?: StreamOptimizationFlags): string {
  const flags = normalizeStreamFlags(raw, DEFAULT_STREAM_FLAGS);
  const enabled = STREAM_FLAG_KEYS.filter((key) => flags[key]);
  return enabled.length === 0 ? 'baseline' : enabled.join('+');
}

export function summarizeStreamMetricsLog(lines: Iterable<string>): StreamFlagSummary[] {
  const groups = new Map<
    string,
    {
      samples: number;
      streamPrivateMB: number;
      streamWorkingSetMB: number;
      streamCpu: number;
      gpuMB: number;
      totalMB: number;
      totalCpu: number;
    }
  >();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (parsed.kind !== 'metrics') continue;
    const label = formatActiveStreamFlags(parsed.streamFlags as StreamOptimizationFlags | undefined);
    const streamViews = (parsed.streamViews ?? {}) as Partial<MetricsBucket>;
    const gpu = (parsed.gpu ?? {}) as Partial<MetricsBucket>;
    const acc = groups.get(label) ?? {
      samples: 0,
      streamPrivateMB: 0,
      streamWorkingSetMB: 0,
      streamCpu: 0,
      gpuMB: 0,
      totalMB: 0,
      totalCpu: 0,
    };
    acc.samples += 1;
    acc.streamPrivateMB += Number(streamViews.privateMB ?? 0);
    acc.streamWorkingSetMB += Number(streamViews.workingSetMB ?? 0);
    acc.streamCpu += Number(streamViews.cpu ?? 0);
    acc.gpuMB += Number(gpu.privateMB ?? gpu.workingSetMB ?? 0);
    acc.totalMB += Number(parsed.totalMB ?? 0);
    acc.totalCpu += Number(parsed.totalCpu ?? 0);
    groups.set(label, acc);
  }

  const round1 = (value: number): number => Number(value.toFixed(1));
  return [...groups.entries()].map(([flagLabel, acc]) => ({
    flagLabel,
    samples: acc.samples,
    avgStreamPrivateMB: round1(acc.streamPrivateMB / acc.samples),
    avgStreamWorkingSetMB: round1(acc.streamWorkingSetMB / acc.samples),
    avgStreamCpu: round1(acc.streamCpu / acc.samples),
    avgGpuMB: round1(acc.gpuMB / acc.samples),
    avgTotalMB: round1(acc.totalMB / acc.samples),
    avgTotalCpu: round1(acc.totalCpu / acc.samples),
  }));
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

  logMetrics(metrics: MetricsProcessSample[], context?: MetricsContext): void {
    const byType: Record<string, { count: number; cpu: number; memMB: number }> = {};
    const streamPidSet = new Set(context?.streamPids ?? []);
    const gamePidSet = new Set(context?.gamePids ?? []);
    const streamViews = emptyBucket();
    const gameViews = emptyBucket();
    const gpu = emptyBucket();
    let totalCpu = 0;
    let totalMB = 0;

    for (const proc of metrics) {
      const cpu = Number((proc.cpu?.percentCPUUsage ?? 0).toFixed(1));
      const memMB = processMemoryMB(proc.memory);
      totalCpu += cpu;
      totalMB += memMB;

      const bucket = byType[proc.type] ?? { count: 0, cpu: 0, memMB: 0 };
      bucket.count += 1;
      bucket.cpu = Number((bucket.cpu + cpu).toFixed(1));
      bucket.memMB += memMB;
      byType[proc.type] = bucket;

      if (proc.type === 'GPU') {
        addSampleToBucket(gpu, proc);
      }
      if (proc.pid !== undefined && streamPidSet.has(proc.pid)) {
        addSampleToBucket(streamViews, proc);
      }
      if (proc.pid !== undefined && gamePidSet.has(proc.pid)) {
        addSampleToBucket(gameViews, proc);
      }
    }

    this.appendLine(
      JSON.stringify({
        ts: new Date().toISOString(),
        kind: 'metrics',
        streamFlags: normalizeStreamFlags(context?.streamFlags, DEFAULT_STREAM_FLAGS),
        totalMB,
        totalCpu: Number(totalCpu.toFixed(1)),
        streamViews,
        gameViews,
        gpu,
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
