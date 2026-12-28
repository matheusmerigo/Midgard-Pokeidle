import { Icon } from '@iconify/react';
import { useLayoutEffect, useRef } from 'react';
import type { AppSnapshot, LayoutRect, Slot, SlotMetrics } from '../../shared/types';
import type { ConfirmRequest } from '../modals/ConfirmModal';
import { useSlotMetrics } from '../state/metricsStore';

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
  hostFocused: boolean;
  modalOpen: boolean;
  onAddAccount: () => void;
  onEditSlot: (slot: Slot) => void;
  onOpenExtensions: (slot: Slot) => void;
  onRequestConfirm: (req: ConfirmRequest) => void;
}

export function WorkspacePage({
  snapshot,
  ecoSnapshots,
  hostFocused,
  modalOpen,
  onAddAccount,
  onEditSlot,
  onOpenExtensions,
  onRequestConfirm,
}: WorkspacePageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const groupSlots = snapshot.slots;
  const activeSlot: Slot | null =
    groupSlots.find((slot) => slot.id === snapshot.ui.activeSlotId) ?? groupSlots[0] ?? null;

  const layoutKey = JSON.stringify([
    hostFocused,
    activeSlot?.id,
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

  useLayoutEffect(
    () => () => {
      void window.midgard.setLayout([]);
    },
    [],
  );

  const renderSlotCard = (slot: Slot) => {
    const rt = snapshot.runtime[slot.id];
    const running = Boolean(rt);
    const isActive = activeSlot?.id === slot.id;
    const ecoPaused = running && slot.ecoMode !== 'normal' && !hostFocused && !rt?.warming;
    const snapUrl = ecoSnapshots[slot.id];
    const currentZoom = slot.focusZoomFactor || 1;
    const zoomKey = 'focusZoomFactor';

    return (
      <div
        key={slot.id}
        data-slot-card={slot.id}
        className="mg-slot-card h-full w-full min-h-0 min-w-0 rounded-md bg-[#141414] border border-white/[0.06] flex flex-col overflow-hidden"
      >
        <div
          className={`mg-slot-header shrink-0 h-8 pl-2 pr-[5px] flex items-center justify-between gap-2 text-[11px] transition-all duration-150 ${
            rt?.focused
              ? 'bg-white/[0.035] shadow-[inset_0_-1px_0_rgba(255,255,255,0.14),inset_0_0_14px_rgba(255,255,255,0.045)]'
              : isActive
                ? 'bg-white/[0.03]'
                : ''
          }`}
        >
          <button
            type="button"
            aria-label={`Focar ${slot.name}`}
            disabled={!running}
            onClick={() => void window.midgard.focusSlot(slot.id)}
            className="flex min-w-0 flex-1 items-center gap-1 text-left disabled:cursor-default"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full shrink-0 ${running ? 'bg-emerald-400' : 'bg-white/25'} ${rt?.focused ? 'shadow-[0_0_5px_rgba(255,255,255,0.28)]' : ''}`}
            />
            <span
              className="relative h-5 min-w-0 shrink-0 flex items-center"
              style={{ width: `${Math.min(Math.max(slot.name.length + 1, 6), 24)}ch` }}
            >
              <span
                className={`w-full truncate font-medium transition-colors duration-150 ${
                  isActive ? 'text-white' : 'text-white/65'
                }`}
              >
                {slot.name}
              </span>
            </span>
          </button>

          <div className="mg-slot-controls flex items-center gap-1 shrink-0">
            {rt && <SlotMetricsPill slotId={slot.id} fallback={rt} />}
            <button
              type="button"
              title="Editar janela"
              aria-label={`Editar ${slot.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onEditSlot(slot);
              }}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] text-violet-400 hover:bg-violet-500/10 hover:text-violet-300 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon icon="solar:pen-2-bold-duotone" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Extensões e scripts"
              aria-label={`Extensões e scripts de ${slot.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenExtensions(slot);
              }}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] text-amber-400 hover:bg-amber-500/10 hover:text-amber-300 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon icon="solar:puzzle-bold-duotone" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Reduzir zoom"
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
              aria-label="Aumentar zoom"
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
              onClick={() =>
                onRequestConfirm({
                  message: running ? `Desligar "${slot.name}"?` : `Iniciar "${slot.name}"?`,
                  icon: running ? 'solar:power-bold-duotone' : 'solar:play-bold-duotone',
                  iconClassName: running ? 'text-rose-400' : 'text-emerald-400',
                  onConfirm: () => void window.midgard.toggleSlotRunning(slot.id),
                })
              }
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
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
          {running && slot.ecoMode !== 'normal' && snapUrl && (ecoPaused || isActive) && (
            <button
              type="button"
              aria-label={`Voltar ao jogo de ${slot.name}`}
              title="Clique para voltar ao jogo"
              onClick={(event) => {
                event.stopPropagation();
                void window.midgard.focusSlot(slot.id);
              }}
              className="absolute inset-0 z-10 cursor-pointer border-0 bg-transparent p-0"
            >
              <img
                src={snapUrl}
                alt=""
                draggable={false}
                className="h-full w-full object-contain select-none"
              />
            </button>
          )}
          {!running && (
            <div className="text-center">
              <p className="text-sm text-white/60 mb-3">A janela "{slot.name}" está parada.</p>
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
                Iniciar janela
              </button>
            </div>
          )}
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
          <p className="text-sm text-white/60">Nenhuma janela configurada.</p>
          <button type="button" onClick={onAddAccount} className="mg-btn-icon">
            <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          </button>
        </div>
      ) : activeSlot ? (
        <div key={`workspace-${activeSlot.id}`} className="h-full w-full">
          {renderSlotCard(activeSlot)}
        </div>
      ) : null}
    </div>
  );
}
