import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { COMMAND_NAMES, COMMANDS, describeCommands, isCommandName, isToolCommand, toolNameOf, type CommandOutput, type CommandSpec } from '../src/contract';

describe('command catalog', () => {
  test('every key is the name of its command, unique as an MCP tool name too', () => {
    for (const name of COMMAND_NAMES) expect(COMMANDS[name].name).toBe(name);
    const tools = COMMAND_NAMES.map(toolNameOf);
    expect(new Set(tools).size).toBe(tools.length);
    for (const t of tools) expect(t).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
  });

  test('inputs and outputs are objects (MCP structured content needs objects)', () => {
    for (const name of COMMAND_NAMES) {
      expect(COMMANDS[name].input).toBeInstanceOf(z.ZodObject);
      expect(COMMANDS[name].output).toBeInstanceOf(z.ZodObject);
    }
  });

  test('tool names', () => {
    expect(toolNameOf('widgets.listTypes')).toBe('widgets_list_types');
    expect(toolNameOf('dashboards.setActive')).toBe('dashboards_set_active');
    expect(toolNameOf('market.ticker')).toBe('market_ticker');
  });

  test('defaults and refusals of inputs', () => {
    expect(COMMANDS['market.footprint'].input.parse({ exchange: 'binance', symbol: 'BTC/USDT' })).toMatchObject({ market: 'spot', timeframe: '1m', limit: 12 });
    expect(COMMANDS['market.footprint'].input.safeParse({ exchange: 'binance', symbol: 'BTC/USDT', limit: 61 }).success).toBe(false);
    expect(COMMANDS['market.ticker'].input.parse({ exchange: 'binance', symbol: 'BTC/USDT' })).toEqual({
      exchange: 'binance',
      market: 'spot',
      symbol: 'BTC/USDT',
    });
    expect(COMMANDS['dashboards.delete'].input.safeParse({ dashboard_id: 'd', confirm: false }).success).toBe(false);
    expect(COMMANDS['widgets.resize'].input.safeParse({ widget_id: 'w', width: 0, height: 10 }).success).toBe(false);
  });

  test('destructive and operator flags, access levels', () => {
    const flagged = COMMAND_NAMES.filter((n) => COMMANDS[n].destructive === true);
    expect([...flagged].sort()).toEqual(['account.transfer', 'accounts.remove', 'assetfeed.removeKey', 'conditional.create', 'dashboards.delete', 'modules.install', 'orders.cancelAll', 'orders.confirmProposal', 'orders.place']);
    expect(COMMAND_NAMES.filter((n) => COMMANDS[n].access === 'trade')).toEqual(['accounts.create', 'accounts.update', 'accounts.remove', 'accounts.grants', 'accounts.share', 'accounts.revoke', 'orders.place', 'orders.cancel', 'orders.cancelAll', 'orders.confirmProposal', 'conditional.create', 'conditional.cancel', 'account.setLeverage', 'account.transfer']);
  });

  test('commands that take a secret are for the terminal page alone', () => {
    const pageOnly = COMMAND_NAMES.filter((n) => (COMMANDS[n] as CommandSpec).pageOnly === true);
    expect(pageOnly).toEqual(['assetfeed.setKey', 'assetfeed.removeKey']);
    expect(pageOnly.some(isToolCommand)).toBe(false);
    expect(isToolCommand('assetfeed.mentions')).toBe(true);
    expect(isToolCommand('orders.place')).toBe(false);
    expect(describeCommands().filter((c) => c.page_only).map((c) => c.name)).toEqual(pageOnly);
  });

  test('an AssetFeed key is trimmed, and refused when it cannot be one', () => {
    const { input } = COMMANDS['assetfeed.setKey'];
    expect(input.parse({ api_key: ' af-key-123 ' })).toEqual({ api_key: 'af-key-123', if_none: false });
    for (const api_key of ['', 'short', 'with a space in it', 'line\nbreak-key', 'ключ-ключ-ключ', 'k'.repeat(513)]) {
      const r = input.safeParse({ api_key });
      expect(r.success).toBe(false);
      if (api_key) expect(JSON.stringify(r.error?.issues)).not.toContain(api_key);
    }
    expect(COMMANDS['assetfeed.mentions'].input.parse({ coin: 'BTC' })).toEqual({ coin: 'BTC', days: 30, fresh: false });
    expect(COMMANDS['assetfeed.mentions'].input.safeParse({ coin: 'BTC/USDT' }).success).toBe(false);
    expect(COMMANDS['assetfeed.mentions'].input.safeParse({ coin: 'BTC', days: 31 }).success).toBe(false);
  });

  test('an order: a limit one needs a price, a market one does not', () => {
    const base = { account_id: 'a1', exchange: 'binance', symbol: 'BTC/USDT', side: 'buy', amount: 0.01 };
    expect(COMMANDS['orders.place'].input.safeParse({ ...base, type: 'limit' }).success).toBe(false);
    expect(COMMANDS['orders.place'].input.parse({ ...base, type: 'limit', price: 100 })).toMatchObject({ market: 'spot', price: 100 });
    expect(COMMANDS['orders.place'].input.safeParse({ ...base, type: 'market' }).success).toBe(true);
    expect(COMMANDS['orders.place'].input.safeParse({ ...base, type: 'market', amount: 0 }).success).toBe(false);
    expect(COMMANDS['orders.place'].input.parse({ ...base, type: 'limit', price: 100, time_in_force: 'IOC' })).toMatchObject({ time_in_force: 'IOC' });
    expect(COMMANDS['orders.place'].input.safeParse({ ...base, type: 'limit', price: 100, time_in_force: 'DAY' }).success).toBe(false);
    expect(COMMANDS['account.setLeverage'].input.parse({ account_id: 'a1', exchange: 'binance', symbols: ['BTC/USDT:USDT'], leverage: 'max' })).toMatchObject({ market: 'futures', leverage: 'max' });
    expect(COMMANDS['account.setLeverage'].input.safeParse({ account_id: 'a1', exchange: 'binance', symbols: [], leverage: 5 }).success).toBe(false);
    expect(COMMANDS['account.setLeverage'].input.safeParse({ account_id: 'a1', exchange: 'binance', symbols: ['X/Y'], leverage: 0.5 }).success).toBe(false);
    expect(COMMANDS['account.transfer'].input.safeParse({ account_id: 'a1', exchange: 'binance', currency: 'USDT', amount: 0, from: 'spot', to: 'funding' }).success).toBe(false);
    expect(COMMANDS['account.ledger'].input.parse({ account_id: 'a1', exchange: 'binance', wallet: 'funding', limit: 50 })).toEqual({ account_id: 'a1', exchange: 'binance', wallet: 'funding', limit: 50 });
    expect(isCommandName('widgets.move')).toBe(true);
    expect(isCommandName('toString')).toBe(false);
  });

  test('describeCommands gives JSON Schemas', () => {
    const d = describeCommands();
    expect(d).toHaveLength(COMMAND_NAMES.length);
    const ticker = d.find((c) => c.name === 'market.ticker')!;
    expect(ticker.input).toMatchObject({ type: 'object', required: ['exchange', 'symbol'] });
  });

  test('output types follow the schemas', () => {
    const out: CommandOutput<'dashboards.list'> = { dashboards: [] };
    expect(out.dashboards).toEqual([]);
  });
});

describe('conditional.create with steps', () => {
  const base = { account_id: 'a', exchange: 'binance', symbol: 'BTC/USDT', side: 'sell', amount: 1, kind: 'stop_loss' };
  const steps = [{ after_us: 0, percent: 10 }, { after_us: 30_000_000, percent: 2 }, { after_us: 60_000_000, percent: 0.5 }];
  const problem = (over: Record<string, unknown>) => COMMANDS['conditional.create'].input.safeParse({ ...base, entry_price: 100, steps, ...over }).error?.issues[0]?.message;

  test('takes a stop loss, a take profit and a trailing stop', () => {
    expect(problem({})).toBeUndefined();
    expect(problem({ kind: 'take_profit', side: 'buy' })).toBeUndefined();
    expect(problem({ kind: 'trailing_stop', entry_price: undefined })).toBeUndefined();
  });

  test('refuses steps that say nothing clear', () => {
    expect(problem({ steps: steps.slice(1) })).toMatch(/after_us 0/);
    expect(problem({ steps: [steps[0], steps[2], steps[1]] })).toMatch(/later than/);
    expect(problem({ steps: [] })).toBeDefined();
    expect(problem({ entry_price: undefined })).toMatch(/entry_price/);
    expect(problem({ trigger_price: 90, when: 'below' })).toMatch(/take the place/);
    expect(problem({ kind: 'trigger' })).toMatch(/no entry/);
    expect(problem({ kind: 'trailing_stop', steps: [{ after_us: 0, percent: 60 }] })).toMatch(/50%/);
    expect(problem({ steps: [{ after_us: 0, percent: 100 }] })).toMatch(/under 100%/);
    expect(problem({ order_type: 'limit', limit_price: 90 })).toMatch(/market/);
  });
});
