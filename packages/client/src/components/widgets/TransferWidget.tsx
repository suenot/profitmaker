import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowDownUp, Check, Loader2, RefreshCw, User } from 'lucide-react';
import type { TransferAccounts, TransferBalances, TransferResult } from '@profitmaker/types';
import { useDataProviderPick } from '../../store/dataProviderSelectors';
import { useUserStore } from '../../store/userStore';
import { DecimalInput } from './DecimalInput';
import { amountProblem, assetOptions, defaultPair, formatAmount, pickWallet } from './transfer';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';

/**
 * Moves funds between the wallets of one exchange account (#49): spot,
 * funding, futures, margin and so on, as the exchange names them. Every
 * transfer goes through a confirmation dialog; the server checks the wallet
 * names and needs a trade-level grant.
 */

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const selectClass =
  'bg-terminal-accent/30 text-terminal-text rounded px-2 py-1 text-xs border border-terminal-border disabled:opacity-50';

const TransferWidget: React.FC<{ widgetId: string; selectedGroupId?: string }> = () => {
  const { transferAccounts, fetchTransferBalances, transferFunds } = useDataProviderPick(
    'transferAccounts',
    'fetchTransferBalances',
    'transferFunds',
  );
  const { users, activeUserId } = useUserStore();
  const activeUser = users.find(u => u.id === activeUserId);
  const accounts = useMemo(() => activeUser?.accounts?.filter(acc => !!acc.id) || [], [activeUser?.accounts]);

  const [accountId, setAccountId] = useState('');
  const [wallets, setWallets] = useState<TransferAccounts | null>(null);
  const [walletsError, setWalletsError] = useState<string | null>(null);
  const [pair, setPair] = useState({ from: '', to: '' });
  const [balances, setBalances] = useState<{ from: TransferBalances; to: TransferBalances } | null>(null);
  const [balancesError, setBalancesError] = useState<string | null>(null);
  const [loadingBalances, setLoadingBalances] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [code, setCode] = useState('');
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<TransferResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const account = accounts.find(a => a.id === accountId);

  useEffect(() => {
    if (!accounts.some(a => a.id === accountId)) setAccountId(accounts[0]?.id ?? '');
  }, [accounts, accountId]);

  // Wallet list of the exchange behind the chosen account.
  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    setWallets(null);
    setWalletsError(null);
    setBalances(null);
    setResult(null);
    setError(null);
    transferAccounts(accountId)
      .then(list => {
        if (!alive) return;
        setWallets(list);
        setPair(defaultPair(list.accounts));
      })
      .catch(e => {
        if (alive) setWalletsError(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, [accountId, transferAccounts]);

  // Balances of both wallets: the source limits the amount, the target shows
  // where the money lands.
  const { from, to } = pair;
  useEffect(() => {
    if (!accountId || !wallets?.supported || !from || !to) return;
    let alive = true;
    setLoadingBalances(true);
    setBalancesError(null);
    Promise.all([fetchTransferBalances(accountId, from), fetchTransferBalances(accountId, to)])
      .then(([fromBalances, toBalances]) => {
        if (alive) setBalances({ from: fromBalances, to: toBalances });
      })
      .catch(e => {
        if (!alive) return;
        setBalances(null);
        setBalancesError(errorText(e));
      })
      .finally(() => {
        if (alive) setLoadingBalances(false);
      });
    return () => {
      alive = false;
    };
  }, [accountId, wallets, from, to, fetchTransferBalances, reloadKey]);

  const assets = useMemo(() => assetOptions(balances?.from), [balances]);
  const selected = assets.find(a => a.code === code) ?? assets[0];
  const available = selected?.free ?? 0;
  const problem = amountProblem(amount, available);
  const labelOf = (id: string) => wallets?.accounts.find(w => w.id === id)?.label ?? id;

  const choose = (side: 'from' | 'to', id: string) => {
    setPair(current => pickWallet(side, id, current));
    setAmount(undefined);
  };

  const swap = () => {
    setPair(current => ({ from: current.to, to: current.from }));
    setAmount(undefined);
  };

  const submit = async () => {
    if (!selected || amount === undefined || problem) return;
    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const res = await transferFunds(accountId, { code: selected.code, amount, fromAccount: from, toAccount: to });
      setResult(res);
      setAmount(undefined);
      setReloadKey(k => k + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSubmitting(false);
    }
  };

  if (!activeUser) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-4">
        <User className="h-12 w-12 text-terminal-text/80 mb-4" />
        <h3 className="text-lg font-medium text-terminal-text mb-2">Not signed in</h3>
        <p className="text-terminal-muted">Sign in with your MarketMaker account to move funds</p>
      </div>
    );
  }

  if (!accounts.length) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-4">
        <AlertTriangle className="h-10 w-10 text-terminal-text/60 mb-3" />
        <h3 className="text-lg font-medium text-terminal-text mb-2">No exchange accounts</h3>
        <p className="text-terminal-muted">Add an exchange account to move funds between its wallets</p>
      </div>
    );
  }

  const assetCode = selected?.code ?? '';
  const targetBalance = assetCode ? balances?.to[assetCode] ?? 0 : 0;
  const ready = !!wallets?.supported && !!balances;

  return (
    <div className="h-full flex flex-col text-sm gap-3">
      <div className="flex items-center gap-2">
        <select
          aria-label="Exchange account"
          value={accountId}
          onChange={e => setAccountId(e.target.value)}
          disabled={submitting}
          className={`${selectClass} flex-1 min-w-0`}
        >
          {accounts.map(acc => (
            <option key={acc.id} value={acc.id}>
              {acc.label || acc.email || acc.exchange} · {acc.exchange}
            </option>
          ))}
        </select>
        <button
          onClick={() => setReloadKey(k => k + 1)}
          disabled={!ready || loadingBalances || submitting}
          title="Reload balances"
          className="p-1.5 rounded hover:bg-terminal-accent/50 disabled:opacity-50"
        >
          <RefreshCw size={14} className={`text-terminal-muted ${loadingBalances ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {walletsError && (
        <div className="p-2 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-xs">{walletsError}</div>
      )}

      {!wallets && !walletsError && (
        <div className="flex-1 flex items-center justify-center text-terminal-muted text-xs gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading wallets
        </div>
      )}

      {wallets && !wallets.supported && (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-4">
          <AlertTriangle className="h-10 w-10 text-terminal-text/60 mb-3" />
          <h3 className="text-base font-medium text-terminal-text mb-1">Transfers not available</h3>
          <p className="text-terminal-muted text-xs">
            {account?.exchange} does not offer transfers between its wallets through the API
          </p>
        </div>
      )}

      {wallets?.supported && (
        <>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-terminal-muted" htmlFor="transfer-from">From</label>
            <select
              id="transfer-from"
              value={from}
              onChange={e => choose('from', e.target.value)}
              disabled={submitting}
              className={selectClass}
            >
              {wallets.accounts.map(w => (
                <option key={w.id} value={w.id}>{w.label}</option>
              ))}
            </select>
          </div>

          <div className="flex justify-center -my-1">
            <button
              onClick={swap}
              disabled={submitting}
              title="Swap wallets"
              aria-label="Swap wallets"
              className="p-1.5 rounded-full border border-terminal-border hover:bg-terminal-accent/50 disabled:opacity-50"
            >
              <ArrowDownUp size={14} className="text-terminal-muted" />
            </button>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-terminal-muted" htmlFor="transfer-to">To</label>
            <select
              id="transfer-to"
              value={to}
              onChange={e => choose('to', e.target.value)}
              disabled={submitting}
              className={selectClass}
            >
              {wallets.accounts.map(w => (
                <option key={w.id} value={w.id}>{w.label}</option>
              ))}
            </select>
          </div>

          {balancesError && (
            <div className="p-2 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-xs">{balancesError}</div>
          )}

          {!balances && !balancesError && (
            <div className="flex items-center gap-2 text-terminal-muted text-xs">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading balances
            </div>
          )}

          {balances && !assets.length && (
            <div className="text-terminal-muted text-xs">No funds in {labelOf(from)}</div>
          )}

          {balances && assets.length > 0 && (
            <>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Asset"
                  value={assetCode}
                  onChange={e => {
                    setCode(e.target.value);
                    setAmount(undefined);
                  }}
                  disabled={submitting}
                  className={selectClass}
                >
                  {assets.map(a => (
                    <option key={a.code} value={a.code}>{a.code}</option>
                  ))}
                </select>
                <DecimalInput
                  aria-label="Amount"
                  value={amount}
                  onValue={setAmount}
                  disabled={submitting}
                  placeholder="0"
                  className="flex-1 min-w-0 bg-terminal-accent/20 text-terminal-text rounded px-2 py-1 text-xs border border-terminal-border outline-none"
                />
                <button
                  onClick={() => setAmount(available)}
                  disabled={submitting}
                  className="px-2 py-1 rounded bg-terminal-accent/40 text-terminal-text text-xs hover:bg-terminal-accent/60 disabled:opacity-50"
                >
                  Max
                </button>
              </div>
              <div className="flex justify-between text-xs text-terminal-muted">
                <span>Available: {formatAmount(available)} {assetCode}</span>
                <span>In {labelOf(to)}: {formatAmount(targetBalance)} {assetCode}</span>
              </div>
              {amount !== undefined && problem && <div className="text-xs text-red-400">{problem}</div>}

              <button
                onClick={() => setConfirming(true)}
                disabled={!!problem || submitting}
                className="flex items-center justify-center gap-2 px-3 py-1.5 rounded bg-terminal-accent text-terminal-text text-sm hover:bg-terminal-accent/80 disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                Transfer
              </button>
            </>
          )}

          {result && (
            <div className="p-2 rounded bg-green-500/10 border border-green-500/30 text-green-400 text-xs flex items-start gap-2">
              <Check className="h-4 w-4 shrink-0" />
              <span>
                Moved {formatAmount(result.amount)} {result.code} from {labelOf(result.fromAccount)} to {labelOf(result.toAccount)}
                {result.id ? ` · id ${result.id}` : ''}
                {result.status ? ` · ${result.status}` : ''}
              </span>
            </div>
          )}

          {error && <div className="p-2 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-xs">{error}</div>}
        </>
      )}

      <AlertDialog open={confirming} onOpenChange={open => !open && setConfirming(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm transfer</AlertDialogTitle>
            <AlertDialogDescription>
              Move {formatAmount(amount)} {assetCode} from {labelOf(from)} to {labelOf(to)} on{' '}
              {account?.label || account?.email || account?.exchange} ({account?.exchange}).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirming(false);
                void submit();
              }}
            >
              Transfer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default TransferWidget;
