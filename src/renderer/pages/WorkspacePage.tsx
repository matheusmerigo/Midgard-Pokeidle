import { Icon } from '@iconify/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { resolveGridDimensions } from '../../shared/grid';
import type { AppSnapshot, LayoutRect, Slot, SlotMetrics } from '../../shared/types';
import type { ConfirmRequest } from '../modals/ConfirmModal';
import { useSlotMetrics } from '../state/metricsStore';
import { getConnectionsIconClass, hasSlotConnection } from '../state/streamHelpers';

function SlotMetricsPill({ slotId, fallback }: { slotId: string; fallback: SlotMetrics }) {
  const slotMetric = useSlotMetrics(slotId) ?? fallback;
  return (
    <div className="mg-slot-metrics inline-flex items-center gap-1.5 rounded bg-[#1A1A1A] border border-white/[0.08] px-1.5 h-[22px] text-[10px] text-white/70 tabular-nums mr-0.5">
      <span className="inline-flex items-center gap-1">
        <Icon icon="solar:cpu-bolt-bold-duotone" className="w-3 h-3 shrink-0 text-emerald-400" />
        <span className="text-white/90 font-medium w-[30px] text-right">
          {slotMetric.cpuPercent.toFixed(1)}%
        </span>
      </span>
      <span className="text-white/20">|</span>
      <span className="inline-flex items-center gap-1">
        <Icon icon="solar:server-square-bold-duotone" className="w-3 h-3 shrink-0 text-sky-400" />
        <span className="text-white/90 font-medium w-[42px] text-right">{slotMetric.memoryMB} MB</span>
      </span>
    </div>
  );
}

interface WorkspacePageProps {
  snapshot: AppSnapshot;
  ecoSnapshots: Record<string, string>;
  modalOpen: boolean;
  onAddAccount: () => void;
  onOpenStream: (slot: Slot) => void;
  onOpenExtensions: (slot: Slot) => void;
  onOpenRebuy: (slot: Slot) => void;
  onSetUi: (patch: Partial<AppSnapshot['ui']>) => void;
  onRequestConfirm: (req: ConfirmRequest) => void;
}

export function WorkspacePage({
  snapshot,
  ecoSnapshots,
  modalOpen,
  onAddAccount,
  onOpenStream,
  onOpenExtensions,
  onOpenRebuy,
  onSetUi,
  onRequestConfirm,
}: WorkspacePageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [pageAnchor, setPageAnchor] = useState<string | null>(null);
  const [graceSlotId, setGraceSlotId] = useState<string | null>(null);
  const prevActiveIdRef = useRef<string | null>(null);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const groupSlots =
    snapshot.groups.length === 0
      ? snapshot.slots
      : snapshot.slots.filter((s) => s.groupId === snapshot.ui.activeGroupId);
  const isGrid = snapshot.ui.viewMode === 'grid';
  const activeSlot: Slot | null = isGrid
    ? (groupSlots.find((s) => s.id === snapshot.ui.activeSlotId) ?? null)
    : (groupSlots.find((s) => s.id === snapshot.ui.activeSlotId) ?? groupSlots[0] ?? null);
  const gridPreset = snapshot.ui.gridPreset || 'auto';
  const gridDims = resolveGridDimensions(gridPreset, groupSlots.length);
  const pageIndex = Math.floor(
    Math.max(
      0,
      groupSlots.findIndex((slot) => slot.id === (activeSlot?.id ?? pageAnchor)),
    ) / gridDims.capacity,
  );
  const pageStart = pageIndex * gridDims.capacity;
  const changePage = (index: number) => {
    const target = groupSlots[index * gridDims.capacity];
    if (!target) return;
    setPageAnchor(target.id);
    onSetUi({ activeSlotId: target.id });
  };

  const layoutKey = JSON.stringify([
    isGrid,
    gridPreset,
    pageStart,
    activeSlot?.id,
    graceSlotId,
    modalOpen,
    groupSlots.map(({ id, ecoMode }) => [id, ecoMode, snapshot.runtime[id]?.warming ?? null]),
  ]);
  useLayoutEffect(() => {
    const root = stageRef.current;
    if (!root || modalOpen) {
      void window.midgard.setLayout([]);
      return;
    }
    const stages = root.querySelectorAll<HTMLElement>('[data-slot-stage][data-running="true"]');
    let last = '';
    let disposed = false;
    function syncLayout() {
      if (disposed) return;
      const rects: LayoutRect[] = [];
      for (const stage of stages) {
        const id = stage.dataset.slotStage;
        if (!id || !stage.isConnected) continue;
        const box = stage.getBoundingClientRect();
        const x = Math.round(box.left);
        const y = Math.round(box.top);
        const width = Math.round(box.right) - x;
        const height = Math.round(box.bottom) - y;
        if (width >= 2 && height >= 2) {
          rects.push({ id, x, y, width, height, ecoPaused: stage.dataset.ecoPaused === '1' });
        }
      }
      const scale = window.devicePixelRatio;
      const signature = JSON.stringify([layoutKey, scale, rects]);
      if (last === signature) return;
      last = signature;
      void window.midgard.setLayout(rects, scale);
    }
    syncLayout();
    const observer = new ResizeObserver(syncLayout);
    const offMeasure = window.midgard.onMeasureWorkspace(syncLayout);
    observer.observe(root);
    for (const stage of stages) observer.observe(stage);
    const watchScale = () => window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    let resolution = watchScale();
    function onScale() {
      resolution.removeEventListener('change', onScale);
      resolution = watchScale();
      resolution.addEventListener('change', onScale);
      syncLayout();
    }
    resolution.addEventListener('change', onScale);
    window.addEventListener('resize', syncLayout);
    return () => {
      disposed = true;
      offMeasure();
      resolution.removeEventListener('change', onScale);
      window.removeEventListener('resize', syncLayout);
      observer.disconnect();
    };
  }, [layoutKey, modalOpen]);

  useEffect(() => {
    const nextId = isGrid ? (activeSlot?.id ?? null) : null;
    if (nextId) setPageAnchor(nextId);
    const prevId = prevActiveIdRef.current;
    prevActiveIdRef.current = nextId;

    if (nextId && nextId === graceSlotId) {
      if (graceTimerRef.current) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      setGraceSlotId(null);
    }

    if (prevId && prevId !== nextId && isGrid) {
      if (graceTimerRef.current) clearTimeout(graceTimerRef.current);
      setGraceSlotId(prevId);
      graceTimerRef.current = setTimeout(() => {
        graceTimerRef.current = null;
        setGraceSlotId(null);
      }, 5_000);
    } else if (!isGrid) {
      if (graceTimerRef.current) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      setGraceSlotId(null);
    }
  }, [isGrid, activeSlot?.id, graceSlotId]);

  useEffect(() => {
    return () => {
      if (graceTimerRef.current) clearTimeout(graceTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isGrid || !snapshot.ui.activeSlotId || modalOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Element) || !target.isConnected || target.closest('[data-slot-card]')) return;
      onSetUi({ activeSlotId: null });
    };
    document.addEventListener('mousedown', onPointerDown, true);
    return () => document.removeEventListener('mousedown', onPointerDown, true);
  }, [isGrid, snapshot.ui.activeSlotId, modalOpen, onSetUi]);

  useLayoutEffect(
    () => () => {
      void window.midgard.setLayout([]);
    },
    [],
  );

  const renderSlotCard = (slot: Slot, focusMode: boolean) => {
    const rt = snapshot.runtime[slot.id];
    const running = Boolean(rt);
    const isMuted = slot.muted || snapshot.settings.muteAll;
    const isActive = activeSlot?.id === slot.id;
    const switchingFromPrev =
      !focusMode &&
      prevActiveIdRef.current === slot.id &&
      prevActiveIdRef.current !== (activeSlot?.id ?? null);
    const keepLive = isActive || graceSlotId === slot.id || switchingFromPrev;
    const ecoPaused = !focusMode && running && slot.ecoMode !== 'normal' && !keepLive && !rt?.warming;
    const snapUrl = ecoSnapshots[slot.id];
    const currentZoom = focusMode ? slot.focusZoomFactor || 1 : slot.zoomFactor || 1;
    const zoomKey = focusMode ? 'focusZoomFactor' : 'zoomFactor';

    return (
      <div
        key={slot.id}
        data-slot-card={slot.id}
        onMouseDown={(e) => {
          e.nativeEvent.stopPropagation();
          if (!focusMode && !isActive && !(e.target as Element).closest('button')) {
            onSetUi({ activeSlotId: slot.id });
          }
        }}
        className={`mg-slot-card min-h-0 min-w-0 rounded-md bg-[#141414] border border-white/[0.06] flex flex-col overflow-hidden ${
          focusMode ? 'h-full w-full' : ''
        }`}
      >
        <div
          className={`mg-slot-header shrink-0 h-8 pl-2 pr-[5px] flex items-center justify-between gap-2 text-[11px] transition-colors duration-150 ${
            !focusMode && isActive ? 'bg-white/[0.03]' : ''
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`h-1.5 w-1.5 rounded-full shrink-0 ${running ? 'bg-emerald-400' : 'bg-white/25'}`}
            />
            <span
              className={`font-medium truncate transition-colors duration-150 ${
                focusMode || isActive ? 'text-white' : 'text-white/65'
              }`}
            >
              {slot.name}
            </span>
          </div>

          <div className="mg-slot-controls flex items-center gap-1 shrink-0">
            {rt && <SlotMetricsPill slotId={slot.id} fallback={rt} />}
            <button
              type="button"
              onClick={() =>
                void window.midgard.updateSlot(slot.id, {
                  [zoomKey]: Number((currentZoom - 0.1).toFixed(2)),
                })
              }
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon icon="solar:magnifer-zoom-out-bold-duotone" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                void window.midgard.updateSlot(slot.id, {
                  [zoomKey]: Number((currentZoom + 0.1).toFixed(2)),
                })
              }
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon icon="solar:magnifer-zoom-in-bold-duotone" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void window.midgard.toggleSlotMute(slot.id)}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              {isMuted ? (
                <Icon icon="solar:volume-cross-bold-duotone" className="w-3.5 h-3.5 text-white/35" />
              ) : (
                <Icon icon="solar:volume-loud-bold-duotone" className="w-3.5 h-3.5 text-cyan-400" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void window.midgard.cycleEcoMode(slot.id)}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon
                icon="solar:leaf-bold-duotone"
                className={`w-3.5 h-3.5 ${
                  slot.ecoMode === 'ultra'
                    ? 'text-amber-400'
                    : slot.ecoMode === 'eco'
                      ? 'text-emerald-400'
                      : 'text-white/45'
                }`}
              />
            </button>
            <button
              type="button"
              aria-label={`Conexões de ${slot.name}`}
              onClick={() => onOpenStream(slot)}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon
                icon={
                  hasSlotConnection(slot.streams, snapshot.streamStatus[slot.id])
                    ? 'solar:link-bold-duotone'
                    : 'solar:unlink-bold-duotone'
                }
                className={`w-3.5 h-3.5 ${getConnectionsIconClass(slot.streams, snapshot.streamStatus[slot.id])}`}
              />
            </button>
            <button
              type="button"
              aria-label={`Rotom Sniper de ${slot.name}`}
              onClick={() => onOpenRebuy(slot)}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon
                icon="solar:cart-large-2-bold-duotone"
                className={`w-[13px] h-[13px] ${
                  (slot.extensions ?? []).some(
                    (e) =>
                      e.enabled &&
                      (e.path.includes('olccbpdjdkbfgondiiaicmlifhbcggmk') || /rotom\s*sniper/i.test(e.name)),
                  )
                    ? 'text-sky-400'
                    : 'text-white/45'
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => onOpenExtensions(slot)}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon
                icon="solar:widget-plus-bold-duotone"
                className={`w-[13px] h-[13px] ${
                  slot.extensions?.some((e) => e.enabled) || slot.scripts?.some((s) => s.enabled)
                    ? 'text-amber-400'
                    : 'text-white/45'
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() =>
                onRequestConfirm({
                  message: `Reiniciar "${slot.name}"?`,
                  icon: 'solar:restart-bold-duotone',
                  iconClassName: 'text-sky-400',
                  onConfirm: () => void window.midgard.reloadSlot(slot.id),
                })
              }
              disabled={!running}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/70 hover:text-white disabled:opacity-30 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon icon="solar:restart-bold-duotone" className="w-3.5 h-3.5 text-sky-400" />
            </button>
            <button
              type="button"
              onClick={() =>
                focusMode
                  ? onSetUi({ viewMode: 'grid' })
                  : onSetUi({ activeSlotId: slot.id, viewMode: 'focus' })
              }
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/70 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon
                icon={focusMode ? 'solar:minimize-bold-duotone' : 'solar:full-screen-bold-duotone'}
                className="w-3.5 h-3.5"
              />
            </button>
            <button
              type="button"
              onClick={() =>
                onRequestConfirm({
                  message: running ? `Desligar "${slot.name}"?` : `Iniciar "${slot.name}"?`,
                  icon: running ? 'solar:power-bold-duotone' : 'solar:play-bold-duotone',
                  iconClassName: running ? 'text-rose-400' : 'text-emerald-400',
                  onConfirm: () => void window.midgard.toggleSlotRunning(slot.id),
                })
              }
              className="h-[22px] w-[22px] rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
            >
              {running ? (
                <Icon icon="solar:power-bold-duotone" className="w-3.5 h-3.5 text-rose-400" />
              ) : (
                <Icon icon="solar:play-bold-duotone" className="w-3.5 h-3.5 text-emerald-400" />
              )}
            </button>
          </div>
        </div>
        <div
          data-slot-stage={slot.id}
          data-running={running}
          data-eco-paused={ecoPaused ? '1' : '0'}
          className="relative min-h-0 flex-1 bg-[#0A0A0A] rounded-b-[5px] flex items-center justify-center overflow-hidden"
        >
          {running && slot.ecoMode !== 'normal' && snapUrl && (
            <img
              src={snapUrl}
              alt={slot.name}
              draggable={false}
              className="absolute inset-0 w-full h-full object-contain select-none pointer-events-none"
            />
          )}
          {!running &&
            (slot.running ? (
              <Icon icon="solar:play-bold-duotone" className="w-8 h-8 text-emerald-400" />
            ) : focusMode ? (
              <div className="text-center">
                <p className="text-sm text-white/60 mb-3">A conta "{slot.name}" está parada.</p>
                <button
                  type="button"
                  onClick={() =>
                    onRequestConfirm({
                      message: `Iniciar "${slot.name}"?`,
                      icon: 'solar:play-bold-duotone',
                      iconClassName: 'text-emerald-400',
                      onConfirm: () => void window.midgard.toggleSlotRunning(slot.id, true),
                    })
                  }
                  className="px-4 py-2 rounded-md bg-white text-[#0A0A0A] text-xs font-semibold cursor-pointer"
                >
                  Iniciar conta
                </button>
              </div>
            ) : (
              <Icon icon="solar:power-bold-duotone" className="w-8 h-8 text-rose-400" />
            ))}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={stageRef}
      className="h-full w-full flex flex-col rounded-md bg-[#141414] border border-white/[0.08] p-2 overflow-hidden"
    >
      {groupSlots.length === 0 ? (
        <div className="h-full rounded-md border border-dashed border-white/[0.1] flex flex-col items-center justify-center text-center gap-3 p-6">
          <p className="text-sm text-white/60">Nenhuma conta neste grupo.</p>
          <button type="button" onClick={onAddAccount} className="mg-btn-icon">
            <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          </button>
        </div>
      ) : isGrid ? (
        <div
          key="grid"
          className="min-h-0 flex-1 grid gap-2"
          style={{
            gridTemplateColumns: `repeat(${gridDims.cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${gridDims.rows}, minmax(0, 1fr))`,
          }}
        >
          {Array.from({ length: gridDims.cols * gridDims.rows }).map((_, idx) => {
            const slot = groupSlots[pageStart + idx];
            if (!slot) {
              return (
                <div
                  key={`empty-${idx}`}
                  className="rounded-md bg-[#0A0A0A]/60 border border-dashed border-white/[0.08] flex flex-col items-center justify-center gap-2 text-white/30"
                >
                  <button
                    type="button"
                    onClick={onAddAccount}
                    className="mg-btn-icon opacity-65 hover:opacity-100"
                  >
                    <Icon
                      icon="solar:user-plus-bold-duotone"
                      className="w-[18px] h-[18px] text-emerald-400"
                    />
                  </button>
                </div>
              );
            }
            return renderSlotCard(slot, false);
          })}
        </div>
      ) : activeSlot ? (
        <div key={`focus-${activeSlot.id}`} className="h-full w-full">
          {renderSlotCard(activeSlot, true)}
        </div>
      ) : null}
      {isGrid && gridDims.pages > 1 && (
        <nav
          aria-label="Páginas da grade"
          className="mt-1 flex gap-3 items-center justify-center text-xs text-white/80"
        >
          <button
            type="button"
            className="cursor-pointer rounded px-2 py-1 hover:bg-white/10 disabled:opacity-30"
            disabled={pageIndex === 0}
            onClick={() => changePage(pageIndex - 1)}
          >
            Anterior
          </button>
          <span>
            {pageIndex + 1} / {gridDims.pages}
          </span>
          <button
            type="button"
            className="cursor-pointer rounded px-2 py-1 hover:bg-white/10 disabled:opacity-30"
            disabled={pageIndex + 1 >= gridDims.pages}
            onClick={() => changePage(pageIndex + 1)}
          >
            Próxima
          </button>
        </nav>
      )}
    </div>
  );
}
