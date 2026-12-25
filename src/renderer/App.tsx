import { Suspense, lazy, useEffect, useState } from 'react';
import type { AppSnapshot, NavPage, Slot } from '../shared/types';
import { WindowBar } from './components/WindowBar';
import { Sidebar } from './components/Sidebar';
import { OverviewView } from './components/OverviewView';
import { WorkspaceView } from './components/WorkspaceView';
import { ConfirmModal, type ConfirmRequest } from './components/ConfirmModal';
import { setMetrics, syncMetricsFromSnapshot } from './metricsStore';

const AccountsView = lazy(() =>
  import('./components/AccountsView').then((m) => ({ default: m.AccountsView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);

const AccountModal = lazy(() =>
  import('./components/AccountModal').then((m) => ({ default: m.AccountModal })),
);
const GridLayoutModal = lazy(() =>
  import('./components/GridLayoutModal').then((m) => ({ default: m.GridLayoutModal })),
);
const GroupPickerModal = lazy(() =>
  import('./components/GroupPickerModal').then((m) => ({ default: m.GroupPickerModal })),
);
const ExtensionsModal = lazy(() =>
  import('./components/ExtensionsModal').then((m) => ({ default: m.ExtensionsModal })),
);
const CacheCleanModal = lazy(() =>
  import('./components/CacheCleanModal').then((m) => ({ default: m.CacheCleanModal })),
);

export function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [gridModalOpen, setGridModalOpen] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [cacheModalOpen, setCacheModalOpen] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [extensionsSlot, setExtensionsSlot] = useState<Slot | null>(null);
  const [ecoSnapshots, setEcoSnapshots] = useState<Record<string, string>>({});
  const [editingSlot, setEditingSlot] = useState<Slot | null>(null);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const applySnapshot = (snap: AppSnapshot) => {
      syncMetricsFromSnapshot(snap);
      setSnapshot(snap);
    };
    void window.midgard.getSnapshot().then(applySnapshot);
    const offState = window.midgard.onState(applySnapshot);
    const offMetrics = window.midgard.onMetrics(setMetrics);
    const offSnaps = window.midgard.onSnapshots((changes) => {
      setEcoSnapshots((prev) => {
        const next = { ...prev, ...changes };
        for (const [id, image] of Object.entries(changes)) {
          if (image === null) delete next[id];
        }
        return next as Record<string, string>;
      });
    });
    const offMax = window.midgard.onMaximized(setMaximized);
    return () => {
      offState();
      offMetrics();
      offSnaps();
      offMax();
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="h-screen w-screen bg-[#0A0A0A] flex items-center justify-center text-xs text-white/50">
        Carregando Midgard...
      </div>
    );
  }

  const updateUi = (patch: Partial<AppSnapshot['ui']>) => {
    setSnapshot((prev) => {
      if (!prev) return prev;
      const nextUi = { ...prev.ui, ...patch };
      if (patch.activeGroupId && patch.activeSlotId === undefined) {
        const belongs = prev.slots.some(
          (s) => s.id === nextUi.activeSlotId && s.groupId === nextUi.activeGroupId,
        );
        if (!belongs) {
          nextUi.activeSlotId =
            nextUi.viewMode === 'grid'
              ? null
              : (prev.slots.find((s) => s.groupId === nextUi.activeGroupId)?.id ?? null);
        }
      }
      return { ...prev, ui: nextUi };
    });
    void window.midgard.setUi(patch);
  };

  const navigate = (page: NavPage) => {
    updateUi({ activePage: page });
  };

  const openAddModal = () => {
    setEditingSlot(null);
    setModalOpen(true);
  };

  const openEditModal = (slot: Slot) => {
    setEditingSlot(slot);
    setModalOpen(true);
  };

  const openAccountInWorkspace = (slotId: string) => {
    const slot = snapshot.slots.find((s) => s.id === slotId);
    if (!slot) return;
    updateUi({
      activePage: 'workspace',
      activeGroupId: slot.groupId,
      activeSlotId: slot.id,
      viewMode: 'focus',
    });
    if (!snapshot.runtime[slot.id]) {
      void window.midgard.toggleSlotRunning(slot.id, true);
    }
  };

  const groupSlots =
    snapshot.groups.length === 0
      ? snapshot.slots
      : snapshot.slots.filter((s) => s.groupId === snapshot.ui.activeGroupId);
  const activeSlot = groupSlots.find((s) => s.id === snapshot.ui.activeSlotId) ?? groupSlots[0] ?? null;

  return (
    <div
      className={`h-screen w-screen flex flex-col bg-dot-grid text-white overflow-hidden gap-2 ${
        maximized ? 'p-1.5' : 'p-2'
      }`}
    >
      <WindowBar snapshot={snapshot} maximized={maximized} />

      <div className="flex-1 flex min-h-0 overflow-hidden gap-2">
        <Sidebar
          snapshot={snapshot}
          activePage={snapshot.ui.activePage}
          activeSlot={activeSlot}
          onNavigate={navigate}
          onAddAccount={openAddModal}
          onOpenGroupPicker={() => setGroupModalOpen(true)}
          onOpenGridPicker={() => setGridModalOpen(true)}
          onOpenCacheClean={() => setCacheModalOpen(true)}
          onRequestConfirm={setConfirmRequest}
        />

        <main className="flex-1 min-w-0 overflow-hidden">
          <div key={snapshot.ui.activePage} className="h-full w-full mg-page-enter">
            {snapshot.ui.activePage === 'overview' && (
              <OverviewView
                snapshot={snapshot}
                onOpenAccount={openAccountInWorkspace}
                onAddAccount={openAddModal}
                onGoToAccounts={() => navigate('accounts')}
              />
            )}
            {snapshot.ui.activePage === 'workspace' && (
              <WorkspaceView
                snapshot={snapshot}
                ecoSnapshots={ecoSnapshots}
                modalOpen={
                  modalOpen ||
                  gridModalOpen ||
                  groupModalOpen ||
                  cacheModalOpen ||
                  Boolean(confirmRequest) ||
                  Boolean(extensionsSlot)
                }
                onAddAccount={openAddModal}
                onOpenStream={(slot) => void window.midgard.openStreamHub(slot.id)}
                onOpenExtensions={setExtensionsSlot}
                onSetUi={updateUi}
                onRequestConfirm={setConfirmRequest}
              />
            )}
            <Suspense fallback={null}>
              {snapshot.ui.activePage === 'accounts' && (
                <AccountsView
                  snapshot={snapshot}
                  onEditAccount={openEditModal}
                  onOpenStream={(slot) => void window.midgard.openStreamHub(slot.id)}
                  onOpenExtensions={setExtensionsSlot}
                  onOpenInWorkspace={openAccountInWorkspace}
                  onSelectGroup={(groupId) => updateUi({ activeGroupId: groupId })}
                  onRequestConfirm={setConfirmRequest}
                />
              )}
              {snapshot.ui.activePage === 'settings' && <SettingsView snapshot={snapshot} />}
            </Suspense>
          </div>
        </main>
      </div>

      <Suspense fallback={null}>
        {modalOpen && (
          <AccountModal
            key={editingSlot?.id ?? 'new'}
            groups={snapshot.groups}
            defaultGroupId={snapshot.ui.activeGroupId}
            defaultEcoMode={snapshot.settings.defaultEcoMode}
            editingSlot={editingSlot}
            onClose={() => setModalOpen(false)}
            onSave={async (data) => {
              if (data.id) {
                return window.midgard.updateSlot(data.id, data);
              }
              return window.midgard.addSlot(data);
            }}
          />
        )}
        {gridModalOpen && (
          <GridLayoutModal
            viewMode={snapshot.ui.viewMode}
            value={snapshot.ui.gridPreset || 'auto'}
            onSelectGrid={(preset) => updateUi({ activePage: 'workspace', viewMode: 'grid', gridPreset: preset })}
            onClose={() => setGridModalOpen(false)}
          />
        )}
        {groupModalOpen && (
          <GroupPickerModal
            groups={snapshot.groups}
            slots={snapshot.slots}
            activeGroupId={snapshot.ui.activeGroupId}
            onSelectGroup={(groupId) => updateUi({ activeGroupId: groupId })}
            onClose={() => setGroupModalOpen(false)}
          />
        )}
        {extensionsSlot && (
          <ExtensionsModal
            key={extensionsSlot.id}
            slot={snapshot.slots.find((s) => s.id === extensionsSlot.id) ?? extensionsSlot}
            onSave={async (patch) => {
              await window.midgard.updateSlot(extensionsSlot.id, patch);
            }}
            onRequestConfirm={setConfirmRequest}
            onClose={() => setExtensionsSlot(null)}
          />
        )}
        {cacheModalOpen && (
          <CacheCleanModal
            minutes={snapshot.settings.autoCacheCleanMinutes ?? 120}
            onClose={() => setCacheModalOpen(false)}
          />
        )}
      </Suspense>
      {confirmRequest && (
        <ConfirmModal
          {...confirmRequest}
          onClose={() => setConfirmRequest(null)}
        />
      )}
    </div>
  );
}
