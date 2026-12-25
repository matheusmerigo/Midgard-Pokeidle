import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AppConfig, EcoMode, SlotExtension, SlotScript } from '../shared/types';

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
      twitchChannels: [],
      kickChannels: [],
    },
  };
}

// [Config Store]
export class Store {
  private readonly filePath: string;
  private data: AppConfig;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'midgard-config.json');
    this.data = this.load();
  }

  private load(): AppConfig {
    const base = defaultConfig();
    try {
      if (!fs.existsSync(this.filePath)) return base;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<AppConfig>;
      const groups = Array.isArray(raw.groups) ? raw.groups : base.groups;
      const groupIds = new Set(groups.map((g) => g.id));
      const slots = Array.isArray(raw.slots)
        ? raw.slots.map((s) => ({
            id: String(s.id || newId()),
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
            proxy: typeof s.proxy === 'string' && s.proxy.trim() ? s.proxy.trim() : undefined,
            twitchUrl: typeof s.twitchUrl === 'string' ? cleanUrl(s.twitchUrl) || undefined : undefined,
            twitchEnabled: Boolean(s.twitchEnabled),
            kickUrl: typeof s.kickUrl === 'string' ? cleanUrl(s.kickUrl) || undefined : undefined,
            kickEnabled: Boolean(s.kickEnabled),
            extensions: cleanExtensions(s.extensions),
            scripts: cleanScripts(s.scripts),
          }))
        : [];
      const settings = {
        ...base.settings,
        ...(raw.settings || {}),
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
    } catch {
      return base;
    }
  }

  get(): AppConfig {
    return this.data;
  }

  update(mutator: (cfg: AppConfig) => void): void {
    mutator(this.data);
    this.save();
  }

  updateMemory(mutator: (cfg: AppConfig) => void): void {
    mutator(this.data);
  }

  private save(): void {
    const tmp = `${this.filePath}.tmp`;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }
}
