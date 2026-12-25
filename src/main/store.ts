import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  MAX_CACHE_CLEAN_MINUTES,
  MAX_STREAMS_PER_SLOT,
  type AppConfig,
  type EcoMode,
  type SlotExtension,
  type SlotScript,
  type SlotStream,
  type StreamPlatform,
} from '../shared/types';

export function normalizeStreamUrl(platform: StreamPlatform, raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    const cleaned = cleanUrl(trimmed);
    if (!cleaned) return '';
    try {
      const host = new URL(cleaned).hostname.toLowerCase().replace(/^www\./, '');
      const allowed = platform === 'twitch' ? 'twitch.tv' : 'kick.com';
      if (host !== allowed && !host.endsWith(`.${allowed}`)) return '';
      return cleaned;
    } catch {
      return '';
    }
  }
  const slug = trimmed.replace(/^@/, '').replace(/^\/+/, '').split(/[/?#]/)[0]?.trim();
  if (!slug) return '';
  return platform === 'twitch' ? `https://www.twitch.tv/${slug}` : `https://kick.com/${slug}`;
}

export function cleanStreams(
  raw: unknown,
  legacy?: { twitchUrl?: unknown; twitchEnabled?: unknown; kickUrl?: unknown; kickEnabled?: unknown },
): SlotStream[] {
  if (Array.isArray(raw)) {
    const seenIds = new Set<string>();
    return raw
      .filter((item): item is Partial<SlotStream> => Boolean(item && typeof item === 'object'))
      .slice(0, MAX_STREAMS_PER_SLOT)
      .map((item) => {
        const platform: StreamPlatform = item.platform === 'kick' ? 'kick' : 'twitch';
        let id = String(item.id || newId());
        if (seenIds.has(id)) id = newId();
        seenIds.add(id);
        return {
          id,
          platform,
          url: normalizeStreamUrl(platform, item.url),
          enabled: Boolean(item.enabled),
        };
      });
  }
  if (!legacy) return [];
  const migrated: SlotStream[] = [];
  if (legacy.twitchEnabled || (typeof legacy.twitchUrl === 'string' && legacy.twitchUrl.trim())) {
    migrated.push({
      id: newId(),
      platform: 'twitch',
      url: normalizeStreamUrl('twitch', legacy.twitchUrl),
      enabled: Boolean(legacy.twitchEnabled),
    });
  }
  if (legacy.kickEnabled || (typeof legacy.kickUrl === 'string' && legacy.kickUrl.trim())) {
    migrated.push({
      id: newId(),
      platform: 'kick',
      url: normalizeStreamUrl('kick', legacy.kickUrl),
      enabled: Boolean(legacy.kickEnabled),
    });
  }
  return migrated;
}

export function cleanExtensions(raw: unknown): SlotExtension[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Partial<SlotExtension> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: String(item.id || newId()),
      name: cleanName(item.name, 'Extensão'),
      path: String(item.path ?? '').trim(),
      enabled: Boolean(item.enabled),
    }))
    .filter((item) => Boolean(item.path));
}

export function cleanScripts(raw: unknown): SlotScript[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Partial<SlotScript> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: String(item.id || newId()),
      name: cleanName(item.name, 'Script'),
      path: String(item.path ?? '').trim(),
      enabled: Boolean(item.enabled),
    }))
    .filter((item) => Boolean(item.path));
}

export function newId(): string {
  return crypto.randomBytes(6).toString('hex');
}

export function cleanName(raw: unknown, fallback: string): string {
  const s = String(raw ?? '').trim().slice(0, 48);
  return s || fallback;
}

export function cleanUrl(raw: unknown): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function cleanEcoMode(raw: unknown, fallback: EcoMode = 'eco'): EcoMode {
  if (raw === 'normal' || raw === 'eco') return raw;
  if (raw === 'ultra') return 'eco';
  return fallback;
}

function defaultConfig(): AppConfig {
  const defaultGroupId = 'default';
  return {
    groups: [{ id: defaultGroupId, name: 'Principal' }],
    slots: [],
    ui: {
      activePage: 'overview',
      activeGroupId: defaultGroupId,
      activeSlotId: null,
      viewMode: 'focus',
      gridPreset: 'auto',
    },
    settings: {
      closeToTray: true,
      openAtLogin: false,
      muteAll: false,
      autoReconnect: true,
      preventSleep: true,
      defaultEcoMode: 'eco',
      memoryGuardMB: 0,
      autoCacheCleanMinutes: 0,
      twitchChannels: [],
      kickChannels: [],
    },
  };
}

// [Config Store]
export class Store {
  private readonly filePath: string;
  private data: AppConfig;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private revision = 0;
  private savedRevision = 0;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'midgard-config.json');
    this.data = this.load();
  }

  private sanitizeConfig(raw: Partial<AppConfig>, disableImportedCode = false): AppConfig {
    const base = defaultConfig();
    const seenGroupIds = new Set<string>();
    const groups = Array.isArray(raw.groups) && raw.groups.length > 0
      ? raw.groups
          .filter((g): g is { id: string; name: string } => Boolean(g && typeof g === 'object'))
          .map((g) => {
            let id = String(g.id || newId());
            if (seenGroupIds.has(id)) id = newId();
            seenGroupIds.add(id);
            return {
              id,
              name: cleanName(g.name, 'Grupo'),
            };
          })
      : base.groups;
    const groupIds = new Set(groups.map((g) => g.id));
    const seenSlotIds = new Set<string>();
    const slots = Array.isArray(raw.slots)
      ? raw.slots.map((s) => {
          let id = String(s.id || newId());
          if (seenSlotIds.has(id)) id = newId();
          seenSlotIds.add(id);
          const extensions = cleanExtensions(s.extensions).map((e) =>
            disableImportedCode ? { ...e, enabled: false } : e,
          );
          const scripts = cleanScripts(s.scripts).map((sc) =>
            disableImportedCode ? { ...sc, enabled: false } : sc,
          );
          return {
            id,
            groupId: groupIds.has(s.groupId) ? s.groupId : groups[0]?.id ?? '',
            name: cleanName(s.name, 'Conta'),
            url: cleanUrl(s.url) || 'https://pokeidle.io',
            running: Boolean(s.running),
            muted: Boolean(s.muted),
            ecoMode: cleanEcoMode(s.ecoMode, 'eco'),
            zoomFactor: typeof s.zoomFactor === 'number' && s.zoomFactor >= 0.4 && s.zoomFactor <= 2 ? s.zoomFactor : 1,
            focusZoomFactor:
              typeof s.focusZoomFactor === 'number' && s.focusZoomFactor >= 0.4 && s.focusZoomFactor <= 2
                ? s.focusZoomFactor
                : 1,
            streams: cleanStreams(s.streams, s as unknown as Record<string, unknown>),
            extensions,
            scripts,
          };
        })
      : [];
    const settings = {
      ...base.settings,
      ...(raw.settings || {}),
      autoCacheCleanMinutes:
        typeof raw.settings?.autoCacheCleanMinutes === 'number' &&
        Number.isFinite(raw.settings.autoCacheCleanMinutes)
          ? Math.min(MAX_CACHE_CLEAN_MINUTES, Math.max(0, Math.round(raw.settings.autoCacheCleanMinutes)))
          : base.settings.autoCacheCleanMinutes,
      twitchChannels: Array.isArray(raw.settings?.twitchChannels)
        ? raw.settings.twitchChannels.map((c) => String(c).trim()).filter(Boolean)
        : [],
      kickChannels: Array.isArray(raw.settings?.kickChannels)
        ? raw.settings.kickChannels.map((c) => String(c).trim()).filter(Boolean)
        : [],
    };
    const ui = {
      ...base.ui,
      ...(raw.ui || {}),
      activeGroupId: raw.ui?.activeGroupId && groupIds.has(raw.ui.activeGroupId) ? raw.ui.activeGroupId : groups[0]?.id ?? '',
      activeSlotId: null,
    };
    return { groups, slots, ui, settings };
  }

  private load(): AppConfig {
    const base = defaultConfig();
    try {
      if (!fs.existsSync(this.filePath)) return base;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<AppConfig>;
      return this.sanitizeConfig(raw);
    } catch {
      return base;
    }
  }

  validateBackup(raw: unknown): AppConfig {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Arquivo de backup inválido.');
    }
    const obj = raw as Partial<AppConfig>;
    if (!Array.isArray(obj.groups) && !Array.isArray(obj.slots) && !obj.settings) {
      throw new Error('Formato de backup não reconhecido.');
    }
    const disableImportedCode = Array.isArray(obj.slots);
    const currentBounds = this.data.ui.windowBounds;
    return this.sanitizeConfig(
      {
        groups: obj.groups ?? this.data.groups,
        slots: obj.slots ?? this.data.slots,
        settings: obj.settings ?? this.data.settings,
        ui: {
          ...this.data.ui,
          windowBounds: currentBounds,
        },
      },
      disableImportedCode,
    );
  }

  applyBackup(next: AppConfig): { groups: number; slots: number } {
    const prev = this.data;
    const prevRev = this.revision;
    this.data = next;
    this.revision += 1;
    try {
      this.flushSync(true);
    } catch (err) {
      this.data = prev;
      this.revision = prevRev;
      throw err;
    }
    return { groups: next.groups.length, slots: next.slots.length };
  }

  get(): AppConfig {
    return this.data;
  }

  update(mutator: (cfg: AppConfig) => void): void {
    mutator(this.data);
    this.scheduleSave();
  }

  updateMemory(mutator: (cfg: AppConfig) => void): void {
    mutator(this.data);
  }

  private scheduleSave(): void {
    this.revision += 1;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.writeAsync();
    }, 120);
  }

  private writeAsync(): void {
    const targetRev = this.revision;
    if (targetRev <= this.savedRevision) return;
    const payload = JSON.stringify(this.data, null, 2);
    const tmp = `${this.filePath}.${process.pid}.${targetRev}.tmp`;
    const dir = path.dirname(this.filePath);
    this.writeQueue = this.writeQueue
      .catch(() => {})
      .then(async () => {
        if (targetRev <= this.savedRevision) return;
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(tmp, payload, 'utf8');
        // Re-check and publish synchronously so flushSync() cannot interleave between check and rename.
        if (targetRev <= this.savedRevision) {
          await fs.promises.rm(tmp, { force: true }).catch(() => {});
          return;
        }
        fs.renameSync(tmp, this.filePath);
        this.savedRevision = targetRev;
      })
      .catch((err) => {
        console.error('[Store] Failed to save config asynchronously:', err);
        void fs.promises.rm(tmp, { force: true }).catch(() => {});
      });
  }

  flushSync(throwOnError = false): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const targetRev = this.revision;
    if (targetRev <= this.savedRevision) return;
    const tmp = `${this.filePath}.${process.pid}.sync.${targetRev}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
      this.savedRevision = targetRev;
    } catch (err) {
      console.error('[Store] Failed to flush config synchronously:', err);
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
      if (throwOnError) throw err;
    }
  }
}
