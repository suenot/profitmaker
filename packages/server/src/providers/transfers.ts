import type { TransferAccount, TransferAccounts, TransferBalances, TransferRequest, TransferResult } from '@profitmaker/types';

/**
 * Funds transfer between the wallets of one exchange (#49), on top of ccxt.
 *
 * ccxt names wallets in `options.accountsByType`: key = the name transfer()
 * takes, value = the exchange's own wallet id. Several keys often point at the
 * same wallet (binance 'main' and 'spot', okx 'spot'/'swap'/'margin' are all
 * the one trading account), so the list is folded by value and each wallet is
 * shown once, under the most familiar of its names.
 */

/** Which alias names a wallet when several keys share it. Earlier wins. */
const KEY_PREFERENCE = [
  'trading', 'unified', 'spot', 'funding', 'linear', 'inverse', 'contract',
  'swap', 'delivery', 'future', 'futures', 'cross', 'cross_margin', 'margin',
  'isolated', 'option', 'options',
];

const LABELS: Record<string, string> = {
  spot: 'Spot',
  main: 'Spot',
  funding: 'Funding',
  fund: 'Funding',
  trading: 'Trading',
  trade: 'Trading',
  unified: 'Unified trading',
  uta: 'Unified trading',
  linear: 'USD-margined futures',
  inverse: 'Coin-margined futures',
  contract: 'Derivatives',
  swap: 'Perpetual futures',
  future: 'Futures',
  futures: 'Futures',
  delivery: 'Dated futures',
  margin: 'Margin',
  cross: 'Cross margin',
  cross_margin: 'Cross margin',
  isolated: 'Isolated margin',
  option: 'Options',
  options: 'Options',
  investment: 'Earn',
  usdc_swap: 'USDC perpetuals',
  p2p: 'P2P',
  mining: 'Mining',
  hf: 'High-frequency trading',
  marginV2: 'Margin (v2)',
};

function rank(key: string): number {
  const i = KEY_PREFERENCE.indexOf(key);
  return i === -1 ? KEY_PREFERENCE.length : i;
}

export function labelOf(key: string): string {
  return LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1).replace(/[_-]+/g, ' ');
}

interface TransferCapable {
  id?: string;
  has?: Record<string, unknown>;
  options?: { accountsByType?: Record<string, unknown>; createOrder?: { accountId?: string } };
}

/** Sub-account configured on a CEX.IO instance (`options.createOrder.accountId`, #454). */
function cexSubAccount(ex: TransferCapable): string | undefined {
  if (ex.id !== 'cex') return undefined;
  const name = ex.options?.createOrder?.accountId;
  return typeof name === 'string' && name.trim() ? name.trim() : undefined;
}

/**
 * fetchBalance() params on a CEX.IO instance with a sub-account: orders spend the
 * sub-account, so it is the wallet of the account, and `funding` is the main one
 * (#454). ccxt alone reads the main wallet for both. Null leaves the call as it is.
 */
export function cexBalanceParams(ex: TransferCapable, wallet?: unknown): { method: string; account: string } | null {
  const sub = cexSubAccount(ex);
  if (!sub) return null;
  return { method: 'privatePostGetMyAccountStatusV3', account: wallet === 'funding' ? '' : sub };
}

/** Wallets funds can move between, one entry per real exchange wallet. */
export function listTransferAccounts(ex: TransferCapable): TransferAccounts {
  const sub = cexSubAccount(ex);
  if (sub) {
    return {
      supported: !!ex.has?.transfer,
      accounts: [
        { id: 'main', label: 'Main' },
        { id: 'subaccount', label: sub },
      ],
    };
  }
  const byType = ex.options?.accountsByType ?? {};
  const groups = new Map<string, string>(); // wallet value -> chosen key
  const order: string[] = [];
  for (const key of Object.keys(byType)) {
    const value = JSON.stringify(byType[key]);
    const chosen = groups.get(value);
    if (chosen === undefined) {
      groups.set(value, key);
      order.push(value);
    } else if (rank(key) < rank(chosen)) {
      groups.set(value, key);
    }
  }
  const keys = order.map(v => groups.get(v)!).sort((a, b) => rank(a) - rank(b));
  const accounts: TransferAccount[] = keys.map(id => ({ id, label: labelOf(id) }));
  // Two aliases can still land on one label ('future' and 'futures' on
  // different wallets): tell them apart by the key itself.
  const seen = new Map<string, number>();
  accounts.forEach(a => seen.set(a.label, (seen.get(a.label) ?? 0) + 1));
  for (const a of accounts) if ((seen.get(a.label) ?? 0) > 1) a.label = `${a.label} (${a.id})`;
  return { supported: !!ex.has?.transfer && accounts.length >= 2, accounts };
}

/**
 * fetchBalance() params that read one wallet. ccxt's own vocabulary for the
 * balance call differs from accountsByType in a few places (binance wants
 * swap + subType for the futures wallets, margin + marginMode for margin).
 */
export function balanceParamsFor(account: string): Record<string, string> {
  switch (account) {
    case 'linear': return { type: 'swap', subType: 'linear' };
    case 'inverse': return { type: 'swap', subType: 'inverse' };
    case 'cross':
    case 'cross_margin': return { type: 'margin', marginMode: 'cross' };
    case 'isolated': return { type: 'margin', marginMode: 'isolated' };
    case 'main': return { type: 'spot' };
    case 'fund': return { type: 'funding' };
    default: return { type: account };
  }
}

/** Free amounts above zero in one wallet. */
export async function readTransferBalances(
  ex: TransferCapable & { fetchBalance(params?: Record<string, unknown>): Promise<unknown> },
  account: string,
): Promise<TransferBalances> {
  const sub = cexSubAccount(ex);
  const params = sub
    ? { method: 'privatePostGetMyAccountStatusV3', account: account === 'main' ? '' : account === 'subaccount' ? sub : account }
    : balanceParamsFor(account);
  const balance = (await ex.fetchBalance(params)) as { free?: Record<string, unknown> } | undefined;
  const out: TransferBalances = {};
  for (const [code, value] of Object.entries(balance?.free ?? {})) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) out[code] = n;
  }
  return out;
}

/** Problem with a transfer request, or null when it can go to the exchange. */
export function validateTransfer(request: TransferRequest, accounts: TransferAccounts): string | null {
  if (!accounts.supported) return 'This exchange does not support transfers between its accounts';
  if (!request.code.trim()) return 'Currency is required';
  if (!Number.isFinite(request.amount) || request.amount <= 0) return 'Amount must be greater than zero';
  if (request.fromAccount === request.toAccount) return 'Source and target accounts must differ';
  const ids = new Set(accounts.accounts.map(a => a.id));
  if (!ids.has(request.fromAccount)) return `Unknown account: ${request.fromAccount}`;
  if (!ids.has(request.toAccount)) return `Unknown account: ${request.toAccount}`;
  return null;
}

/** The exchange answer in the shared shape; times in microseconds. */
export function toTransferResult(raw: unknown, request: TransferRequest): TransferResult {
  const r = (raw ?? {}) as { id?: unknown; status?: unknown; currency?: unknown; amount?: unknown; timestamp?: unknown };
  const amount = Number(r.amount);
  const ts = Number(r.timestamp);
  return {
    id: r.id != null && r.id !== '' ? String(r.id) : undefined,
    status: typeof r.status === 'string' ? r.status : undefined,
    code: typeof r.currency === 'string' && r.currency ? r.currency : request.code,
    amount: Number.isFinite(amount) && amount > 0 ? amount : request.amount,
    fromAccount: request.fromAccount,
    toAccount: request.toAccount,
    timestampUs: Number.isFinite(ts) && ts > 0 ? Math.round(ts * 1000) : undefined,
  };
}

export async function runTransfer(
  ex: TransferCapable & { transfer(code: string, amount: number, from: string, to: string, params?: Record<string, unknown>): Promise<unknown> },
  request: TransferRequest,
): Promise<TransferResult> {
  const sub = cexSubAccount(ex);
  const wallet = (id: string) => (sub ? (id === 'main' ? '' : id === 'subaccount' ? sub : id) : id);
  const raw = await ex.transfer(request.code, request.amount, wallet(request.fromAccount), wallet(request.toAccount));
  return toTransferResult(raw, request);
}
