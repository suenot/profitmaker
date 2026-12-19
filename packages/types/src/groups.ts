import { z } from 'zod';

import { GroupColors } from './groupColors';

export { GroupColors, type GroupColor } from './groupColors';

// Group schema
export const GroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.enum(GroupColors),
  tradingPair: z.string().optional(), // trading pair for display instead of color
  account: z.string().optional(), // account email
  exchange: z.string().optional(), // exchange name
  market: z.string().optional(), // market type (spot, futures, etc.)
  description: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Group = z.infer<typeof GroupSchema>;

// Types for creating and updating groups
export type CreateGroupData = Omit<Group, 'id' | 'createdAt' | 'updatedAt'>;
export type UpdateGroupData = Partial<Omit<Group, 'id' | 'createdAt' | 'updatedAt'>>;

// GroupStore state schema
export const GroupStoreStateSchema = z.object({
  groups: z.array(GroupSchema),
  selectedGroupId: z.string().optional(),
});

export type GroupStoreState = z.infer<typeof GroupStoreStateSchema>; 