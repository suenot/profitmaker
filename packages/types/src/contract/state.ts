import { z } from 'zod';
import { tsUsSchema } from './time';

/**
 * Terminal state as commands answer it: dashboards, widgets and groups. The
 * server stores them per user; every change is also sent as `state:changed`.
 */

export const widgetPositionSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
    z_index: z.number().int().optional(),
  })
  .meta({ id: 'WidgetPosition', description: 'Frame of a widget in pixels of the work area.' });
export type WidgetPosition = z.infer<typeof widgetPositionSchema>;

const jsonObject = z.record(z.string(), z.unknown());

export const dashboardSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    is_default: z.boolean(),
    layout: jsonObject,
    created_ts_us: tsUsSchema,
    updated_ts_us: tsUsSchema,
  })
  .meta({ id: 'Dashboard', description: 'A tab of the terminal.' });
export type Dashboard = z.infer<typeof dashboardSchema>;

export const widgetSchema = z
  .object({
    id: z.string(),
    dashboard_id: z.string(),
    type: z.string().describe("Built-in type or '<moduleId>.<widget>'."),
    default_title: z.string(),
    user_title: z.string().nullable(),
    position: widgetPositionSchema,
    pre_collapse_position: widgetPositionSchema.nullable().describe('Frame before the widget was collapsed.'),
    config: jsonObject,
    group_id: z.string().nullable(),
    show_group_selector: z.boolean(),
    is_visible: z.boolean(),
    is_minimized: z.boolean(),
    created_ts_us: tsUsSchema,
    updated_ts_us: tsUsSchema,
  })
  .meta({ id: 'Widget' });
export type Widget = z.infer<typeof widgetSchema>;

export const dashboardWithWidgetsSchema = dashboardSchema
  .extend({ widgets: z.array(widgetSchema) })
  .meta({ id: 'DashboardWithWidgets' });
export type DashboardWithWidgets = z.infer<typeof dashboardWithWidgetsSchema>;

export const groupSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    color: z.string(),
    trading_pair: z.string().nullable(),
    account: z.string().nullable().describe('Central account id the group trades from.'),
    exchange: z.string().nullable(),
    market: z.string().nullable(),
    description: z.string().nullable(),
    created_ts_us: tsUsSchema,
    updated_ts_us: tsUsSchema,
  })
  .meta({ id: 'Group', description: 'Instrument context shared by the widgets bound to it.' });
export type Group = z.infer<typeof groupSchema>;
