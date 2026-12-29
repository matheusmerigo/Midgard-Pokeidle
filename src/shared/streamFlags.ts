export interface StreamOptimizationFlags {
  blockResources: boolean;
  ecoCss: boolean;
  hideView: boolean;
  backgroundThrottling: boolean;
  audioMuteWebContents: boolean;
  liveOnly: boolean;
  minQuality: boolean;
}

export const DEFAULT_STREAM_FLAGS: Readonly<StreamOptimizationFlags> = Object.freeze({
  blockResources: false,
  ecoCss: false,
  hideView: false,
  backgroundThrottling: false,
  audioMuteWebContents: false,
  liveOnly: true,
  minQuality: false,
});

export const STREAM_FLAG_KEYS: readonly (keyof StreamOptimizationFlags)[] = [
  'blockResources',
  'ecoCss',
  'hideView',
  'backgroundThrottling',
  'audioMuteWebContents',
  'liveOnly',
  'minQuality',
];

export function normalizeStreamFlags(
  raw: unknown,
  fallback: StreamOptimizationFlags = DEFAULT_STREAM_FLAGS,
): StreamOptimizationFlags {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback };
  }
  const record = raw as Record<string, unknown>;
  const boolOr = (key: keyof StreamOptimizationFlags): boolean =>
    typeof record[key] === 'boolean' ? (record[key] as boolean) : fallback[key];

  return {
    blockResources: boolOr('blockResources'),
    ecoCss: boolOr('ecoCss'),
    hideView: boolOr('hideView'),
    backgroundThrottling: boolOr('backgroundThrottling'),
    audioMuteWebContents: boolOr('audioMuteWebContents'),
    liveOnly: boolOr('liveOnly'),
    minQuality: boolOr('minQuality'),
  };
}
