import { Icon } from '@iconify/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import voteIconUrl from '../../../assets/game/icone-voto.png';
import type { AppSnapshot, VoteAccount } from '../../shared/types';
import { GoogleIcon } from '../components/GoogleIcon';
import { WebViewToolbar } from '../components/WebViewToolbar';
import type { ConfirmRequest } from '../modals/ConfirmModal';

interface VotePageProps {
  snapshot: AppSnapshot;
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
  modalOpen: boolean;
  onRequestConfirm: (req: ConfirmRequest) => void;
}

const BASE_VOTE_URL = 'https://idlehub.io/votar/pokeidle-io';

function buildVoteUrl(nick: string): string {
  const trimmed = nick.trim();
  if (!trimmed) return BASE_VOTE_URL;
  return `${BASE_VOTE_URL}?jogador=${encodeURIComponent(trimmed)}`;
}

export function VotePage({ snapshot, selectedId, onSelectId, modalOpen, onRequestConfirm }: VotePageProps) {
  const accounts = snapshot.voteAccounts ?? [];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [authStatus, setAuthStatus] = useState<Record<string, boolean>>({});
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (selectedId && !accounts.some((a) => a.id === selectedId)) {
      onSelectId(null);
    }
  }, [accounts, onSelectId, selectedId]);

  const refreshAuthStatus = useCallback(() => {
    void window.midgard
      .getVoteAuthStatus()
      .then((next) => setAuthStatus(next))
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshAuthStatus();
    return window.midgard.onVoteAuthChanged((accountId, loggedIn) => {
      setAuthStatus((prev) => (prev[accountId] === loggedIn ? prev : { ...prev, [accountId]: loggedIn }));
    });
  }, [refreshAuthStatus]);

  const activeAccount = accounts.find((a) => a.id === selectedId) ?? null;
  const activeUrl = activeAccount ? buildVoteUrl(activeAccount.name) : null;

  const syncStageBounds = useCallback(() => {
    if (modalOpen || !activeAccount || !activeUrl || !stageRef.current) {
      void window.midgard.setVoteView(null, null, null);
      return;
    }
    const box = stageRef.current.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) {
      void window.midgard.setVoteView(null, null, null);
      return;
    }
    void window.midgard.setVoteView(activeAccount.id, activeUrl, {
      x: box.left,
      y: box.top,
      width: box.width,
      height: box.height,
    });
  }, [activeAccount, activeUrl, modalOpen]);

  useEffect(() => {
    syncStageBounds();
    const el = stageRef.current;
    if (!el) return;
    let rafId = 0;
    const schedule = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncStageBounds();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    window.addEventListener('resize', schedule);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [syncStageBounds]);

  useEffect(() => {
    return () => {
      void window.midgard.setVoteView(null, null, null);
    };
  }, []);

  const handleAddAccount = async () => {
    const created = await window.midgard.addVoteAccount();
    onSelectId(created.id);
    setEditingId(created.id);
    setEditingName(created.name);
  };

  const commitRename = (account: VoteAccount) => {
    const nextName = editingName.trim();
    setEditingId(null);
    if (nextName && nextName !== account.name) {
      void window.midgard.renameVoteAccount(account.id, nextName);
    }
  };

  const handleRemoveAccount = (account: VoteAccount) => {
    onRequestConfirm({
      message: `Excluir a conta ${account.name}?`,
      detail: 'A sessão e os cookies desta conta serão removidos.',
      icon: 'solar:trash-bin-trash-bold-duotone',
      iconClassName: 'text-rose-400',
      onConfirm: () => {
        void window.midgard.removeVoteAccount(account.id).then(() => {
          setAuthStatus((prev) => {
            if (!(account.id in prev)) return prev;
            const next = { ...prev };
            delete next[account.id];
            return next;
          });
        });
      },
    });
  };

  const handleClearGoogleSession = (account: VoteAccount) => {
    const url = buildVoteUrl(account.name);
    onRequestConfirm({
      message: `Trocar a conta Google de "${account.name}"?`,
      detail: 'Isso desconecta apenas a sessão Google de voto desta conta, sem afetar o jogo.',
      icon: 'solar:unlink-bold-duotone',
      iconClassName: 'text-rose-400',
      onConfirm: () => {
        void window.midgard.controlVoteView(account.id, 'clear-session', url);
      },
    });
  };

  const draggedIdx = draggedId ? accounts.findIndex((a) => a.id === draggedId) : -1;
  const showPreviewAt = (idx: number) =>
    Boolean(draggedId) && dropIndex === idx && idx !== draggedIdx && idx !== draggedIdx + 1;

  return (
    <div className="h-full w-full flex gap-2 overflow-hidden">
      <aside className="w-72 shrink-0 min-h-0 flex flex-col gap-2">
        <div className="flex-1 min-h-0 rounded-xl border border-white/[0.08] bg-[#121212] p-3.5 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 shrink-0 rounded-lg bg-[#121212] border border-white/[0.08] p-2">
            <span className="inline-flex items-center gap-2 text-xs font-medium text-amber-400">
              <span className="w-8 h-8 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                <Icon icon="solar:rocket-2-bold-duotone" className="w-4 h-4" />
              </span>
              IdleHub.io
            </span>
            <button
              type="button"
              onClick={() => void handleAddAccount()}
              className="mg-btn-icon"
              title="Adicionar conta para votar"
              aria-label="Adicionar conta para votar"
            >
              <Icon icon="solar:add-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            </button>
          </div>

          {accounts.length > 0 && (
            <div
              className="flex-1 min-h-0 overflow-y-auto space-y-1.5"
              onDragOver={(e) => {
                if (!draggedId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!draggedId || dropIndex === null) {
                  setDraggedId(null);
                  setDropIndex(null);
                  return;
                }
                if (draggedIdx !== -1) {
                  const rawTarget = draggedIdx < dropIndex ? dropIndex - 1 : dropIndex;
                  const targetIndex = Math.max(0, Math.min(accounts.length - 1, rawTarget));
                  if (targetIndex !== draggedIdx) {
                    void window.midgard.reorderVoteAccount(draggedId, targetIndex);
                  }
                }
                setDraggedId(null);
                setDropIndex(null);
              }}
            >
              {accounts.map((account, index) => {
                const isSelected = activeAccount?.id === account.id;
                const isEditing = editingId === account.id;
                const isDragging = draggedId === account.id;
                const googleConnected = Boolean(authStatus[account.id]);
                return (
                  <div key={account.id} className="space-y-1.5">
                    {showPreviewAt(index) && (
                      <div className="h-[50px] rounded-lg border-2 border-dashed border-white/25 bg-[#070707]/40 pointer-events-none" />
                    )}
                    <div
                      draggable={!isEditing}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', account.id);
                        setDraggedId(account.id);
                        setDropIndex(index);
                      }}
                      onDragOver={(e) => {
                        if (!draggedId) return;
                        e.preventDefault();
                        const rect = e.currentTarget.getBoundingClientRect();
                        const next = e.clientY < rect.top + rect.height / 2 ? index : index + 1;
                        const clamped = Math.max(0, Math.min(accounts.length, next));
                        if (clamped !== dropIndex) setDropIndex(clamped);
                      }}
                      onDragEnd={() => {
                        setDraggedId(null);
                        setDropIndex(null);
                      }}
                      className={`group/row flex items-center justify-between gap-2 rounded-lg border bg-[#121212] p-2 transition-all duration-150 ${
                        isSelected
                          ? 'border-white/[0.11] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]'
                          : 'border-white/[0.08] hover:border-white/[0.15]'
                      } ${isDragging ? 'opacity-40' : ''}`}
                    >
                      <div className="text-white/25 group-hover/row:text-white/55 cursor-grab active:cursor-grabbing shrink-0">
                        <Icon icon="solar:grip-vertical-bold-duotone" className="w-4 h-4" />
                      </div>
                      {isEditing ? (
                        <div className="min-w-0 flex-1 flex items-center gap-2.5">
                          <span className="w-8 h-8 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                            <img
                              src={voteIconUrl}
                              alt=""
                              className="w-4 h-4 object-contain"
                              style={{ imageRendering: 'pixelated' }}
                            />
                          </span>
                          <input
                            type="text"
                            value={editingName}
                            autoFocus
                            maxLength={40}
                            onChange={(e) => setEditingName(e.target.value)}
                            onBlur={() => commitRename(account)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitRename(account);
                              } else if (e.key === 'Escape') {
                                setEditingId(null);
                              }
                            }}
                            className="min-w-0 flex-1 h-8 rounded-lg bg-[#070707] border border-white/25 px-2.5 text-xs text-white focus:outline-none"
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          title={isSelected ? `Fechar ${account.name}` : `Abrir ${account.name}`}
                          onClick={() => onSelectId(isSelected ? null : account.id)}
                          className="min-w-0 flex-1 flex items-center gap-2.5 text-left cursor-pointer"
                        >
                          <span className="relative w-8 h-8 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                            <img
                              src={voteIconUrl}
                              alt=""
                              className="w-4 h-4 object-contain"
                              style={{ imageRendering: 'pixelated' }}
                            />
                            <span
                              className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0E0E0E] ${
                                googleConnected ? 'bg-emerald-400' : 'bg-white/25'
                              }`}
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs font-medium text-white/90 truncate">
                              {account.name}
                            </span>
                          </span>
                        </button>
                      )}

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          aria-label={`Editar ${account.name}`}
                          title="Editar nome"
                          onMouseDown={(e) => {
                            if (isEditing) e.preventDefault();
                          }}
                          onClick={() => {
                            if (isEditing) {
                              commitRename(account);
                            } else {
                              setEditingId(account.id);
                              setEditingName(account.name);
                            }
                          }}
                          className="mg-btn-icon shrink-0"
                        >
                          <Icon
                            icon={isEditing ? 'solar:check-bold-duotone' : 'solar:pen-bold-duotone'}
                            className={`w-[18px] h-[18px] ${
                              isEditing ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remover ${account.name}`}
                          title="Remover conta"
                          onClick={() => handleRemoveAccount(account)}
                          className="mg-btn-icon shrink-0"
                        >
                          <Icon
                            icon="solar:trash-bin-trash-bold-duotone"
                            className="w-[18px] h-[18px] text-rose-400"
                          />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {showPreviewAt(accounts.length) && (
                <div className="h-[50px] rounded-lg border-2 border-dashed border-white/25 bg-[#070707]/40 pointer-events-none" />
              )}
            </div>
          )}
        </div>
      </aside>

      <section className="flex-1 min-w-0 rounded-xl border border-white/[0.08] bg-[#121212] flex flex-col overflow-hidden">
        {activeAccount ? (
          <>
            <WebViewToolbar
              title={`IdleHub.io · ${activeAccount.name}`}
              icon={<GoogleIcon colored className="w-3.5 h-3.5 shrink-0" />}
              connected={Boolean(authStatus[activeAccount.id])}
              connectedTitle="Conta Google conectada · clique para trocar"
              disconnectedTitle="Conectar conta Google"
              onBack={() => void window.midgard.controlVoteView(activeAccount.id, 'back')}
              onReload={() => void window.midgard.controlVoteView(activeAccount.id, 'reload')}
              onHome={() =>
                void window.midgard.controlVoteView(activeAccount.id, 'home', activeUrl ?? undefined)
              }
              onConnectionClick={() => {
                if (authStatus[activeAccount.id]) {
                  handleClearGoogleSession(activeAccount);
                } else {
                  void window.midgard.controlVoteView(activeAccount.id, 'login');
                }
              }}
              onClose={() => onSelectId(null)}
            />
            <div ref={stageRef} className="flex-1 min-h-0 bg-[#121212]" />
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 gap-2.5">
            <div className="h-10 w-10 rounded-xl bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
              <Icon icon="solar:rocket-2-bold-duotone" className="w-5 h-5 text-amber-400" />
            </div>
            <div className="text-sm font-medium text-white/85">
              {accounts.length === 0 ? 'Adicione suas contas ao lado' : 'Selecione uma conta ao lado'}
            </div>
            <p className="text-xs text-white/45 max-w-sm">
              Clique em + para adicionar cada nick (ex.: HELLHOUND_01). Cada conta usa uma sessão Google
              isolada.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
