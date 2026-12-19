/**
 * Colors a group can have, without zod, so a client can import the list
 * without the schema library.
 */
export const GroupColors = [
  'transparent', // no group
  '#00BCD4', // cyan
  '#F44336', // red
  '#9C27B0', // purple
  '#2196F3', // blue
  '#4CAF50', // green
  '#FF9800', // orange
  '#E91E63', // pink
] as const;

export type GroupColor = (typeof GroupColors)[number];
