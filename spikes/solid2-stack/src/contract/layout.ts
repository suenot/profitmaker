import { z } from 'zod';

const Rect = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});

export const Layout = z.object({
  version: z.literal(1),
  windows: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.enum(['trades', 'chart', 'notes']),
      title: z.string(),
      position: Rect,
      zIndex: z.number().int(),
    }),
  ),
});
