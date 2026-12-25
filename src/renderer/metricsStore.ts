import { useSyncExternalStore } from 'react';
import type { AppSnapshot, MetricsUpdate, SlotMetrics } from '../shared/types';

let current: MetricsUpdate = { totalCpu: 0, totalMemoryMB: 0, slots: {} };
const listeners = new Set<() => void>();

function isSameMetrics(a: MetricsUpdate, b: MetricsUpdate): boolean {
  if (a.totalCpu !== b.totalCpu || a.totalMemoryMB !== b.totalMemoryMB) return false;
  const aKeys = Object.keys(a.slots);
  const bKeys = Object.keys(b.slots);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    const am = a.slots[key];
    const bm = b.slots[key];
    if (!bm || am.cpuPercent !== bm.cpuPercent || am.memoryMB !== bm.memoryMB) return false;
  }
  return true;
}

export function setMetrics(next: MetricsUpdate): void {
  if (isSameMetrics(current, next)) return;
  current = next;
  for (const listener of listeners) listener();
}

export function syncMetricsFromSnapshot(snap: AppSnapshot): void {
  const slots: Record<string, SlotMetrics> = {};
  for (const [id, rt] of Object.entries(snap.runtime)) {
    slots[id] = { cpuPercent: rt.cpuPercent, memoryMB: rt.memoryMB };
  }
  setMetrics({
    totalCpu: snap.totalCpu,
    totalMemoryMB: snap.totalMemoryMB,
    slots,
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): MetricsUpdate {
  return current;
}

export function useMetrics(): MetricsUpdate {
  return useSyncExternalStore(subscribe, getSnapshot);
}
