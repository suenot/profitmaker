import { z } from 'zod';
import { dataTypeSchema, exchangeIdSchema, marketSchema } from './common';
import { tsUsSchema } from './time';

/** push: the provider streams changes; pull: the server polls it. */
export const transportSchema = z.enum(['push', 'pull']).meta({ id: 'Transport' });
export type Transport = z.infer<typeof transportSchema>;

export const dataSupportSchema = z
  .object({
    fetch: z.boolean().describe('Answers one-off requests.'),
    stream: transportSchema.nullable().describe('How the server streams it; null: no stream.'),
  })
  .meta({ id: 'DataSupport' });
export type DataSupport = z.infer<typeof dataSupportSchema>;

export const providerCapabilitiesSchema = z
  .object({
    exchanges: z.union([z.literal('*'), z.array(exchangeIdSchema)]).describe("Exchanges served; '*' means any."),
    markets: z.array(marketSchema),
    data: z.partialRecord(dataTypeSchema, dataSupportSchema).describe('Data types served; a missing type is not served.'),
    trading: z.boolean().describe('Places and cancels orders.'),
  })
  .meta({ id: 'ProviderCapabilities' });
export type ProviderCapabilities = z.infer<typeof providerCapabilitiesSchema>;

export const providerHealthSchema = z
  .object({
    status: z.enum(['ok', 'degraded', 'down']).describe('down: skipped until retry_at_ts_us.'),
    consecutive_failures: z.number().int().nonnegative(),
    last_ok_ts_us: tsUsSchema.nullable(),
    last_error: z.string().nullable(),
    last_error_ts_us: tsUsSchema.nullable(),
    retry_at_ts_us: tsUsSchema.nullable(),
  })
  .meta({ id: 'ProviderHealth' });
export type ProviderHealth = z.infer<typeof providerHealthSchema>;

export const providerKindSchema = z.enum(['builtin', 'module', 'remote']).meta({ id: 'ProviderKind' });
export type ProviderKind = z.infer<typeof providerKindSchema>;

export const providerInfoSchema = z
  .object({
    id: z.string().min(1),
    display_name: z.string(),
    kind: providerKindSchema,
    priority: z.number().int().describe('Lower wins when several providers serve a request.'),
    module_id: z.string().optional(),
    capabilities: providerCapabilitiesSchema,
    health: providerHealthSchema,
  })
  .meta({ id: 'ProviderInfo' });
export type ProviderInfo = z.infer<typeof providerInfoSchema>;

export const providersSchema = z
  .object({ providers: z.array(providerInfoSchema).describe('Providers, by priority.') })
  .meta({ id: 'Providers' });
export type Providers = z.infer<typeof providersSchema>;
