import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { COMMAND_NAMES, COMMANDS, describeCommands, isCommandName, toolNameOf, type CommandOutput } from '../src/contract';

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
    expect([...flagged].sort()).toEqual(['account.transfer', 'accounts.remove', 'conditional.create', 'dashboards.delete', 'modules.install', 'orders.cancelAll', 'orders.confirmProposal', 'orders.place']);
    expect(COMMAND_NAMES.filter((n) => COMMANDS[n].access === 'trade')).toEqual(['accounts.create', 'accounts.update', 'accounts.remove', 'accounts.grants', 'accounts.share', 'accounts.revoke', 'orders.place', 'orders.cancel', 'orders.cancelAll', 'orders.confirmProposal', 'conditional.create', 'conditional.cancel', 'account.setLeverage', 'account.transfer']);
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
