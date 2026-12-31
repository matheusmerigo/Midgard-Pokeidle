import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isGridPreset } from '../../shared/grid';
import { DEFAULT_STREAM_FLAGS, normalizeStreamFlags, STREAM_FLAG_KEYS } from '../../shared/streamFlags';
import {
  type AppConfig,
  type AutoBonusSettings,
  type ConnectionWatchMode,
  type EcoMode,
  MAX_CACHE_CLEAN_MINUTES,
  MAX_STREAMS_PER_SLOT,
  type Settings,
  type Slot,
  type SlotExtension,
  type SlotScript,
  type SlotStream,
  type StreamConnection,
  type StreamPlatform,
} from '../../shared/types';
import { streamOrigin } from '../runtime/origins';

export const DEFAULT_AUTO_BONUS_SETTINGS: AutoBonusSettings = {
  enabled: false,
  minReserve: 0,
  kinds: { xp: true, capture: false, shiny: false },
};

function sanitizeAutoBonus(raw: unknown, fallback: AutoBonusSettings): AutoBonusSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: fallback.enabled, minReserve: fallback.minReserve, kinds: { ...fallback.kinds } };
  }
  const obj = raw as Record<string, unknown>;
  const rawKinds =
    obj.kinds && typeof obj.kinds === 'object' && !Array.isArray(obj.kinds)
      ? (obj.kinds as Record<string, unknown>)
      : {};
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    minReserve:
      typeof obj.minReserve === 'number' && Number.isFinite(obj.minReserve)
        ? Math.min(50_000_000, Math.max(0, Math.round(obj.minReserve)))
        : fallback.minReserve,
    kinds: {
      xp: typeof rawKinds.xp === 'boolean' ? rawKinds.xp : fallback.kinds.xp,
      capture: typeof rawKinds.capture === 'boolean' ? rawKinds.capture : fallback.kinds.capture,
      shiny: typeof rawKinds.shiny === 'boolean' ? rawKinds.shiny : fallback.kinds.shiny,
    },
  };
}

export function sanitizeSettingsPatch(current: Settings, raw: unknown): Settings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...current };
  }
  const patch = raw as Record<string, unknown>;
  const boolOr = (val: unknown, fallback: boolean): boolean => (typeof val === 'boolean' ? val : fallback);
  const channelsOr = (val: unknown, fallback: string[]): string[] =>
    Array.isArray(val)
      ? val
          .filter((c): c is string => typeof c === 'string')
          .map((c) => c.trim())
          .filter(Boolean)
          .slice(0, 64)
      : fallback;

  return {
    closeToTray: boolOr(patch.closeToTray, current.closeToTray),
    openAtLogin: boolOr(patch.openAtLogin, current.openAtLogin),
    muteAll: boolOr(patch.muteAll, current.muteAll),
    autoReconnect: boolOr(patch.autoReconnect, current.autoReconnect),
    preventSleep: boolOr(patch.preventSleep, current.preventSleep),
    defaultEcoMode:
      patch.defaultEcoMode !== undefined
        ? cleanEcoMode(patch.defaultEcoMode, current.defaultEcoMode)
        : current.defaultEcoMode,
    memoryGuardMB:
      typeof patch.memoryGuardMB === 'number' && Number.isFinite(patch.memoryGuardMB)
        ? Math.min(16_384, Math.max(0, Math.round(patch.memoryGuardMB)))
        : current.memoryGuardMB,
    autoReloadMinutes:
      typeof patch.autoReloadMinutes === 'number' && Number.isFinite(patch.autoReloadMinutes)
        ? Math.min(MAX_CACHE_CLEAN_MINUTES, Math.max(0, Math.round(patch.autoReloadMinutes)))
        : current.autoReloadMinutes,
    autoCacheCleanMinutes:
      typeof patch.autoCacheCleanMinutes === 'number' && Number.isFinite(patch.autoCacheCleanMinutes)
        ? Math.min(MAX_CACHE_CLEAN_MINUTES, Math.max(0, Math.round(patch.autoCacheCleanMinutes)))
        : current.autoCacheCleanMinutes,
    twitchChannels: channelsOr(patch.twitchChannels, current.twitchChannels),
    kickChannels: channelsOr(patch.kickChannels, current.kickChannels),
    streamFlags: normalizeStreamFlags(
      patch.streamFlags,
      normalizeStreamFlags(current.streamFlags, DEFAULT_STREAM_FLAGS),
    ),
    autoBonus: sanitizeAutoBonus(
      patch.autoBonus,
      sanitizeAutoBonus(current.autoBonus, DEFAULT_AUTO_BONUS_SETTINGS),
    ),
  };
}

export function normalizeStreamUrl(platform: StreamPlatform, raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    const cleaned = cleanUrl(trimmed);
    return cleaned && streamOrigin(cleaned) === platform ? cleaned : '';
  }
  const slug = trimmed.replace(/^@/, '').replace(/^\/+/, '').split(/[/?#]/)[0]?.trim();
  if (!slug || !/^[\w-]+$/.test(slug)) return '';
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
          enabled: item.enabled === true,
          ...(typeof item.connectionId === 'string' && item.connectionId.trim()
            ? { connectionId: item.connectionId.trim().slice(0, 128) }
            : {}),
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
      enabled: legacy.twitchEnabled === true,
    });
  }
  if (legacy.kickEnabled || (typeof legacy.kickUrl === 'string' && legacy.kickUrl.trim())) {
    migrated.push({
      id: newId(),
      platform: 'kick',
      url: normalizeStreamUrl('kick', legacy.kickUrl),
      enabled: legacy.kickEnabled === true,
    });
  }
  return migrated;
}

export function cleanWatchMode(raw: unknown, fallback: ConnectionWatchMode = 'global'): ConnectionWatchMode {
  if (raw === 'fixed' || raw === 'list' || raw === 'global') return raw;
  return fallback;
}

function cleanConnections(raw: unknown, slots: Slot[] = []): StreamConnection[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw
    .filter((item): item is Partial<StreamConnection> => Boolean(item && typeof item === 'object'))
    .slice(0, 128)
    .map((item) => {
      let id =
        String(item.id || newId())
          .trim()
          .slice(0, 128) || newId();
      while (seen.has(id)) id = newId();
      seen.add(id);
      const platform: StreamPlatform = item.platform === 'kick' ? 'kick' : 'twitch';
      const rawChannels = Array.isArray(item.channels)
        ? item.channels
            .map((entry) => normalizeStreamUrl(platform, entry))
            .filter(Boolean)
            .slice(0, 32)
        : undefined;
      let channels = rawChannels ? [...new Set(rawChannels)] : undefined;
      const rawActiveChannels = Array.isArray(item.activeChannels)
        ? item.activeChannels
            .map((entry) => normalizeStreamUrl(platform, entry))
            .filter(Boolean)
            .slice(0, 32)
        : undefined;
      const activeChannels = rawActiveChannels ? [...new Set(rawActiveChannels)] : undefined;
      let watchMode = item.watchMode !== undefined ? cleanWatchMode(item.watchMode) : undefined;
      let enabled = item.enabled !== false;

      // Migrate legacy slot-bound streams onto their connection once when watchMode is absent.
      if (watchMode === undefined && channels === undefined) {
        const legacy = slots.flatMap((slot) =>
          (slot.streams ?? []).filter((st) => st.connectionId === id && st.platform === platform),
        );
        const urls = [...new Set(legacy.map((st) => normalizeStreamUrl(platform, st.url)).filter(Boolean))];
        if (urls.length === 1) {
          watchMode = 'fixed';
          channels = urls;
        } else if (urls.length > 1) {
          watchMode = 'list';
          channels = urls;
        } else {
          watchMode = 'global';
          channels = [];
        }
        if (legacy.length > 0 && legacy.every((st) => !st.enabled)) {
          enabled = false;
        }
      }

      return {
        id,
        platform,
        name: cleanName(item.name, platform === 'kick' ? 'Kick' : 'Twitch'),
        enabled,
        watchMode: watchMode ?? 'global',
        channels: channels ?? [],
        ...(activeChannels && activeChannels.length > 0 ? { activeChannels } : {}),
      };
    });
}

export function cleanExtensions(raw: unknown): SlotExtension[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Partial<SlotExtension> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: String(item.id || newId()),
      name: cleanName(item.name, 'Extensão'),
      path: String(item.path ?? '').trim(),
      enabled: item.enabled === true,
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
      enabled: item.enabled === true,
    }))
    .filter((item) => Boolean(item.path));
}

export function newId(): string {
  return crypto.randomBytes(6).toString('hex');
}

export function cleanName(raw: unknown, fallback: string): string {
  const s = String(raw ?? '')
    .trim()
    .slice(0, 48);
  return s || fallback;
}

export function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x20\\]/.test(trimmed)) return null;
  const explicitHttp = /^https?:\/\/[^/]/i.test(trimmed);
  const hostWithPort = /^(?:localhost|[a-z\d.-]+\.[a-z\d-]+):\d+(?:[/?#]|$)/i.test(trimmed);
  if (!explicitHttp && !hostWithPort && /^[a-z][a-z\d+.-]*:/i.test(trimmed)) return null;
  if (trimmed.startsWith('/')) return null;
  try {
    const parsed = new URL(explicitHttp ? trimmed : `https://${trimmed}`);
    if (parsed.username || parsed.password || !parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function cleanEcoMode(raw: unknown, fallback: EcoMode = 'eco'): EcoMode {
  if (raw === 'normal' || raw === 'eco') return raw;
  return fallback;
}

export const CURRENT_SCHEMA_VERSION = 1;

function defaultConfig(): AppConfig {
  const defaultGroupId = 'default';
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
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
      memoryGuardMB: 1260,
      autoReloadMinutes: 180,
      autoCacheCleanMinutes: 0,
      twitchChannels: [],
      kickChannels: [],
      streamFlags: { ...DEFAULT_STREAM_FLAGS },
      autoBonus: { ...DEFAULT_AUTO_BONUS_SETTINGS, kinds: { ...DEFAULT_AUTO_BONUS_SETTINGS.kinds } },
    },
    connections: [],
    voteAccounts: [],
  };
}

// [Config Store]
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only complete on-disk configurations can replace a known-good recovery file.
function parseStoredConfig(content: string): Partial<AppConfig> | null {
  const value: unknown = JSON.parse(content);
  if (!isRecord(value) || !Array.isArray(value.slots) || !value.slots.every(isRecord)) return null;
  if (
    value.groups !== undefined &&
    (!Array.isArray(value.groups) || !value.groups.length || !value.groups.every(isRecord))
  )
    return null;
  if (value.settings !== undefined && !isRecord(value.settings)) return null;
  if (value.ui !== undefined && !isRecord(value.ui)) return null;
  if (
    value.slots.length === 0 &&
    !Array.isArray(value.groups) &&
    !isRecord(value.settings) &&
    !isRecord(value.ui)
  ) {
    return null;
  }
  return value as Partial<AppConfig>;
}

function validateFlags(record: Record<string, unknown>, keys: string[]): void {
  for (const key of keys) {
    if (key in record && typeof record[key] !== 'boolean') {
      throw new Error(`Campo "${key}" deve ser booleano.`);
    }
  }
}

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

  private sanitizeConfig(raw: Partial<AppConfig>, disableImportedAutomation = false): AppConfig {
    const base = defaultConfig();
    const seenGroupIds = new Set<string>();
    const groups =
      Array.isArray(raw.groups) && raw.groups.length > 0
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
    if (!groups.length) groups.push(...base.groups);
    const groupIds = new Set(groups.map((g) => g.id));
    const seenSlotIds = new Set<string>();
    const slots = Array.isArray(raw.slots)
      ? raw.slots
          .filter((s) => s && typeof s === 'object' && !Array.isArray(s))
          .map((s) => {
            let id = String(s.id || newId());
            if (seenSlotIds.has(id)) id = newId();
            seenSlotIds.add(id);
            const extensions = cleanExtensions(s.extensions).map((e) =>
              disableImportedAutomation ? { ...e, enabled: false } : e,
            );
            const scripts = cleanScripts(s.scripts).map((sc) =>
              disableImportedAutomation ? { ...sc, enabled: false } : sc,
            );
            const rawProxy = (s as unknown as Record<string, unknown>).proxy;
            const hadLegacyProxy = typeof rawProxy === 'string' && rawProxy.trim().length > 0;
            return {
              id,
              groupId: groupIds.has(s.groupId) ? s.groupId : (groups[0]?.id ?? ''),
              name: cleanName(s.name, 'Conta'),
              url: cleanUrl(s.url) || 'https://pokeidle.io/multi',
              running: hadLegacyProxy ? false : s.running === true,
              muted: s.muted === true,
              ecoMode: cleanEcoMode(s.ecoMode, 'eco'),
              zoomFactor:
                typeof s.zoomFactor === 'number' && s.zoomFactor >= 0.4 && s.zoomFactor <= 2
                  ? s.zoomFactor
                  : 1,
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
    const settings = sanitizeSettingsPatch(base.settings, raw.settings);
    const connections = cleanConnections(raw.connections, slots);
    const seenVoteIds = new Set<string>();
    const voteAccounts = Array.isArray(raw.voteAccounts)
      ? raw.voteAccounts.filter(isRecord).map((item, idx) => {
          const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `vote-${idx + 1}`;
          let id = rawId;
          let suffix = 2;
          while (seenVoteIds.has(id)) {
            id = `${rawId}-${suffix++}`;
          }
          seenVoteIds.add(id);
          return {
            id,
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `Conta ${idx + 1}`,
          };
        })
      : [];
    const ui = {
      ...base.ui,
      ...(raw.ui || {}),
      activePage:
        raw.ui?.activePage === 'overview' ||
        raw.ui?.activePage === 'workspace' ||
        raw.ui?.activePage === 'streams' ||
        raw.ui?.activePage === 'vote' ||
        raw.ui?.activePage === 'extensions' ||
        raw.ui?.activePage === 'settings'
          ? raw.ui.activePage
          : 'overview',
      gridPreset: isGridPreset(raw.ui?.gridPreset) ? raw.ui.gridPreset : base.ui.gridPreset,
      viewMode: 'focus' as const,
      activeGroupId:
        raw.ui?.activeGroupId && groupIds.has(raw.ui.activeGroupId)
          ? raw.ui.activeGroupId
          : (groups[0]?.id ?? ''),
      activeSlotId: null,
    };
    const schemaVersion =
      typeof raw.schemaVersion === 'number' && Number.isFinite(raw.schemaVersion)
        ? Math.max(CURRENT_SCHEMA_VERSION, Math.floor(raw.schemaVersion))
        : CURRENT_SCHEMA_VERSION;
    const connectionIds = new Set(connections.map((connection) => connection.id));
    for (const slot of slots) {
      for (const stream of slot.streams ?? []) {
        if (stream.connectionId && !connectionIds.has(stream.connectionId)) delete stream.connectionId;
      }
    }
    return { schemaVersion, groups, slots, ui, settings, connections, voteAccounts };
  }

  private backupExistingSync(): void {
    const tmp = `${this.filePath}.${process.pid}.sync.bak.tmp`;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const content = fs.readFileSync(this.filePath, 'utf8');
      if (!parseStoredConfig(content)) return;
      fs.writeFileSync(tmp, content, 'utf8');
      this.renameWithRetrySync(tmp, `${this.filePath}.bak`);
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // Startup cleanup will retry locked files.
      }
    }
  }

  private async backupExistingAsync(targetRev: number): Promise<void> {
    const tmp = `${this.filePath}.${process.pid}.${targetRev}.bak.tmp`;
    try {
      const content = await fs.promises.readFile(this.filePath, 'utf8');
      if (!parseStoredConfig(content)) return;
      await fs.promises.writeFile(tmp, content, 'utf8');
      if (targetRev > this.savedRevision) {
        this.renameWithRetrySync(tmp, `${this.filePath}.bak`);
        return;
      }
    } catch {
      // Primary missing or corrupted: preserve existing .bak.
    }
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
  }

  private cleanupOrphanTemps(): void {
    try {
      const dir = path.dirname(this.filePath);
      const prefix = `${path.basename(this.filePath)}.`;
      if (!fs.existsSync(dir)) return;
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith(prefix) && name.endsWith('.tmp')) {
          try {
            fs.rmSync(path.join(dir, name), { force: true });
          } catch {
            // Ignore locked temp files from another instance or AV scan.
          }
        }
      }
    } catch {
      // Ignore directory read failures.
    }
  }

  private renameWithRetrySync(src: string, dest: string, maxAttempts = 3): void {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        fs.renameSync(src, dest);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < maxAttempts) {
          continue;
        }
        throw err;
      }
    }
  }

  private load(): AppConfig {
    const base = defaultConfig();
    this.cleanupOrphanTemps();
    for (const candidate of [this.filePath, `${this.filePath}.bak`]) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const raw = parseStoredConfig(fs.readFileSync(candidate, 'utf8'));
        if (!raw) continue;
        const loaded = this.sanitizeConfig(raw);
        if (loaded.settings.streamFlags) {
          loaded.settings.streamFlags.minQuality = true;
        }
        return loaded;
      } catch {
        // Try backup file if primary config is corrupted.
      }
    }
    return base;
  }

  validateBackup(raw: unknown): AppConfig {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Arquivo de backup inválido.');
    }
    const obj = raw as Record<string, unknown>;
    const hasGroups = 'groups' in obj && obj.groups !== undefined;
    const hasSlots = 'slots' in obj && obj.slots !== undefined;
    const hasSettings = 'settings' in obj && obj.settings !== undefined;
    const hasConnections = 'connections' in obj && obj.connections !== undefined;
    if (!hasGroups && !hasSlots && !hasSettings && !hasConnections) {
      throw new Error('Formato de backup não reconhecido.');
    }
    if (hasGroups) {
      if (!Array.isArray(obj.groups) || obj.groups.length === 0) {
        throw new Error('Seção "groups" inválida ou vazia no backup.');
      }
      for (const g of obj.groups) {
        if (!g || typeof g !== 'object' || Array.isArray(g)) {
          throw new Error('Grupo malformado no backup.');
        }
        const name = (g as Record<string, unknown>).name;
        if (typeof name !== 'string' || !name.trim()) {
          throw new Error('Grupo sem nome válido no backup.');
        }
      }
    }
    if (hasSlots) {
      if (!Array.isArray(obj.slots)) {
        throw new Error('Seção "slots" inválida no backup.');
      }
      for (const s of obj.slots) {
        if (!s || typeof s !== 'object' || Array.isArray(s)) {
          throw new Error('Conta malformada no backup.');
        }
        const slotObj = s as Record<string, unknown>;
        if (slotObj.url !== undefined && cleanUrl(slotObj.url) === null) {
          throw new Error('URL de conta inválida no backup.');
        }
        validateFlags(slotObj, ['running', 'muted', 'twitchEnabled', 'kickEnabled']);
        for (const key of ['streams', 'scripts', 'extensions']) {
          if (!(key in slotObj)) continue;
          const list = slotObj[key];
          if (!Array.isArray(list)) throw new Error(`Lista "${key}" inválida no backup.`);
          for (const item of list) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              throw new Error(`Item inválido em "${key}".`);
            }
            validateFlags(item, ['enabled']);
            if (
              key === 'streams' &&
              ((item.platform !== 'twitch' && item.platform !== 'kick') ||
                (item.url !== undefined && item.url !== '' && !normalizeStreamUrl(item.platform, item.url)))
            ) {
              throw new Error('Plataforma ou canal inválido no backup.');
            }
          }
        }
      }
    }
    if (hasSettings) {
      if (!obj.settings || typeof obj.settings !== 'object' || Array.isArray(obj.settings)) {
        throw new Error('Seção "settings" inválida no backup.');
      }
      validateFlags(obj.settings as Record<string, unknown>, [
        'closeToTray',
        'openAtLogin',
        'muteAll',
        'autoReconnect',
        'preventSleep',
      ]);
      const rawStreamFlags = (obj.settings as Record<string, unknown>).streamFlags;
      if (rawStreamFlags !== undefined) {
        if (!rawStreamFlags || typeof rawStreamFlags !== 'object' || Array.isArray(rawStreamFlags)) {
          throw new Error('Campo "streamFlags" inválido no backup.');
        }
        validateFlags(rawStreamFlags as Record<string, unknown>, [...STREAM_FLAG_KEYS]);
      }
    }
    if (hasConnections) {
      if (!Array.isArray(obj.connections)) throw new Error('Seção "connections" inválida no backup.');
      for (const connection of obj.connections) {
        if (!connection || typeof connection !== 'object' || Array.isArray(connection)) {
          throw new Error('Conexão malformada no backup.');
        }
        const record = connection as Record<string, unknown>;
        if (record.platform !== 'twitch' && record.platform !== 'kick') {
          throw new Error('Plataforma de conexão inválida no backup.');
        }
        if (record.name !== undefined && typeof record.name !== 'string') {
          throw new Error('Nome de conexão inválido no backup.');
        }
      }
    }
    const currentBounds = this.data.ui.windowBounds;
    return this.sanitizeConfig(
      {
        groups: hasGroups ? (obj.groups as AppConfig['groups']) : this.data.groups,
        slots: hasSlots ? (obj.slots as AppConfig['slots']) : this.data.slots,
        settings: sanitizeSettingsPatch(this.data.settings, obj.settings),
        connections: hasConnections ? (obj.connections as AppConfig['connections']) : this.data.connections,
        voteAccounts: Array.isArray(obj.voteAccounts)
          ? (obj.voteAccounts as AppConfig['voteAccounts'])
          : this.data.voteAccounts,
        ui: {
          ...this.data.ui,
          windowBounds: currentBounds,
        },
      },
      hasSlots,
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
      // flushSync cancelled the debounce for edits made before the failed import.
      if (prevRev > this.savedRevision) this.scheduleSave();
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
        const handle = await fs.promises.open(tmp, 'r+');
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
        // Re-check and publish synchronously so flushSync() cannot interleave between check and rename.
        if (targetRev <= this.savedRevision) {
          await fs.promises.rm(tmp, { force: true }).catch(() => {});
          return;
        }
        await this.backupExistingAsync(targetRev);
        if (targetRev <= this.savedRevision) {
          await fs.promises.rm(tmp, { force: true }).catch(() => {});
          return;
        }
        try {
          this.renameWithRetrySync(tmp, this.filePath);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === 'EPERM' || code === 'EBUSY') {
            await new Promise((r) => setTimeout(r, 40));
            if (targetRev <= this.savedRevision) {
              await fs.promises.rm(tmp, { force: true });
              return;
            }
            this.renameWithRetrySync(tmp, this.filePath);
          } else {
            throw err;
          }
        }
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
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, JSON.stringify(this.data, null, 2), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      this.backupExistingSync();
      this.renameWithRetrySync(tmp, this.filePath);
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
