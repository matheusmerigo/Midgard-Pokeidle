import { lazy, Suspense, useEffect, useState } from 'react';
import type { AppSnapshot, NavPage, Slot, StreamHubSelection } from '../shared/types';
import { Sidebar } from './components/Sidebar';
import { WindowBar } from './components/WindowBar';
import { ConfirmModal, type ConfirmRequest } from './modals/ConfirmModal';
import { OverviewPage } from './pages/OverviewPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { setMetrics, syncMetricsFromSnapshot } from './state/metricsStore';

const ConnectionsPage = lazy(() =>
  import('./pages/ConnectionsPage').then((m) => ({ default: m.ConnectionsPage })),
);
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

const AccountModal = lazy(() => import('./modals/AccountModal').then((m) => ({ default: m.AccountModal })));
const ExtensionsModal = lazy(() =>
  import('./modals/ExtensionsModal').then((m) => ({ default: m.ExtensionsModal })),
);

export function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [extensionsSlot, setExtensionsSlot] = useState<Slot | null>(null);
  const [extensionsInitialQuery, setExtensionsInitialQuery] = useState<string | undefined>(undefined);
  const [ecoSnapshots, setEcoSnapshots] = useState<Record<string, string>>({});
  const [editingSlot, setEditingSlot] = useState<Slot | null>(null);
  const [streamSlotId, setStreamSlotId] = useState<string>('');
  const [streamSelection, setStreamSelection] = useState<StreamHubSelection | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [hostFocused, setHostFocused] = useState(true);

  useEffect(() => {
    let acceptInitial = true;
    let acceptInitialMetrics = true;
    const applySnapshot = (snap: AppSnapshot, includeMetrics = true) => {
      if (includeMetrics) syncMetricsFromSnapshot(snap);
      setSnapshot(snap);
    };
    const offState = window.midgard.onState((next) => {
      acceptInitial = false;
      applySnapshot(next, true);
    });
    const offMetrics = window.midgard.onMetrics((next) => {
      acceptInitialMetrics = false;
      setMetrics(next);
    });
    void window.midgard
      .getSnapshot()
      .then((next) => {
        if (acceptInitial) applySnapshot(next, acceptInitialMetrics);
      })
      .catch(() => {});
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
    let hostFocusEventSeen = false;
    const offHostFocus = window.midgard.onHostFocus((focused) => {
      hostFocusEventSeen = true;
      setHostFocused(focused);
    });
    void window.midgard
      .getHostFocus()
      .then((focused) => {
        if (!hostFocusEventSeen) setHostFocused(focused);
      })
      .catch(() => {});
    return () => {
      acceptInitial = false;
      offState();
      offMetrics();
      offSnaps();
      offMax();
      offHostFocus();
    };
  }, []);

  if (!snapshot) {
    return <div className="h-screen w-screen bg-[#0A0A0A]" />;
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

  const groupSlots = snapshot.slots;
  const activeSlot = groupSlots.find((s) => s.id === snapshot.ui.activeSlotId) ?? groupSlots[0] ?? null;

  return (
    <div
      className={`h-screen w-screen flex flex-col bg-dot-grid text-white overflow-hidden gap-2 ${
        maximized ? 'p-1.5' : 'p-2'
      }`}
    >
      <WindowBar maximized={maximized} />

      <div className="flex-1 flex min-h-0 overflow-hidden gap-2">
        <Sidebar
          snapshot={snapshot}
          activePage={snapshot.ui.activePage}
          activeSlot={activeSlot}
          onNavigate={navigate}
          onSelectSlot={(slot) => {
            updateUi({ activePage: 'workspace', activeSlotId: slot.id, viewMode: 'focus' });
            if (!snapshot.runtime[slot.id]) void window.midgard.toggleSlotRunning(slot.id, true);
          }}
        />

        <main className="flex-1 min-w-0 overflow-hidden">
          <div key={snapshot.ui.activePage} className="h-full w-full mg-page-enter">
            {snapshot.ui.activePage === 'overview' && (
              <OverviewPage snapshot={snapshot} onOpenAccount={openAccountInWorkspace} />
            )}
            {snapshot.ui.activePage === 'workspace' && (
              <WorkspacePage
                snapshot={snapshot}
                ecoSnapshots={ecoSnapshots}
                hostFocused={hostFocused}
                modalOpen={modalOpen || Boolean(confirmRequest) || Boolean(extensionsSlot)}
                onAddAccount={openAddModal}
                onEditSlot={openEditModal}
                onOpenExtensions={(slot) => {
                  setExtensionsInitialQuery(undefined);
                  setExtensionsSlot(slot);
                }}
                onSetUi={updateUi}
                onRequestConfirm={setConfirmRequest}
              />
            )}
            <Suspense fallback={null}>
              {snapshot.ui.activePage === 'streams' && (
                <ConnectionsPage
                  embedded
                  externalSnapshot={snapshot}
                  initialSlotId={streamSlotId || activeSlot?.id || snapshot.slots[0]?.id || ''}
                  externalSelection={streamSelection}
                  onSelectionChange={setStreamSelection}
                  onSlotChange={setStreamSlotId}
                />
              )}
              {snapshot.ui.activePage === 'settings' && <SettingsPage snapshot={snapshot} />}
            </Suspense>
          </div>
        </main>
      </div>

      <Suspense fallback={null}>
        {modalOpen && (
          <AccountModal
            key={editingSlot?.id ?? 'new'}
            groups={[]}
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
        {extensionsSlot && (
          <ExtensionsModal
            key={`${extensionsSlot.id}:${extensionsInitialQuery ?? ''}`}
            slot={snapshot.slots.find((s) => s.id === extensionsSlot.id) ?? extensionsSlot}
            initialQuery={extensionsInitialQuery}
            onSave={async (patch) => {
              await window.midgard.updateSlot(extensionsSlot.id, patch);
            }}
            onRequestConfirm={setConfirmRequest}
            onClose={() => {
              setExtensionsSlot(null);
              setExtensionsInitialQuery(undefined);
            }}
          />
        )}
      </Suspense>
      {confirmRequest && <ConfirmModal {...confirmRequest} onClose={() => setConfirmRequest(null)} />}
    </div>
  );
}
