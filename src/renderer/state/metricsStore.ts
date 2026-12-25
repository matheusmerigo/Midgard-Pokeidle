import { useCallback, useSyncExternalStore } from 'react';
import type { AppSnapshot, MetricsUpdate, SlotMetrics } from '../../shared/types';

export interface TotalMetrics {
  totalCpu: number;
  totalMemoryMB: number;
}

let currentTotal: TotalMetrics = { totalCpu: 0, totalMemoryMB: 0 };
const slotCache = new Map<string, SlotMetrics>();

const totalListeners = new Set<() => void>();
const slotListeners = new Map<string, Set<() => void>>();

function notifySet(set: Set<() => void> | undefined): void {
  if (!set) return;
  for (const listener of set) listener();
}

export function setMetrics(next: MetricsUpdate): void {
  const totalChanged =
    currentTotal.totalCpu !== next.totalCpu || currentTotal.totalMemoryMB !== next.totalMemoryMB;
  const changedSlotIds: string[] = [];

  for (const [key, incoming] of Object.entries(next.slots)) {
    const cached = slotCache.get(key);
    if (!cached || cached.cpuPercent !== incoming.cpuPercent || cached.memoryMB !== incoming.memoryMB) {
      slotCache.set(key, { cpuPercent: incoming.cpuPercent, memoryMB: incoming.memoryMB });
      changedSlotIds.push(key);
    }
  }
  for (const key of [...slotCache.keys()]) {
    if (!(key in next.slots)) {
      slotCache.delete(key);
      changedSlotIds.push(key);
    }
  }

  if (!totalChanged && changedSlotIds.length === 0) return;

  if (totalChanged) {
    currentTotal = { totalCpu: next.totalCpu, totalMemoryMB: next.totalMemoryMB };
    notifySet(totalListeners);
  }
  for (const id of changedSlotIds) {
    notifySet(slotListeners.get(id));
  }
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

function subscribeTotal(listener: () => void): () => void {
  totalListeners.add(listener);
  return () => totalListeners.delete(listener);
}

function getTotalSnapshot(): TotalMetrics {
  return currentTotal;
}

export function useTotalMetrics(): TotalMetrics {
  return useSyncExternalStore(subscribeTotal, getTotalSnapshot);
}

export function useSlotMetrics(slotId: string): SlotMetrics | undefined {
  const subscribeSlot = useCallback(
    (listener: () => void) => {
      let set = slotListeners.get(slotId);
      if (!set) {
        set = new Set();
        slotListeners.set(slotId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) slotListeners.delete(slotId);
      };
    },
    [slotId],
  );
  const getSlotSnapshot = useCallback(() => slotCache.get(slotId), [slotId]);
  return useSyncExternalStore(subscribeSlot, getSlotSnapshot);
}
