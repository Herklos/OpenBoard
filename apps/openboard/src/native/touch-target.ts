export const MIN_TOUCH_TARGET = 44

export type HitSlopInsets = { top: number; bottom: number; left: number; right: number }

export function ensureTouchTargetSize(size: number, isTouch: boolean): number {
  return isTouch ? Math.max(size, MIN_TOUCH_TARGET) : size
}

export function computeHitSlop(width: number, height: number, min: number = MIN_TOUCH_TARGET): HitSlopInsets {
  const padX = Math.max(0, Math.ceil((min - width) / 2))
  const padY = Math.max(0, Math.ceil((min - height) / 2))
  return { top: padY, bottom: padY, left: padX, right: padX }
}

export function touchTargetStyle(isTouch: boolean, min: number = MIN_TOUCH_TARGET): { minHeight?: number; minWidth?: number } {
  return isTouch ? { minHeight: min, minWidth: min } : {}
}
