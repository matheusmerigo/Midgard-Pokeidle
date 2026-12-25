import { useCallback, useEffect, useRef } from 'react';
import { Icon } from '@iconify/react';
import type { AppSnapshot, GridPreset, LayoutRect, Slot } from '../../shared/types';
import type { ConfirmRequest } from './ConfirmModal';
import { getStreamIconClass } from './StreamModal';

function resolveGridDimensions(preset: GridPreset, count: number): { cols: number; rows: number } {
  const match = /^(\d+)x(\d+)$/.exec(preset);
  if (match) {
    const cols = Math.max(1, Number(match[1]));
    const rows = Math.max(1, Number(match[2]));
    return { cols, rows: Math.max(rows, Math.ceil(count / cols)) };
  }
  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(Math.max(1, count)))));
  const rows = Math.max(1, Math.ceil(count / cols));
  return { cols, rows };
}

interface WorkspaceViewProps {
  snapshot: AppSnapshot;
  ecoSnapshots: Record<string, string>;
  modalOpen: boolean;
  onAddAccount: () => void;
  onOpenStream: (slot: Slot) => void;
  onOpenExtensions: (slot: Slot) => void;
  onSetUi: (patch: Partial<AppSnapshot['ui']>) => void;
  onRequestConfirm: (req: ConfirmRequest) => void;
}

export function WorkspaceView({ snapshot, ecoSnapshots, modalOpen, onAddAccount, onOpenStream, onOpenExtensions, onSetUi, onRequestConfirm }: WorkspaceViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef(snapshot.runtime);
  runtimeRef.current = snapshot.runtime;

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
  const runningKey = groupSlots
    .filter((s) => Boolean(snapshot.runtime[s.id]))
    .map((s) => s.id)
    .join(',');
  const ecoKey = groupSlots.map((s) => `${s.id}:${s.ecoMode}`).join(',');
  const warmingKey = groupSlots.map((s) => `${s.id}:${Boolean(snapshot.runtime[s.id]?.warming)}`).join(',');

  const syncLayout = useCallback(() => {
    if (modalOpen || !stageRef.current) {
      void window.midgard.setLayout([]);
      return;
    }

    const rects: LayoutRect[] = [];
    const nodes = stageRef.current.querySelectorAll<HTMLElement>('[data-slot-stage]');
    nodes.forEach((el) => {
      const id = el.dataset.slotStage;
      if (!id || !runtimeRef.current[id]) return;
      const box = el.getBoundingClientRect();
      if (box.width >= 2 && box.height >= 2) {
        rects.push({
          id,
          x: box.left,
          y: box.top,
          width: box.width,
          height: box.height,
          ecoPaused: el.dataset.ecoPaused === '1',
        });
      }
    });
    void window.midgard.setLayout(rects);
  }, [modalOpen]);

  useEffect(() => {
    syncLayout();
    const el = stageRef.current;
    if (!el) return;
    let rafId = 0;
    const scheduleSync = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncLayout();
      });
    };
    const observer = new ResizeObserver(scheduleSync);
    observer.observe(el);
    window.addEventListener('resize', scheduleSync);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', scheduleSync);
    };
  }, [syncLayout, runningKey, ecoKey, warmingKey, snapshot.ui.viewMode, gridPreset, snapshot.ui.activeSlotId, snapshot.ui.activeGroupId, groupSlots.length]);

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

  useEffect(() => {
    return () => {
      void window.midgard.setLayout([]);
    };
  }, []);

  const renderSlotCard = (slot: Slot, focusMode: boolean) => {
    const rt = snapshot.runtime[slot.id];
    const running = Boolean(rt);
    const isMuted = slot.muted || snapshot.settings.muteAll;
    const isActive = activeSlot?.id === slot.id;
    const ecoPaused = !focusMode && running && slot.ecoMode === 'eco' && !isActive && !rt?.warming;
    const snapUrl = ecoSnapshots[slot.id];
    const currentZoom = focusMode ? (slot.focusZoomFactor || 1) : (slot.zoomFactor || 1);
    const zoomKey = focusMode ? 'focusZoomFactor' : 'zoomFactor';
    const zoomLabel = focusMode ? 'Tela cheia' : 'Grade';
    const zoomPct = Math.round(currentZoom * 100);
    return (
      <div
        key={slot.id}
        data-slot-card={slot.id}
        onMouseDown={(e) => {
          e.nativeEvent.stopPropagation();
          if (!focusMode && !isActive) {
            onSetUi({ activeSlotId: slot.id });
          }
        }}
        className={`rounded-md bg-[#141414] border flex flex-col overflow-hidden ${
          focusMode ? 'h-full w-full border-white/[0.06]' : isActive ? 'border-white/[0.16]' : 'border-white/[0.06]'
        }`}
      >
        <div className="h-8 pl-2 pr-[5px] border-b border-white/[0.05] flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                running ? 'bg-emerald-400' : 'bg-white/25'
              }`}
            />
            <span className="font-medium text-white truncate">{slot.name}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {rt && (
              <div className="hidden md:inline-flex items-center gap-1.5 rounded bg-[#1A1A1A] border border-white/[0.08] px-1.5 h-[22px] text-[10px] text-white/70 tabular-nums mr-0.5">
                <span title="CPU da conta" className="inline-flex items-center gap-1">
                  <Icon icon="solar:cpu-bolt-bold-duotone" className="w-3 h-3 shrink-0 text-emerald-400" />
                  <span className="text-white/90 font-medium w-[30px] text-right">{rt.cpuPercent.toFixed(1)}%</span>
                </span>
                <span className="text-white/20">|</span>
                <span title="RAM da conta" className="inline-flex items-center gap-1">
                  <Icon icon="solar:server-square-bold-duotone" className="w-3 h-3 shrink-0 text-sky-400" />
                  <span className="text-white/90 font-medium w-[42px] text-right">{rt.memoryMB} MB</span>
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() =>
                void window.midgard.updateSlot(slot.id, {
                  [zoomKey]: Number((currentZoom - 0.1).toFixed(2)),
                })
              }
              title={`Diminuir Zoom (${zoomLabel}: ${zoomPct}%)`}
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
              title={`Aumentar Zoom (${zoomLabel}: ${zoomPct}%)`}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon icon="solar:magnifer-zoom-in-bold-duotone" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void window.midgard.toggleSlotMute(slot.id)}
              title={isMuted ? 'Ativar som' : 'Silenciar'}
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
              title={`Modo de economia: ${slot.ecoMode.toUpperCase()}`}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon
                icon="solar:leaf-bold-duotone"
                className={`w-3.5 h-3.5 ${
                  slot.ecoMode === 'eco' ? 'text-emerald-400' : 'text-white/45'
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => onOpenStream(slot)}
              title={slot.twitchEnabled || slot.kickEnabled ? 'Stream ativa (configurar)' : 'Configurar stream'}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon
                icon="solar:clapperboard-play-bold-duotone"
                className={`w-3.5 h-3.5 ${getStreamIconClass(slot.twitchEnabled, slot.kickEnabled)}`}
              />
            </button>
            <button
              type="button"
              onClick={() => onOpenExtensions(slot)}
              title={
                slot.extensions?.some((e) => e.enabled) || slot.scripts?.some((s) => s.enabled)
                  ? 'Extensões / Scripts ativos'
                  : 'Extensões e Scripts'
              }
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
              title="Recarregar"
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
              title={focusMode ? 'Voltar para grade' : 'Expandir (Foco)'}
              className="h-[22px] w-[22px] rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/70 flex items-center justify-center transition-colors cursor-pointer"
            >
              <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
                <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
              </svg>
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
              title={running ? 'Parar conta' : 'Iniciar conta'}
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
          data-eco-paused={ecoPaused ? '1' : '0'}
          className="relative flex-1 bg-[#0A0A0A] flex items-center justify-center overflow-hidden"
        >
          {ecoPaused && snapUrl && (
            <img
              src={snapUrl}
              alt={slot.name}
              draggable={false}
              className="w-full h-full object-contain select-none opacity-90"
            />
          )}
          {ecoPaused && !snapUrl && (
            <Icon icon="solar:play-bold-duotone" className="w-8 h-8 text-emerald-400" />
          )}
          {!running && (
            slot.running ? (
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
            )
          )}
        </div>
      </div>
    );
  };

  return (
    <div ref={stageRef} className="h-full w-full rounded-md bg-[#141414] border border-white/[0.08] p-2 overflow-hidden">
      {groupSlots.length === 0 ? (
        <div className="h-full rounded-md border border-dashed border-white/[0.1] flex flex-col items-center justify-center text-center gap-3 p-6">
          <p className="text-sm text-white/60">Nenhuma conta neste grupo.</p>
          <button
            type="button"
            onClick={onAddAccount}
            title="Adicionar conta"
            className="mg-btn-icon"
          >
            <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          </button>
        </div>
      ) : isGrid ? (
        <div
          className="h-full grid gap-2"
          style={{
            gridTemplateColumns: `repeat(${gridDims.cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${gridDims.rows}, minmax(0, 1fr))`,
          }}
        >
          {Array.from({ length: gridDims.cols * gridDims.rows }).map((_, idx) => {
            const slot = groupSlots[idx];
            if (!slot) {
              return (
                <div
                  key={`empty-${idx}`}
                  className="rounded-md bg-[#0A0A0A]/60 border border-dashed border-white/[0.08] flex flex-col items-center justify-center gap-2 text-white/30"
                >
                  <button
                    type="button"
                    onClick={onAddAccount}
                    title="Adicionar conta"
                    className="mg-btn-icon opacity-65 hover:opacity-100"
                  >
                    <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                  </button>
                </div>
              );
            }
            return renderSlotCard(slot, false);
          })}
        </div>
      ) : activeSlot ? (
        renderSlotCard(activeSlot, true)
      ) : null}
    </div>
  );
}
