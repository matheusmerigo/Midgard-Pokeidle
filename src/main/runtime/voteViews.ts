import { type BrowserWindow, session, WebContentsView } from 'electron';
import type { VoteControlAction } from '../../shared/types';

export interface VoteRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const VIEW_BACKGROUND = '#070707';
const BASE_VOTE_URL = 'https://idlehub.io/votar/pokeidle-io';
const GOOGLE_AUTH_URL = 'https://accounts.google.com';
const GOOGLE_SESSION_COOKIES = new Set([
  'SID',
  'HSID',
  'SSID',
  'APISID',
  'SAPISID',
  '__Secure-1PSID',
  '__Secure-3PSID',
]);

export function votePartitionOf(slotId: string): string {
  const safeId = slotId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `persist:midgard-vote-${safeId}`;
}

function cleanChromeUserAgent(ua: string): string {
  return ua
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\s(?:pokeidle-hub|Midgard)\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isAllowedVoteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'idlehub.io' ||
      host.endsWith('.idlehub.io') ||
      host === 'google.com' ||
      host.endsWith('.google.com') ||
      host.endsWith('.gstatic.com') ||
      host.endsWith('.googleusercontent.com') ||
      host === 'challenges.cloudflare.com' ||
      host === 'www.recaptcha.net'
    );
  } catch {
    return false;
  }
}

interface VoteViewEntry {
  slotId: string;
  partition: string;
  view: WebContentsView;
  homeUrl: string;
  pendingLoginRedirect: boolean;
}

export class VoteViewManager {
  private readonly views = new Map<string, VoteViewEntry>();
  private hostWin: BrowserWindow | null = null;
  private activeSlotId: string | null = null;
  private activeBoundsKey = '';
  private readonly onAuthChange?: (accountId: string, loggedIn: boolean) => void;

  constructor(onAuthChange?: (accountId: string, loggedIn: boolean) => void) {
    this.onAuthChange = onAuthChange;
  }

  private detachViewFromParents(view: WebContentsView): void {
    if (this.hostWin && !this.hostWin.isDestroyed()) {
      try {
        this.hostWin.contentView.removeChildView(view);
      } catch {
        // Already detached.
      }
    }
  }

  private getOrCreateView(slotId: string, homeUrl: string): VoteViewEntry {
    const existing = this.views.get(slotId);
    if (existing && !existing.view.webContents.isDestroyed()) {
      if (existing.homeUrl !== homeUrl) {
        existing.homeUrl = homeUrl;
        void existing.view.webContents.loadURL(homeUrl);
      }
      return existing;
    }

    const partition = votePartitionOf(slotId);
    const ses = session.fromPartition(partition);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    view.setBackgroundColor(VIEW_BACKGROUND);
    view.setBorderRadius(11);

    const wc = view.webContents;
    const ua = cleanChromeUserAgent(wc.getUserAgent() || ses.getUserAgent());
    if (ua) wc.setUserAgent(ua);

    wc.setWindowOpenHandler(({ url }) => {
      if (!isAllowedVoteUrl(url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: VIEW_BACKGROUND,
          webPreferences: {
            partition,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: false,
          },
        },
      };
    });

    wc.on('did-create-window', (childWin) => {
      if (childWin.isDestroyed()) return;
      if (ua) childWin.webContents.setUserAgent(ua);
      childWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      childWin.webContents.on('will-navigate', (event, target) => {
        if (!isAllowedVoteUrl(target)) {
          event.preventDefault();
        }
      });
    });

    wc.on('will-navigate', (event, target) => {
      if (!isAllowedVoteUrl(target)) {
        event.preventDefault();
      }
    });

    const notifyAuth = () => {
      void this.hasGoogleSession(partition)
        .then((loggedIn) => {
          this.onAuthChange?.(slotId, loggedIn);
          const current = this.views.get(slotId);
          if (!current?.pendingLoginRedirect || !loggedIn || current.view.webContents.isDestroyed()) {
            return;
          }
          current.pendingLoginRedirect = false;
          void current.view.webContents.loadURL(current.homeUrl);
        })
        .catch(() => {});
    };
    wc.on('did-navigate', notifyAuth);
    wc.on('did-finish-load', notifyAuth);

    const entry: VoteViewEntry = {
      slotId,
      partition,
      view,
      homeUrl,
      pendingLoginRedirect: false,
    };
    this.views.set(slotId, entry);
    void wc.loadURL(homeUrl);
    return entry;
  }

  clearVoteView(): void {
    if (this.activeSlotId) {
      const entry = this.views.get(this.activeSlotId);
      if (entry && !entry.view.webContents.isDestroyed()) {
        entry.view.setVisible(false);
        this.detachViewFromParents(entry.view);
      }
    }
    this.activeSlotId = null;
    this.activeBoundsKey = '';
    this.hostWin = null;
  }

  setVoteView(
    hostWin: BrowserWindow | null,
    slotId: string | null,
    url: string | null,
    rect: VoteRect | null,
  ): void {
    if (
      !hostWin ||
      hostWin.isDestroyed() ||
      !slotId ||
      !url ||
      !isAllowedVoteUrl(url) ||
      !rect ||
      rect.width < 2 ||
      rect.height < 2
    ) {
      this.clearVoteView();
      return;
    }

    const bounds = {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
    const nextBoundsKey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;

    if (this.hostWin === hostWin && this.activeSlotId === slotId) {
      const existing = this.views.get(slotId);
      if (existing && !existing.view.webContents.isDestroyed()) {
        if (existing.homeUrl !== url) {
          existing.homeUrl = url;
          void existing.view.webContents.loadURL(url);
        }
        if (this.activeBoundsKey !== nextBoundsKey) {
          this.activeBoundsKey = nextBoundsKey;
          existing.view.setBounds(bounds);
        }
      }
      return;
    }

    if (this.activeSlotId) {
      const prev = this.views.get(this.activeSlotId);
      if (prev && !prev.view.webContents.isDestroyed()) {
        prev.view.setVisible(false);
        this.detachViewFromParents(prev.view);
      }
    }

    this.hostWin = hostWin;
    this.activeSlotId = slotId;
    this.activeBoundsKey = nextBoundsKey;

    const entry = this.getOrCreateView(slotId, url);
    this.detachViewFromParents(entry.view);
    hostWin.contentView.addChildView(entry.view);
    entry.view.setBounds(bounds);
    entry.view.setVisible(true);
  }

  async controlVoteView(slotId: string, action: VoteControlAction, url?: string): Promise<void> {
    const entry = this.views.get(slotId);
    if (action === 'clear-session') {
      if (entry) entry.pendingLoginRedirect = false;
      const ses = session.fromPartition(votePartitionOf(slotId));
      await ses.clearStorageData();
      const targetUrl = url && isAllowedVoteUrl(url) ? url : (entry?.homeUrl ?? BASE_VOTE_URL);
      if (entry && !entry.view.webContents.isDestroyed()) {
        entry.homeUrl = targetUrl;
        await entry.view.webContents.loadURL(targetUrl);
      }
      this.onAuthChange?.(slotId, false);
      return;
    }

    if (!entry || entry.view.webContents.isDestroyed()) return;
    if (action === 'back') {
      if (entry.view.webContents.canGoBack()) entry.view.webContents.goBack();
      return;
    }
    if (action === 'reload') {
      entry.view.webContents.reload();
      return;
    }
    if (action === 'login') {
      entry.pendingLoginRedirect = true;
      void entry.view.webContents.loadURL(GOOGLE_AUTH_URL);
      return;
    }
    if (action === 'home') {
      entry.pendingLoginRedirect = false;
      const targetUrl = url && isAllowedVoteUrl(url) ? url : entry.homeUrl;
      entry.homeUrl = targetUrl;
      void entry.view.webContents.loadURL(targetUrl);
    }
  }

  private async hasGoogleSession(partition: string): Promise<boolean> {
    try {
      const cookies = await session.fromPartition(partition).cookies.get({ url: GOOGLE_AUTH_URL });
      return cookies.some((c) => GOOGLE_SESSION_COOKIES.has(c.name) && Boolean(c.value));
    } catch {
      return false;
    }
  }

  async getVoteAuthStatus(slotIds: string[]): Promise<Record<string, boolean>> {
    const entries = await Promise.all(
      slotIds.map(async (slotId) => [slotId, await this.hasGoogleSession(votePartitionOf(slotId))] as const),
    );
    return Object.fromEntries(entries);
  }

  disposeAccount(slotId: string): void {
    if (this.activeSlotId === slotId) {
      this.clearVoteView();
    }
    const entry = this.views.get(slotId);
    if (!entry) return;
    this.views.delete(slotId);
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close();
    }
  }

  destroyAll(): void {
    this.clearVoteView();
    for (const [slotId, entry] of this.views.entries()) {
      this.views.delete(slotId);
      if (!entry.view.webContents.isDestroyed()) {
        entry.view.webContents.close();
      }
    }
  }
}
