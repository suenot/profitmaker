import { createEffect, createMemo, createSignal } from 'solid-js';
import type { ExchangeAccount, ProviderInfo } from '@profitmaker/types/contract';
import type { Bus } from '../../sync/bus';
import { accountExchanges, errorText } from './lists';

/**
 * The optional account and the exchange of the Markets and Pairs diagnostics
 * (React: their account and exchange dropdowns). The first account is taken
 * until the user picks; an account brings its exchange; "No account" keeps
 * the exchange and offers every exchange the server serves.
 */
export function createAccountChoice(bus: Bus) {
  const [accountId, setAccountId] = createSignal<string | null>(null);
  const [picked, setPicked] = createSignal(false);
  const [exchange, setExchange] = createSignal<string | null>(null);
  const [server, setServer] = createSignal<readonly string[]>([]);
  const [serverError, setServerError] = createSignal<string | null>(null);
  const fetchExchanges = () =>
    bus.query('market.exchanges', {}).then(
      (r) => {
        setServer(r.exchanges);
        setServerError(null);
      },
      (e: unknown) => {
        setServer([]);
        setServerError(errorText(e));
      },
    );
  void fetchExchanges();

  const accounts = (): readonly ExchangeAccount[] => bus.accounts();
  const account = createMemo(() => (accountId() ? (accounts().find((a) => a.id === accountId()) ?? null) : null));
  const exchanges = createMemo(() => (accountId() ? accountExchanges(accounts()) : [...server()]));

  createEffect(
    () => ({ list: accounts(), id: accountId(), picked: picked(), ex: exchange() }),
    ({ list, id, picked, ex }) => {
      if (!picked && !id && list[0]) setAccountId(list[0].id);
      else if (id && !ex) {
        const a = list.find((x) => x.id === id);
        if (a) setExchange(a.exchange);
      }
    },
  );

  return {
    accounts,
    accountId,
    account,
    exchange,
    exchanges,
    pickAccount(a: ExchangeAccount | null) {
      setPicked(true);
      setAccountId(a?.id ?? null);
      if (a) setExchange(a.exchange);
    },
    pickExchange: (ex: string) => setExchange(ex),
    /** Why the server's exchange list could not be read; null when it was. */
    exchangesError: serverError,
    reloadExchanges: () => void fetchExchanges(),
  };
}

export type AccountChoice = ReturnType<typeof createAccountChoice>;

/** The server's providers, with the load state and a retry. */
export function createProviderList(bus: Bus) {
  const [list, setList] = createSignal<readonly ProviderInfo[] | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  let ticket = 0;
  const fetchList = () => {
    const t = ++ticket;
    bus
      .query('providers.list', {})
      .then(
        (r) => {
          if (t === ticket) setList(r.providers);
        },
        (e: unknown) => {
          if (t !== ticket) return;
          setList(null);
          setError(errorText(e));
        },
      )
      .finally(() => {
        if (t === ticket) setLoading(false);
      });
  };
  fetchList();
  const reload = () => {
    setLoading(true);
    setError(null);
    fetchList();
  };
  return { list, loading, error, reload };
}
