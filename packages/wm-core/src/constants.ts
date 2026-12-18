/** An edge closer than this many pixels to another edge snaps to it (strictly less). */
export const SNAP_DISTANCE = 8;

/** The smallest size a resize can produce. */
export const MIN_WIDTH = 250;
export const MIN_HEIGHT = 150;

/** A collapsed widget is a header bar of this size. */
export const COLLAPSED_WIDTH = 200;
export const COLLAPSED_HEIGHT = 40;
/** Gap between collapsed slots and between a slot and the bottom edge. */
export const COLLAPSED_SPACING = 10;

/** A new widget is centered but keeps at least this far from the left and the top. */
export const NEW_WIDGET_MIN_X = 20;
export const NEW_WIDGET_MIN_Y = 80;

/** Collapsed and maximized widgets stack above every normal widget. */
export const COLLAPSED_Z_INDEX = 10000;
export const MAXIMIZED_Z_INDEX = 10001;
