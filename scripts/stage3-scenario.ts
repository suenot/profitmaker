// Stage 3 E2E scenario: drive the scalping-dashboard scenario through the
// `profitmaker` CLI (the command catalog, run by the server), asserting each
// step. Open the terminal in a browser pointed at the same server to watch it
// happen live. Run:
//   PROFITMAKER_URL=http://localhost:3001 PROFITMAKER_TOKEN=test-token bun scripts/stage3-scenario.ts [--keep]
import { join } from 'node:path';

const CLI = join(import.meta.dir, '../packages/cli/src/bin.ts');
const KEEP = process.argv.includes('--keep');

let pass = 0, fail = 0;
const check = (c: boolean, m: string) => { if (c) { console.log(`  \x1b[32m✓\x1b[0m ${m}`); pass++; } else { console.log(`  \x1b[31m✗ FAIL\x1b[0m ${m}`); fail++; } };

async function cli(args: string[]): Promise<{ ok: boolean; out: string; json: any }> {
  const proc = Bun.spawn(['bun', CLI, ...args], { env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  let json: any = null;
  try { json = JSON.parse(out); } catch {}
  return { ok: code === 0, out: out || err, json };
}

async function main() {
  console.log('\x1b[1mStage 3 — scalping dashboard via the profitmaker CLI\x1b[0m\n');

  console.log('1. Create dashboard "Scalping BTC"');
  const dash = await cli(['dashboards', 'create', '--title', 'Scalping BTC']);
  check(dash.ok && !!dash.json?.id, `dashboard created (id=${dash.json?.id?.slice(0, 8)})`);
  const dashboardId = dash.json?.id;

  console.log('2. Create group BTC/USDT @ bybit:spot');
  const group = await cli(['groups', 'create', '--name', 'Scalp Group', '--trading-pair', 'BTC/USDT', '--exchange', 'bybit', '--market', 'spot', '--color', '#00BCD4']);
  check(group.ok && group.json?.trading_pair === 'BTC/USDT', `group created (${group.json?.exchange}:${group.json?.trading_pair})`);
  const groupId = group.json?.id;

  console.log('3. Add chart + orderbook + trades, bound to the group');
  const widgets: Record<string, string> = {};
  const defs: Array<[string, any]> = [
    ['chart', { x: 20, y: 80, width: 700, height: 420 }],
    ['orderbook', { x: 740, y: 80, width: 320, height: 420 }],
    ['trades', { x: 1080, y: 80, width: 320, height: 420 }],
  ];
  for (const [type, position] of defs) {
    const w = await cli(['widgets', 'add', '--dashboard-id', dashboardId, '--type', type, '--position', JSON.stringify(position), '--group-id', groupId]);
    check(w.ok && !!w.json?.id && w.json?.group_id === groupId, `${type} added + bound to group`);
    widgets[type] = w.json?.id;
  }

  console.log('4. Read live market data (ticker, candles) — proves the data commands');
  const ticker = await cli(['market', 'ticker', '--exchange', 'bybit', '--symbol', 'BTC/USDT']);
  check(ticker.ok && typeof ticker.json?.last === 'number', `ticker last=${ticker.json?.last}`);
  const candles = await cli(['market', 'candles', '--exchange', 'bybit', '--symbol', 'BTC/USDT', '--timeframe', '5m', '--limit', '10']);
  check(candles.ok && Array.isArray(candles.json?.candles) && candles.json.candles.length > 0, `got ${candles.json?.candles?.length} candles`);

  console.log('5. providers list');
  const provs = await cli(['providers', 'list']);
  const ids: string[] = provs.json?.providers?.map((p: any) => p.id) ?? [];
  check(provs.ok && ids.length > 0, `providers listed (${ids.join(', ')})`);

  console.log('6. set_active_dashboard + set chart timeframe (ui:command; needs a browser)');
  const setActive = await cli(['dashboards', 'set-active', '--dashboard-id', dashboardId]);
  check(setActive.ok || /NO_UI_CLIENT/.test(setActive.out), setActive.ok ? 'active dashboard switched (browser acked)' : 'no browser connected (NO_UI_CLIENT) — expected if headless');
  const tf = await cli(['ui', 'set-widget-settings', '--widget-id', widgets.chart, '--widget-type', 'chart', '--settings', '{"timeframe":"1m"}']);
  check(tf.ok || /NO_UI_CLIENT/.test(tf.out), tf.ok ? 'chart timeframe set live' : 'no browser (NO_UI_CLIENT) — expected if headless');

  console.log('7. Retarget the group to ETH/USDT (every bound widget follows)');
  const retarget = await cli(['groups', 'set-context', '--group-id', groupId, '--trading-pair', 'ETH/USDT']);
  check(retarget.ok && retarget.json?.trading_pair === 'ETH/USDT', 'group → ETH/USDT (chart+orderbook+trades retarget)');

  console.log('8. Move + resize the chart');
  const moved = await cli(['widgets', 'move', '--widget-id', widgets.chart, '--x', '60', '--y', '120']);
  check(moved.ok && moved.json?.position?.x === 60, 'chart moved to x=60');
  const resized = await cli(['widgets', 'resize', '--widget-id', widgets.chart, '--width', '800', '--height', '500']);
  check(resized.ok && resized.json?.position?.width === 800, 'chart resized to 800x500');

  console.log('9. ui get-state (ui:command; needs a browser)');
  const uiState = await cli(['ui', 'get-state']);
  check(uiState.ok || /NO_UI_CLIENT/.test(uiState.out), uiState.ok ? `live UI: active=${uiState.json?.data?.activeDashboardId?.slice(0,8)}, ${uiState.json?.data?.widgets?.length} widgets` : 'no browser (NO_UI_CLIENT) — expected if headless');

  console.log('10. Remove the trades widget');
  const removed = await cli(['widgets', 'remove', '--widget-id', widgets.trades]);
  check(removed.ok && removed.json?.deleted === widgets.trades, 'trades widget removed');

  if (!KEEP) {
    console.log('cleanup (--keep to skip)');
    const delDash = await cli(['dashboards', 'delete', '--dashboard-id', dashboardId, '--confirm']);
    check(delDash.ok && delDash.json?.deleted === dashboardId, 'removed Scalping BTC dashboard (widgets cascade)');
    const delGroup = await cli(['groups', 'delete', '--group-id', groupId]);
    check(delGroup.ok && delGroup.json?.deleted === groupId, 'removed the group');
  } else {
    console.log(`\n(--keep) left dashboard ${dashboardId} + group ${groupId} in place`);
    console.log(`ids: dashboard=${dashboardId} group=${groupId} chart=${widgets.chart} orderbook=${widgets.orderbook}`);
  }

  console.log(`\n\x1b[1m═══ ${pass} passed, ${fail} failed ═══\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
