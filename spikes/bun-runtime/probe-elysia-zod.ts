// Probe: Elysia 1.4 validates a request body with a zod 4 schema (Standard Schema).
import { Elysia } from 'elysia';
import { z } from 'zod';

const Body = z.object({ name: z.string(), ts_us: z.number().int().nonnegative() });
const app = new Elysia()
  .post('/x', ({ body }) => ({ ok: true, name: body.name, ts_us: body.ts_us }), { body: Body })
  .listen(0);
const url = `http://localhost:${app.server?.port}/x`;
const post = (b: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const good = await post({ name: 'a', ts_us: 1_766_000_000_000_001 });
const bad = await post({ name: 1, ts_us: 1.5 });
console.log(JSON.stringify({ good: [good.status, await good.json()], bad: [bad.status, (await bad.text()).slice(0, 240)] }));
await app.stop();
