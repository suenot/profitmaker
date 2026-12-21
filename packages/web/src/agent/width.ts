export const DEFAULT_WIDTH = 440;
export const MIN_WIDTH = 320;
/** The work area keeps at least this much next to the column. */
const PAGE_KEEPS = 360;

export const clampWidth = (width: number, viewport: number): number => Math.round(Math.max(MIN_WIDTH, Math.min(width, viewport - PAGE_KEEPS)));
