export interface NormalizedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RuntimeSettleState {
  loading: boolean;
  warming: boolean;
  visibleSince: number;
  zoomChangedAt: number;
  boundsChangedAt: number;
}

export const ZOOM_SETTLE_MS = 450;
export const BOUNDS_SETTLE_MS = 200;
export const VISIBLE_SETTLE_MS = 300;

export function normalizeLayoutBounds(
  rawX: number,
  rawY: number,
  rawWidth: number,
  rawHeight: number,
): NormalizedBounds | null {
  if (![rawX, rawY, rawWidth, rawHeight].every(Number.isFinite)) return null;
  const x = Math.round(rawX);
  const y = Math.round(rawY);
  const width = Math.round(rawX + rawWidth) - x;
  const height = Math.round(rawY + rawHeight) - y;
  if (
    width < 1 ||
    height < 1 ||
    ![x, y, width, height, x + width, y + height].every(
      (value) => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647,
    )
  )
    return null;
  return { x, y, width, height };
}

export function isRuntimeGeometrySettled(
  rt: Pick<RuntimeSettleState, 'zoomChangedAt' | 'boundsChangedAt'>,
  now = Date.now(),
): boolean {
  return now - rt.zoomChangedAt >= ZOOM_SETTLE_MS && now - rt.boundsChangedAt >= BOUNDS_SETTLE_MS;
}

export function isRuntimeViewSettled(rt: RuntimeSettleState, now = Date.now()): boolean {
  return (
    !rt.loading &&
    !rt.warming &&
    now - rt.visibleSince >= VISIBLE_SETTLE_MS &&
    isRuntimeGeometrySettled(rt, now)
  );
}
