import { useEffect, useState } from 'react';
import type { AppSnapshot, NavPage, Slot } from '../shared/types';
import { WindowBar } from './components/WindowBar';
import { Sidebar } from './components/Sidebar';
import { OverviewView } from './components/OverviewView';
import { WorkspaceView } from './components/WorkspaceView';
import { AccountsView } from './components/AccountsView';
import { SettingsView } from './components/SettingsView';
import { AccountModal } from './components/AccountModal';
import { GridLayoutModal } from './components/GridLayoutModal';
import { GroupPickerModal } from './components/GroupPickerModal';
import { ConfirmModal, type ConfirmRequest } from './components/ConfirmModal';
import { StreamModal } from './components/StreamModal';
import { ExtensionsModal } from './components/ExtensionsModal';

export function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [gridModalOpen, setGridModalOpen] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [streamSlot, setStreamSlot] = useState<Slot | null>(null);
  const [extensionsSlot, setExtensionsSlot] = useState<Slot | null>(null);
  const [ecoSnapshots, setEcoSnapshots] = useState<Record<string, string>>({});
  const [editingSlot, setEditingSlot] = useState<Slot | null>(null);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    void window.midgard.getSnapshot().then(setSnapshot);
    const offState = window.midgard.onState(setSnapshot);
    const offSnaps = window.midgard.onSnapshots(setEcoSnapshots);
    const offMax = window.midgard.onMaximized(setMaximized);
    return () => {
      offState();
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
          onOpenGroupPicker={() => setGroupModalOpen(true)}
          onOpenGridPicker={() => setGridModalOpen(true)}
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
                  Boolean(confirmRequest) ||
                  Boolean(streamSlot) ||
                  Boolean(extensionsSlot)
                }
                onAddAccount={openAddModal}
                onOpenStream={setStreamSlot}
                onOpenExtensions={setExtensionsSlot}
                onSetUi={updateUi}
                onRequestConfirm={setConfirmRequest}
              />
            )}
            {snapshot.ui.activePage === 'accounts' && (
              <AccountsView
                snapshot={snapshot}
                onAddAccount={openAddModal}
                onEditAccount={openEditModal}
                onOpenStream={setStreamSlot}
                onOpenExtensions={setExtensionsSlot}
                onOpenInWorkspace={openAccountInWorkspace}
                onSelectGroup={(groupId) => updateUi({ activeGroupId: groupId })}
                onRequestConfirm={setConfirmRequest}
              />
            )}
            {snapshot.ui.activePage === 'settings' && <SettingsView snapshot={snapshot} />}
          </div>
        </main>
      </div>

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
      {streamSlot && (
        <StreamModal
          key={streamSlot.id}
          slot={snapshot.slots.find((s) => s.id === streamSlot.id) ?? streamSlot}
          streamStatus={snapshot.streamStatus[streamSlot.id]}
          onSave={async (patch) => {
            await window.midgard.updateSlot(streamSlot.id, patch);
          }}
          onTogglePlatform={async (platform, enabled, url) => {
            await window.midgard.updateSlot(
              streamSlot.id,
              platform === 'twitch'
                ? { twitchEnabled: enabled, twitchUrl: url }
                : { kickEnabled: enabled, kickUrl: url },
            );
          }}
          onOpenWindow={(platform, url) => void window.midgard.openStreamWindow(streamSlot.id, platform, url)}
          onClose={() => setStreamSlot(null)}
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
      {confirmRequest && (
        <ConfirmModal
          {...confirmRequest}
          onClose={() => setConfirmRequest(null)}
        />
      )}
    </div>
  );
}
