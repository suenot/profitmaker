import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { CircleAlert, CircleCheck, Clock, Minus, Plus, RotateCw, TriangleAlert, X } from 'lucide';
import { MAX_DISTANCE_STEPS, type CommandInput, type DistanceStep, type MarginLoan, type MarginMode, type Market, type OrderStatus } from '@profitmaker/types/contract';
import { ASSUMED_TAKER_FEE, clientOrderId, decimalPlaces, formatDecimal, isDecimalDraft, isStep, parseDecimalDraft, roundToStep } from '../../trading/orderMath';
import { outcomeUnknown } from '../../server/unknownOutcome';
import { placeOrder, tradeTarget } from '../../trading/orders';
import { Icon } from '../../ui/Icon';
import { SandboxMark } from '../../ui/SandboxMark';
import { Segmented, Switch, onRadioKeys } from '../../ui/controls';
import { useAccountHandle } from '../account';
import type { WidgetEnv } from '../env';
import { formatGrouped } from '../format';
import { createOrderLeverage } from '../leverage';
import { useMarketHandle } from '../market';
import { KEEPERS, ORDER_TYPES, TIMES_IN_FORCE, readOrderFormConfig, type Keeper, type OrderType, type TimeInForce } from './config';
import { MARGIN_LOAN_LABELS, MARGIN_LOAN_OPTIONS, MARGIN_MODE_LABELS, amountForShare, amountUnit, borrowEstimate, estimate, fmt, fundsOf, livePrice, prepare, priceOf, rulesOf, sideCheck, validate, type Field, type OrderDraft, type Rules, type ShareOf, type Side } from './model';
import { KIND_LABEL, SIGN_IN_NOTE, allowedDays, cancelConditionals, conditionalLabel, conditionalsOf, daysWithoutSignIn, firesUntil, isAttended, needsOwnerSignIn, withoutSignIn, withoutSignInNote } from '../../trading/conditionals';
import { readSteps, stepDrafts, stepsText, withStep, type StepDraft } from '../../trading/steps';
import { protectionPlan, triggerOrder, type LevelUnit, type ProtectionDraft, type ProtectionOrder, type StopMode } from './protection';

/** The protection of an entry as it was sent, with the days it may fire without a sign-in. */
type Guard = ProtectionDraft & { signInDays: number };

/** Statuses with which the exchange answers an order it did not take. */
const NOT_TAKEN: ReadonlySet<OrderStatus> = new Set(['canceled', 'expired', 'rejected']);

/** Percentage buttons of the share control (#536). */
const SHARE_BUTTONS: readonly number[] = [25, 50, 75, 100];

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Outcome {
  ok: boolean;
  title: string;
  detail: string;
}

/**
 * Place Order: a market or limit order for the group's own
 * account and instrument. The trading rules come from `market.info`; the
 * amount and price go out on the exchange's grid and are checked again after
 * rounding. A field shows its error once it was edited, Buy and Sell show every
 * error of the form (parity fix 3). One submit at a time, each with its own
 * idempotency key; the exchange's answer stays on screen.
 */
export default function OrderForm(props: WidgetEnv) {
  const cfg = createMemo(() => readOrderFormConfig(props.widget().config));
  const trade = createMemo(() => tradeTarget(props.group()));
  const target = () => {
    const t = trade();
    return 'target' in t ? t.target : null;
  };
  // The instrument the form trades: the group's, once the group also names an
  // account. The same object while the instrument stays, so a renamed group
  // does not resubscribe.
  const inst = createMemo(() => (target() ? props.instrument() : null));
  const instKey = createMemo(() => {
    const i = inst();
    return i ? JSON.stringify([i.exchange, i.market, i.symbol]) : '';
  });

  const tickerH = useMarketHandle(props.data, inst, 'ticker');
  const live = createMemo(() => livePrice(tickerH()?.ticker() ?? null));

  // ---- trading rules ---------------------------------------------------------

  const [retry, setRetry] = createSignal(0);
  const [loaded, setLoaded] = createSignal<{ key: string; rules: Rules | null; error: string | null } | null>(null);
  createEffect(
    () => [instKey(), retry()] as const,
    ([k]) => {
      if (!k) return;
      const [exchange, market, symbol] = JSON.parse(k) as [string, Market, string];
      let current = true;
      props.bus.query('market.info', { exchange, market, symbol }).then(
        (info) => current && setLoaded({ key: k, rules: rulesOf(info), error: null }),
        (err: unknown) => current && setLoaded({ key: k, rules: null, error: message(err) }),
      );
      return () => {
        current = false;
      };
    },
  );
  const rules = createMemo(() => {
    const l = loaded();
    return l && l.key === instKey() ? l.rules : null;
  });
  const rulesError = () => {
    const l = loaded();
    return l && l.key === instKey() ? l.error : null;
  };

  // Margin mode and loan choice (contracts 1.34.0, 1.35.0, #495, #497): only on `margin`, never saved in widget config.
  const isMargin = createMemo(() => inst()?.market === 'margin');
  const [pickedMarginMode, setPickedMarginMode] = createSignal<MarginMode>('cross');
  const availableMarginModes = createMemo((): readonly MarginMode[] => {
    if (!isMargin()) return [];
    const offered = rules()?.marginModes ?? [];
    return (['cross', 'isolated'] as const).filter((m) => offered.includes(m));
  });
  const marginMode = createMemo((): MarginMode | null => {
    const modes = availableMarginModes();
    if (modes.length === 0) return null;
    return modes.includes(pickedMarginMode()) ? pickedMarginMode() : modes[0]!;
  });

  // On isolated margin, always read the chosen pair's own isolated wallet — never the cross margin wallet (#497).
  const balancesH = useAccountHandle(props.data, () => {
    const t = target();
    if (!t) return null;
    if (t.market === 'margin') {
      const mode = marginMode();
      if (!mode) return null;
      return mode === 'isolated'
        ? { account_id: t.account_id, exchange: t.exchange, market: t.market, type: 'balances' as const, wallet: 'isolated', symbol: t.symbol }
        : { account_id: t.account_id, exchange: t.exchange, market: t.market, type: 'balances' as const, wallet: 'cross' };
    }
    return { account_id: t.account_id, exchange: t.exchange, market: t.market, type: 'balances' as const };
  });
  const funds = createMemo(() => {
    const r = rules();
    return r ? fundsOf(balancesH()?.balances() ?? null, r) : null;
  });
  const priceDecimals = () => {
    const s = rules()?.priceStep;
    return isStep(s) ? Math.min(decimalPlaces(s), 12) : 2;
  };
  const amountDecimals = () => {
    const s = rules()?.amountStep;
    return isStep(s) ? Math.min(decimalPlaces(s), 12) : 8;
  };
  const showPrice = (p: number) => formatGrouped(p, priceDecimals());
  const showAmount = (a: number) => formatGrouped(a, 0, amountDecimals());
  const showMoney = (v: number) => formatGrouped(v, 2, Math.max(2, priceDecimals()));

  // ---- form ------------------------------------------------------------------

  const defaultType = createMemo(() => cfg().defaultType);
  const defaultPostOnly = createMemo(() => cfg().postOnly);
  const defaultReduceOnly = createMemo(() => cfg().reduceOnly);
  const [type, setType] = createSignal<OrderType>(() => defaultType());
  const [postOnly, setPostOnly] = createSignal(() => defaultPostOnly());
  const [reduceOnly, setReduceOnly] = createSignal(() => defaultReduceOnly());
  const defaultTif = createMemo(() => cfg().timeInForce);
  const [tif, setTif] = createSignal<TimeInForce>(() => defaultTif());
  /** The time in force sent: a post only order rests on the book, so it is always GTC. */
  const sentTif = () => (postOnly() ? 'GTC' : tif());
  const pickTif = (v: TimeInForce) => {
    setTif(v);
    // An order that must fill at once cannot also refuse to take.
    if (v !== 'GTC') setPostOnly(false);
  };
  const [amountText, setAmountText] = createSignal('');
  const [priceText, setPriceText] = createSignal('');
  const availableLoanOptions = createMemo(() => {
    if (!isMargin() || !marginMode()) return [];
    const offered = rules()?.marginLoans ?? [];
    return MARGIN_LOAN_OPTIONS.filter((o) => offered.includes(o.id));
  });
  const [loan, setLoan] = createSignal<MarginLoan>('none');
  // Tracks user loan choices, target resets and mode switches so a late order reply cannot overwrite a newer selection.
  let loanRevision = 0;
  const chooseLoan = (next: MarginLoan) => {
    loanRevision += 1;
    setLoan(next);
  };
  const activeLoan = createMemo((): MarginLoan | null => {
    const opts = availableLoanOptions();
    const current = loan();
    return opts.some((o) => o.id === current) ? current : null;
  });
  const marginEntry = createMemo(() => isMargin() && type() !== 'stop');
  const marginUnsupported = createMemo(
    () => isMargin() && !!rules() && (!marginMode() || availableLoanOptions().length === 0),
  );
  // Where each order names its leverage. An order that only reduces a position has none to name.
  const leverage = createOrderLeverage({ env: props, target, terms: () => (rules() ? rules()!.orderLeverage : undefined) });
  const levered = () => !!rules()?.orderLeverage && !reduceOnly();
  const sentLeverage = () => (levered() ? leverage.value() : undefined);
  const draft = createMemo((): OrderDraft => ({ type: type(), amount: parseDecimalDraft(amountText()), price: parseDecimalDraft(priceText()) }));
  // The model sees a stop as a limit at its price: rounded, valued and checked the same way.
  const modelDraft = createMemo((): OrderDraft => (draft().type === 'stop' ? { ...draft(), type: 'limit' } : draft()));

  // Take profit and stop loss of a market order: conditional orders the server keeps (contract 1.8.0).
  const [tpOn, setTpOn] = createSignal(false);
  const [tpUnit, setTpUnit] = createSignal<LevelUnit>('percent');
  const [tpText, setTpText] = createSignal('');
  const [slOn, setSlOn] = createSignal(false);
  const [slMode, setSlMode] = createSignal<StopMode>('fixed');
  const [slUnit, setSlUnit] = createSignal<LevelUnit>('percent');
  const [slText, setSlText] = createSignal('');
  // By time: the distance changes in steps after the fill (contract 1.25.0). The rows start from the steps last sent.
  const canTime = () => props.system.runtime()?.features?.conditional_steps === true;
  const [tpTimed, setTpTimed] = createSignal(false);
  const [slTimed, setSlTimed] = createSignal(false);
  const [tpRows, setTpRows] = createSignal<StepDraft[]>(() => stepDrafts(cfg().tpSteps));
  const [slRows, setSlRows] = createSignal<StepDraft[]>(() => stepDrafts(cfg().slSteps));
  const timed = () => canTime() && ((tpOn() && tpTimed()) || (slOn() && slTimed()));
  const protection = createMemo(
    (): ProtectionDraft => ({
      tp: { on: tpOn(), unit: tpUnit(), value: parseDecimalDraft(tpText()), ...(canTime() && tpTimed() ? { steps: tpRows() } : {}) },
      sl: { on: slOn(), mode: slMode(), unit: slUnit(), value: parseDecimalDraft(slText()), ...(canTime() && slTimed() ? { steps: slRows() } : {}) },
    }),
  );
  const protecting = () => type() === 'market' && (tpOn() || slOn());
  // Who keeps a stop or protection: the exchange where it can (market.info, contract 1.9.0), else the server.
  // A trailing stop and a distance by time are always the server's. The server keeps nothing for an account whose keys its owner confirms.
  const keepOn = (): Keeper => cfg().keepOn;
  const exchangeCan = () => (type() === 'stop' ? !!rules()?.nativeTrigger : !!rules()?.nativeAttached && !(slOn() && slMode() === 'trailing') && !timed());
  const attended = () => isAttended(props.bus.accounts(), target()?.account_id);
  const sandbox = () => props.bus.accounts().some((a) => a.id === target()?.account_id && a.sandbox === true);
  const onExchange = () => exchangeCan() && (attended() || keepOn() === 'exchange');
  /** Why nobody can keep the stop or protection in the form, or null. Said in the form, and checked before anything goes out. */
  const nobodyKeeps = () => {
    if (!rules()) return null;
    if (isMargin() && !onExchange()) {
      if (type() === 'stop') return MARGIN_UNKEPT_NOTE.stop;
      if (protecting()) return MARGIN_UNKEPT_NOTE.protection;
    }
    if (!attended() || exchangeCan()) return null;
    if (type() === 'stop') return ATTENDED_NOTE.stop;
    if (!protecting()) return null;
    if (!rules()!.nativeAttached) return ATTENDED_NOTE.protection;
    return timed() ? ATTENDED_NOTE.timed : ATTENDED_NOTE.trailing;
  };
  /** The account is not in the list yet, so nobody knows whether the server can keep an order for it. */
  const accountUnknown = () => !props.bus.accounts().some((a) => a.id === target()?.account_id) && props.bus.accountsUnavailable()?.length !== 0;
  const needsSignIn = () => needsOwnerSignIn(props.system.runtime()?.features, () => props.bus.accounts(), target()?.account_id);
  /** For how long an order may be set to fire without the sign-in, and the term in force now: 0 where nobody asks or needs it. */
  const signInTerms = createMemo(() => daysWithoutSignIn(props.system.runtime()?.limits?.conditional_without_sign_in_us));
  const signInDays = () => (!onExchange() && needsSignIn() ? allowedDays(signInTerms(), cfg().withoutSignInDays) : 0);
  const signInPart = () => <SignInTerm on={!onExchange() && needsSignIn() && !nobodyKeeps()} terms={signInTerms()} days={signInDays()} onDays={(d) => props.setConfig({ withoutSignInDays: d })} />;
  /** Remembers the steps an entry is sent with, for the next one. */
  const keepSteps = () => {
    const sent = (rows: readonly StepDraft[], saved: DistanceStep[]) => {
      const steps = readSteps(rows);
      return 'error' in steps || stepsText(steps) === stepsText(saved) ? null : steps;
    };
    const { tp, sl } = protection();
    const tpSteps = tp.on && tp.steps ? sent(tp.steps, cfg().tpSteps) : null;
    const slSteps = sl.on && sl.steps ? sent(sl.steps, cfg().slSteps) : null;
    if (tpSteps || slSteps) props.setConfig({ ...(tpSteps ? { tpSteps } : {}), ...(slSteps ? { slSteps } : {}) });
  };
  /** The levels a buy and a sell would get at the live price, for the form to show. */
  const levelsAt = (side: Side) => {
    const r = rules();
    const p = live();
    if (!r || p === null || !protecting()) return null;
    const plan = protectionPlan(side, 1, p, protection(), r, 'preview');
    return 'error' in plan ? null : plan;
  };

  // A field shows its error once it was edited and left; Buy or Sell shows them all.
  const NONE = { amount: false, price: false, leverage: false, all: false };
  const [touched, setTouched] = createSignal(NONE);
  const edited = { amount: false, price: false, leverage: false };
  const leave = (f: Field) => {
    if (edited[f]) setTouched((t) => ({ ...t, [f]: true }));
  };
  const errors = createMemo(() => {
    const r = rules();
    if (!r) return [];
    const list = validate(modelDraft(), r, live());
    const problem = levered() ? leverage.problem() : null;
    if (problem) list.push({ field: 'leverage', message: problem });
    return type() === 'stop' ? list.map((e) => ({ ...e, message: e.message.replace('limit price', 'stop price') })) : list;
  });
  const fieldError = (f: Field) => {
    const t = touched();
    return t.all || t[f] ? errors().find((e) => e.field === f)?.message : undefined;
  };
  const formErrors = () => (touched().all ? errors().filter((e) => e.field === 'form') : []);
  // What stops one side, as the order would go out for it (rounded price, minimum value, funds); only once the form itself is valid.
  const check = (side: Side) => {
    const r = rules();
    const f = funds();
    return r && f && errors().length === 0
      ? sideCheck(side, modelDraft(), r, live(), f, undefined, marginEntry() ? (activeLoan() ?? 'none') : undefined)
      : null;
  };
  const showChecks = () => touched().all || touched().amount;
  const est = createMemo(() => {
    const r = rules();
    const f = funds();
    return r && f ? estimate(modelDraft(), r, live(), f) : null;
  });
  const borrow = createMemo(() => {
    const r = rules();
    const f = funds();
    return marginEntry() && marginMode() && activeLoan() === 'borrow' && r && f ? borrowEstimate(modelDraft(), r, live(), f) : null;
  });

  // ---- percentage of the balance (#536) ---------------------------------------------------
  const [shareOf, setShareOf] = createSignal<ShareOf>('quote');
  const [shareAll, setShareAll] = createSignal(false);
  const [shareText, setShareText] = createSignal('');
  const [shareNote, setShareNote] = createSignal<string | null>(null);
  const shareId = `pm-order-share-${Math.random().toString(36).slice(2, 8)}`;
  const shareCurrency = createMemo(() => {
    const r = rules();
    const f = funds();
    if (!r || !f) return null;
    return shareOf() === 'quote' ? f.quoteCurrency : r.base;
  });
  // The price a quote share is valued at: the limit price typed, else the live one, the way the Max buy row does.
  const sharePrice = () => priceOf(modelDraft(), live()) ?? live();
  const [shareTotals, setShareTotals] = createSignal<{ currency: string; total: number | null; missing: string[]; unknown: string[]; loading: boolean } | null>(null);
  const shareVisible = createMemo(() => {
    const r = rules();
    return !!r && !r.contract;
  });
  createEffect(
    () => {
      if (!shareAll() || !shareVisible()) return null;
      const t = target();
      const cur = shareCurrency();
      if (!t || !cur) return null;
      const f = funds();
      // The funds revision is in the key so the aggregate is re-read whenever the
      // selected account's balances change, never left stale against them.
      return JSON.stringify([instKey(), t.account_id, t.exchange, t.market, marginMode() ?? '', cur, props.bus.accounts().length, f ? [f.quote, f.base] : null]);
    },
    (key) => {
      if (!key) return;
      const t = target();
      const cur = shareCurrency();
      if (!t || !cur) return;
      let current = true;
      const accounts = props.bus.accounts();
      setShareTotals({ currency: cur, total: null, missing: [], unknown: [], loading: true });
      const wallet = t.market === 'margin' && marginMode() === 'isolated' ? { wallet: 'isolated', symbol: t.symbol } : t.market === 'margin' ? { wallet: 'cross' } : {};
      Promise.allSettled(
        accounts.map((a) => props.bus.query('account.balances', { account_id: a.id, exchange: a.exchange, market: t.market, ...wallet })),
      ).then((results) => {
        if (!current) return;
        let total = 0;
        let answered = 0;
        const missing: string[] = [];
        const unknown: string[] = [];
        results.forEach((res, i) => {
          const a = accounts[i]!;
          if (res.status === 'fulfilled') {
            answered += 1;
            // The answer lists non-zero balances only: a currency it leaves out is zero;
            // a row the exchange filled in without a free value is unknown, not zero.
            const row = res.value.balances.find((x) => x.currency === cur);
            if (row && row.free === null) unknown.push(a.label ?? a.id);
            else total += row?.free ?? 0;
          } else {
            missing.push(a.label ?? a.id);
          }
        });
        setShareTotals({ currency: cur, total: answered > 0 ? total : null, missing, unknown, loading: false });
      });
      return () => {
        current = false;
      };
    },
  );
  /** Why the percentage control cannot size right now, or null when it can. */
  const shareBlock = createMemo((): string | null => {
    const r = rules();
    const f = funds();
    if (!r || !f || !shareVisible()) return null;
    if (shareOf() === 'quote') {
      if (f.quote === null) return `The ${f.quoteCurrency} balance is unknown`;
      if (sharePrice() === null) return 'No price yet: the percentage cannot be valued';
    } else if (f.base === null) {
      return `The ${r.base} balance is unknown`;
    }
    if (shareAll()) {
      const t = shareTotals();
      if (!t || t.loading) return 'Reading the accounts’ balances…';
      if (t.unknown.length > 0) return `Did not report a free balance: ${t.unknown.join(', ')}`;
      if (t.total === null) return t.missing.length > 0 ? `Did not answer: ${t.missing.join(', ')}` : 'The accounts did not answer';
    }
    return null;
  });
  const shareMissingNote = createMemo(() => {
    if (!shareAll()) return null;
    const t = shareTotals();
    return t && t.total !== null && t.missing.length > 0 ? `Did not answer: ${t.missing.join(', ')}` : null;
  });
  const pickShare = (share: number) => {
    const r = rules();
    const f = funds();
    if (!r || !f || shareBlock() !== null) return;
    const res = amountForShare({
      share,
      of: shareOf(),
      rules: r,
      price: shareOf() === 'quote' ? sharePrice() : null,
      funds: f,
      total: shareAll() ? shareTotals()?.total ?? null : null,
    });
    if ('error' in res) {
      setShareNote(res.error);
      return;
    }
    setShareNote(res.capped ? 'Capped at what this account has free.' : null);
    fillAmount(res.amount);
  };

  const [notice, setNotice] = createSignal<string | null>(null);
  const [outcome, setOutcome] = createSignal<Outcome | null>(null);
  // A confirmation holds what it will run, for the account and instrument it was asked for.
  const [pending, setPending] = createSignal<{ side: Side; summary: string; key: string; run: () => Promise<void> } | null>(null);
  const [busy, setBusy] = createSignal<Side | null>(null);

  const clearEntry = () => {
    setAmountText('');
    setPriceText('');
    edited.amount = edited.price = edited.leverage = false;
    setTouched(NONE);
  };

  // The instrument changed under a filled form (the group was retargeted from
  // the UI or by an agent): the amount and price were meant for the old one, so
  // they are cleared and the user is told, instead of going out on the new one.
  let shownKey = '';
  createEffect(instKey, (k) => {
    const before = shownKey;
    shownKey = k;
    if (!before || before === k) return;
    const had = amountText() !== '' || priceText() !== '';
    clearEntry();
    setPending(null);
    setOutcome(null);
    setShareNote(null);
    setShareText('');
    setShareTotals(null);
    const symbol = (key: string) => (JSON.parse(key) as string[])[2];
    setNotice(had && k ? `Instrument changed from ${symbol(before)} to ${symbol(k)}. Amount and price were cleared.` : null);
  });
  // A confirmation is for the order as it was when asked: an edit, a switch or another account or instrument withdraws it.
  const targetKey = createMemo(() => {
    const t = target();
    return t ? JSON.stringify([t.account_id, t.exchange, t.market, t.symbol]) : '';
  });
  // Loan choice is never remembered across account, exchange, market or symbol changes.
  let shownTargetKey = '';
  createEffect(targetKey, (k) => {
    const before = shownTargetKey;
    shownTargetKey = k;
    if (!before || before === k) return;
    loanRevision += 1;
    setLoan('none');
    setPickedMarginMode('cross');
    setShareNote(null);
    setShareText('');
    setShareTotals(null);
  });
  // Switching margin mode also resets loan back to 'none' so borrowing never carries over silently.
  let shownMarginMode: MarginMode | null = null;
  createEffect(marginMode, (m) => {
    const before = shownMarginMode;
    shownMarginMode = m;
    if (!before || !m || before === m) return;
    loanRevision += 1;
    setLoan('none');
  });
  createEffect(
    () => [draft(), postOnly(), reduceOnly(), tif(), targetKey(), protection(), sentLeverage(), marginMode(), activeLoan()] as const,
    () => {
      setPending(null);
    },
  );

  const stepAmount = (dir: 1 | -1) => {
    const r = rules();
    if (!r) return;
    const step = isStep(r.amountStep) ? r.amountStep : 10 ** -amountDecimals();
    const now = draft().amount;
    let next: number;
    try {
      next = now === undefined || now <= 0 ? (dir > 0 ? (r.minAmount ?? step) : 0) : roundToStep(Math.max(0, now + dir * step), step, 'nearest');
    } catch {
      return;
    }
    setAmountText(formatDecimal(next));
    edited.amount = true;
    setTouched((t) => ({ ...t, amount: true }));
    setNotice(null);
  };
  const fillAmount = (a: number) => {
    setAmountText(formatDecimal(a));
    edited.amount = true;
    setTouched((t) => ({ ...t, amount: true }));
    setNotice(null);
  };
  // A price picked in the group's Order Book: a limit order at that price.
  createEffect(
    () => {
      const g = props.group();
      return g && g.color !== 'transparent' ? g.id : null;
    },
    (gid) => {
      if (!gid) return;
      return props.picks.on(gid, (p) => {
        // Only a price of the instrument this form trades: no form, or another pair, ignores it.
        if (!instKey() || p.instrument !== instKey()) return;
        const r = rules();
        let at = p.price;
        try {
          if (r && isStep(r.priceStep)) at = roundToStep(p.price, r.priceStep, 'nearest');
        } catch {
          // Keep the price as picked.
        }
        if (type() === 'market') setType('limit');
        setPriceText(formatDecimal(at));
        edited.price = true;
        setTouched((t) => ({ ...t, price: true }));
        setNotice(null);
      });
    },
  );
  const fillLivePrice = () => {
    const p = live();
    const r = rules();
    if (p === null || !r) return;
    let at = p;
    try {
      if (isStep(r.priceStep)) at = roundToStep(p, r.priceStep, 'nearest');
    } catch {
      // Keep the price as the ticker gave it.
    }
    setPriceText(formatDecimal(at));
    edited.price = true;
  };

  // ---- submit ----------------------------------------------------------------

  const trader = { bus: props.bus, data: props.data };
  let lock = false;

  function attempt(side: Side) {
    const t = target();
    const r = rules();
    if (!t || !r || lock || marginUnsupported()) return;
    setTouched({ amount: true, price: true, leverage: true, all: true });
    const d = draft();
    const lev = sentLeverage();
    const withLev = lev === undefined ? '' : `, ${lev}x`;
    if (errors().length > 0 || check(side)?.level === 'block') return;
    // An entry must not go out alone when its protection would be refused after it.
    const unkept = nobodyKeeps() ?? (protecting() && !onExchange() && accountUnknown() ? ACCOUNT_UNKNOWN : null);
    if (unkept) return setOutcome({ ok: false, title: 'Not sent', detail: unkept });
    const p = prepare(side, modelDraft(), r, live());
    if ('error' in p) return setOutcome({ ok: false, title: 'Not sent', detail: p.error.replace('limit price', 'stop price') });
    if (d.type === 'stop') {
      const now = live();
      if (now === null || d.price === undefined) return setOutcome({ ok: false, title: 'Not sent', detail: 'Waiting for a live price to place a stop' });
      // The level as typed decides above or below; triggerOrder rounds it away from the price.
      const order = triggerOrder(side, p.amount, d.price, now, r, reduceOnly());
      if (onExchange()) {
        // The exchange keeps it: a trigger order through orders.place.
        const native: CommandInput<'orders.place'> = {
          ...t,
          side,
          type: 'market',
          amount: p.amount,
          trigger_price: order.trigger_price!,
          trigger_when: order.when!,
          ...(r.contract && reduceOnly() ? { reduce_only: true } : {}),
          ...(lev === undefined ? {} : { leverage: lev }),
          client_order_id: clientOrderId(),
        };
        const nativeSummary = `${side === 'buy' ? 'Buy' : 'Sell'} ${fmt(p.amount)} ${amountUnit(r)} at market when the price ${order.when === 'above' ? 'rises to' : 'falls to'} ${showPrice(order.trigger_price!)} ${r.quote}${withLev}, kept by the exchange`;
        if (cfg().confirm) {
          setOutcome(null);
          return setPending({ side, summary: nativeSummary, key: targetKey(), run: () => send(side, native, nativeSummary) });
        }
        void send(side, native, nativeSummary);
        return;
      }
      const stopInput: CommandInput<'conditional.create'> = { ...t, ...order, ...(lev === undefined ? {} : { leverage: lev }), ...withoutSignIn(signInDays()) };
      const stopSummary = `${side === 'buy' ? 'Buy' : 'Sell'} ${fmt(p.amount)} ${amountUnit(r)} at market when the price ${order.when === 'above' ? 'rises to' : 'falls to'} ${showPrice(order.trigger_price!)} ${r.quote}${withLev}`;
      const run = () => sendStop(stopInput, stopSummary);
      if (cfg().confirm) {
        setOutcome(null);
        return setPending({ side, summary: stopSummary, key: targetKey(), run });
      }
      void run();
      return;
    }
    // Checked before the entry goes out: a take profit on the losing side never reaches the exchange.
    let attached: Pick<CommandInput<'orders.place'>, 'take_profit' | 'stop_loss'> = {};
    if (protecting()) {
      const at = live();
      const plan = at === null ? { error: 'Waiting for a live price to set the take profit and stop loss' } : protectionPlan(side, p.amount, at, protection(), r, 'check');
      if ('error' in plan) return setOutcome({ ok: false, title: 'Not sent', detail: plan.error });
      keepSteps();
      // Kept by the exchange: attached to the entry at the levels the live price gives now.
      if (onExchange()) {
        const level = (kind: string) => plan.orders.find((o) => o.kind === kind)?.trigger_price;
        const tp = level('take_profit');
        const sl = level('stop_loss');
        attached = { ...(tp !== undefined ? { take_profit: { trigger_price: tp } } : {}), ...(sl !== undefined ? { stop_loss: { trigger_price: sl } } : {}) };
      }
    }
    const mMode = marginMode();
    const mLoan = activeLoan();
    if (isMargin() && mMode && !mLoan) {
      return setOutcome({ ok: false, title: 'Not sent', detail: 'Choose a loan option before placing a margin order.' });
    }
    const input: CommandInput<'orders.place'> = {
      ...t,
      side,
      type: d.type,
      amount: p.amount,
      ...(p.price !== undefined ? { price: p.price } : {}),
      ...(d.type === 'limit' && postOnly() ? { post_only: true } : {}),
      ...(d.type === 'limit' && sentTif() !== 'GTC' ? { time_in_force: sentTif() } : {}),
      ...(r.contract && reduceOnly() ? { reduce_only: true } : {}),
      ...(lev === undefined ? {} : { leverage: lev }),
      ...(isMargin() && mMode && mLoan ? { margin_mode: mMode, loan: mLoan } : {}),
      ...attached,
      client_order_id: clientOrderId(),
    };
    const where = p.price !== undefined ? `at ${showPrice(p.price)} ${r.quote}` : 'at market';
    const withMargin = isMargin() && mMode && mLoan ? `, ${MARGIN_MODE_LABELS[mMode].toLowerCase()} margin, ${MARGIN_LOAN_LABELS[mLoan].toLowerCase()}` : '';
    const summary = `${side === 'buy' ? 'Buy' : 'Sell'} ${fmt(p.amount)} ${amountUnit(r)} ${where}${withLev}${withMargin}${input.time_in_force ? `, ${input.time_in_force}` : ''}`;
    const native = input.take_profit !== undefined || input.stop_loss !== undefined;
    const guard: Guard | null = protecting() && !native ? { ...protection(), signInDays: signInDays() } : null;
    const fullSummary = native
      ? `${summary}, with ${[input.take_profit && `a take profit at ${showPrice(input.take_profit.trigger_price)}`, input.stop_loss && `a stop loss at ${showPrice(input.stop_loss.trigger_price)}`].filter(Boolean).join(' and ')} kept by the exchange`
      : guard
        ? `${summary}, with ${[guard.tp.on && `a take profit${byTime(guard.tp.steps)}`, guard.sl.on && `${guard.sl.mode === 'trailing' ? 'a trailing stop' : 'a stop loss'}${byTime(guard.sl.steps)}`].filter(Boolean).join(' and ')}`
        : summary;
    if (cfg().confirm) {
      setOutcome(null);
      return setPending({ side, summary: fullSummary, key: targetKey(), run: () => send(side, input, native ? fullSummary : summary, guard) });
    }
    void send(side, input, native ? fullSummary : summary, guard);
  }

  /** Keeps the take profit and stop loss of a filled entry on the server; says what was set. */
  async function attachProtection(side: Side, amount: number, entry: number | null, guard: Guard, input: CommandInput<'orders.place'>, r: Rules | null): Promise<{ ok: boolean; text: string }> {
    if (!r || entry === null) return { ok: false, text: 'Take profit and stop loss not set: no fill price' };
    const plan = protectionPlan(side, amount, entry, guard, r, `oco-${clientOrderId()}`.slice(0, 40));
    if ('error' in plan) return { ok: false, text: `Take profit and stop loss not set: ${plan.error}` };
    const where = { account_id: input.account_id, exchange: input.exchange, ...(input.market ? { market: input.market } : {}), symbol: input.symbol };
    const done: string[] = [];
    let until = '';
    // Protection comes before its term: refused the permission, the orders are kept on the sign-in alone.
    let days = guard.signInDays;
    let refused = '';
    const keep = async (o: ProtectionOrder) => {
      try {
        return await props.bus.query('conditional.create', { ...where, ...o, ...withoutSignIn(days) });
      } catch (err) {
        if (days === 0 || outcomeUnknown(err)) throw err;
        const kept = await props.bus.query('conditional.create', { ...where, ...o });
        days = 0;
        refused = `. Not after you sign out: ${message(err)}`;
        return kept;
      }
    };
    const describe = (o: ProtectionOrder) =>
      o.steps ? `${KIND_LABEL[o.kind].toLowerCase()} by time (${stepsText(o.steps)})` : o.kind === 'trailing_stop' ? `trailing stop ${o.trail_percent !== undefined ? `${o.trail_percent}%` : showPrice(o.trail_amount!)}` : `${KIND_LABEL[o.kind].toLowerCase()} at ${showPrice(o.trigger_price!)}`;
    for (const o of plan.orders) {
      try {
        until = firesUntil(await keep(o), props.prefs.state.tz);
        done.push(describe(o));
      } catch (err) {
        return { ok: false, text: `${done.length ? `${done.join(' and ')} set; ` : ''}${describe(o)} not ${outcomeUnknown(err) ? 'confirmed' : 'set'}: ${message(err)}` };
      }
    }
    return { ok: true, text: `${done.join(' and ')} kept by the server${until}${refused}` };
  }

  async function sendStop(input: CommandInput<'conditional.create'>, summary: string) {
    if (lock) return;
    lock = true;
    // The entry this stop was made from; a newer one typed while it is in flight stays.
    const entry = [amountText(), priceText()].join('|');
    setBusy(input.side);
    setPending(null);
    setOutcome(null);
    try {
      const until = firesUntil(await props.bus.query('conditional.create', input), props.prefs.state.tz);
      setOutcome({ ok: true, title: 'Stop kept by the server', detail: `${summary}. It fires while the terminal is closed too${until && `,${until}`}.` });
      if ([amountText(), priceText()].join('|') === entry) clearEntry();
    } catch (err) {
      setOutcome({ ok: false, title: outcomeUnknown(err) ? 'Stop not confirmed' : 'Stop not kept', detail: message(err) });
    } finally {
      lock = false;
      setBusy(null);
    }
  }

  async function send(side: Side, input: CommandInput<'orders.place'>, summary: string, guard: Guard | null = null) {
    if (lock) return;
    lock = true;
    // The rules and price of the instrument this entry is for: the group may switch while it is in flight.
    const entryRules = rules();
    const entryLive = live();
    // The entry this order was made from; a newer one typed while it is in flight stays.
    const entry = [amountText(), priceText()].join('|');
    const sentLoanRevision = loanRevision;
    const clearOwnEntry = () => {
      if ([amountText(), priceText()].join('|') === entry) clearEntry();
    };
    setBusy(side);
    setPending(null);
    setOutcome(null);
    try {
      const o = await placeOrder(trader, input);
      if (input.market === 'margin' && loanRevision === sentLoanRevision) setLoan('none');
      // A filled entry gets its take profit and stop loss for what actually filled.
      const guarded = async (base: Outcome): Promise<Outcome> => {
        if (!guard || !(o.filled > 0)) return base;
        const pr = await attachProtection(side, o.filled, o.average ?? o.price ?? entryLive, guard, input, entryRules);
        const text = pr.text.charAt(0).toUpperCase() + pr.text.slice(1);
        return { ok: base.ok && pr.ok, title: pr.ok ? base.title : `${base.title}; protection failed`, detail: `${base.detail} ${text}.` };
      };
      if (NOT_TAKEN.has(o.status) && o.filled > 0) {
        // Part of it traded before the rest was canceled or expired.
        setOutcome(await guarded({ ok: true, title: 'Order partly filled', detail: `${summary}: ${fmt(o.filled)} of ${fmt(o.amount)} filled, the rest ${o.status}. Order ${o.id}.` }));
        clearOwnEntry();
      } else if (NOT_TAKEN.has(o.status)) {
        // A rejection is the exchange's refusal, whatever the order asked for; only a cancellation is explained.
        const canceled = o.status === 'canceled' || o.status === 'expired';
        const why =
          o.status === 'canceled' && input.post_only
            ? ' (a post-only order that would have taken liquidity)'
            : canceled && input.time_in_force === 'IOC'
              ? ' (nothing could be filled at once)'
              : canceled && input.time_in_force === 'FOK'
                ? ' (the whole amount could not be filled at once)'
                : '';
        setOutcome({ ok: false, title: 'Order not taken', detail: `${summary}: the exchange answered ${o.status}${why}. Order ${o.id}.` });
      } else {
        const filled = o.status === 'closed' ? 'filled' : o.filled > 0 ? `open, ${fmt(o.filled)} filled` : 'open';
        setOutcome(await guarded({ ok: true, title: o.status === 'closed' ? 'Order filled' : 'Order placed', detail: `${summary}: ${filled}. Order ${o.id}.` }));
        clearOwnEntry();
      }
    } catch (err) {
      setOutcome({ ok: false, title: outcomeUnknown(err) ? 'Order not confirmed' : 'Order failed', detail: message(err) });
    } finally {
      lock = false;
      setBusy(null);
    }
  }

  // Conditional orders the server keeps for this account and instrument.
  const mine = createMemo(() => conditionalsOf(props.bus.conditionals(), target()));
  async function cancelConditional(id: string) {
    const r = await cancelConditionals(props.bus, [id]);
    if (r.failed.length) setOutcome({ ok: false, title: 'Not canceled', detail: r.failed[0]! });
  }

  // ---- view ------------------------------------------------------------------

  // The group as the React form lists it, so the user sees which part is missing.
  const selection = () => {
    const g = props.group();
    if (!g) return 'No group selected';
    const parts = { account: g.account, exchange: g.exchange, market: g.market, pair: g.trading_pair };
    return Object.entries(parts)
      .map(([k, v]) => `${k}: ${v || 'Not set'}`)
      .join(', ');
  };

  return (
    <Show
      when={inst()}
      fallback={
        <div class="flex h-full flex-col items-center justify-center p-6" data-pm-order-form="blocked">
          <div class="max-w-md text-center">
            <Icon icon={CircleAlert} size={48} class="mx-auto mb-4 text-terminal-muted" />
            <h3 class="mb-2 text-lg font-medium text-terminal-text">No Trading Instrument Selected</h3>
            <p class="mb-4 text-sm text-terminal-muted">Please select an account, exchange, market, and trading pair using the group selector in the widget header.</p>
            <div class="rounded-md bg-terminal-accent/20 p-3 text-xs text-terminal-muted">Current selection: {selection()}</div>
          </div>
        </div>
      }
    >
      {(i) => (
        <div class="flex h-full min-h-0 flex-col gap-3 text-sm" data-pm-order-form="ready">
          <div class="-mx-1 min-h-0 flex-1 space-y-3 overflow-y-auto px-1" data-pm-order-fields="">
          <div class="flex items-center justify-between gap-3 rounded-md bg-terminal-accent/30 px-3 py-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="truncate font-medium text-terminal-text">{i().symbol}</span>
                <Show when={sandbox()}>
                  <SandboxMark />
                </Show>
              </div>
              <div class="truncate text-xs text-terminal-muted">
                {i().exchange} · {i().market}
              </div>
            </div>
            <button
              type="button"
              class="text-right disabled:cursor-default"
              disabled={type() === 'market' || live() === null}
              title={type() === 'market' ? undefined : type() === 'stop' ? 'Use as the stop price' : 'Use as the limit price'}
              onClick={fillLivePrice}
            >
              <div class="text-xs text-terminal-muted">Last price</div>
              <div class="font-mono font-medium tabular-nums text-terminal-text" data-pm-last-price="">
                {live() !== null ? `${showPrice(live()!)} ${rules()?.quote ?? ''}` : '—'}
              </div>
            </button>
          </div>

          <Show when={rulesError()}>
            {(err) => (
              <div class="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400" role="alert">
                <span class="flex-1">Trading rules did not load: {err()}</span>
                <button type="button" class="flex items-center gap-1 text-terminal-text hover:underline" onClick={() => setRetry((n) => n + 1)}>
                  <Icon icon={RotateCw} size={12} /> Retry
                </button>
              </div>
            )}
          </Show>
          <Show when={!rules() && !rulesError()}>
            <div class="rounded-md bg-terminal-accent/20 p-3 text-xs text-terminal-muted">Loading trading rules…</div>
          </Show>
          <Show when={rules() && type() === 'market' && live() === null}>
            <div class="rounded-md bg-terminal-accent/20 p-3 text-xs text-terminal-muted">Waiting for a live price to value a market order…</div>
          </Show>
          <Show when={notice()}>
            {(n) => (
              <div role="status" class="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/15 p-3 text-xs text-amber-500">
                <Icon icon={TriangleAlert} size={14} class="mt-0.5 shrink-0" />
                <span class="flex-1">{n()}</span>
                <button type="button" aria-label="Dismiss" class="text-terminal-muted hover:text-terminal-text" onClick={() => setNotice(null)}>
                  <Icon icon={X} size={14} />
                </button>
              </div>
            )}
          </Show>

          <Segmented label="Order type" value={type()} options={ORDER_TYPES} onChange={setType} />

          <Show when={isMargin() && balancesH()?.error()}>
            {(err) => (
              <div class="rounded-md border border-red-500/30 bg-red-500/10 p-2 text-xs text-red-400" role="alert" data-pm-order-balance-error="">
                {err().message}
              </div>
            )}
          </Show>

          <Show when={isMargin() && rules()}>
            <Show
              when={!marginUnsupported() ? marginMode() : null}
              fallback={
                <div class="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400" role="status" data-pm-order-margin-unsupported="">
                  <Icon icon={TriangleAlert} size={14} class="mt-0.5 shrink-0" />
                  <span>{i().exchange} does not support margin orders.</span>
                </div>
              }
            >
              {(mode) => (
                <div class="space-y-2 rounded-md border border-terminal-border bg-terminal-accent/15 p-2.5 text-xs" data-pm-order-margin="">
                  <div class="flex items-center justify-between gap-2" data-pm-order-margin-mode={mode()}>
                    <span class="text-terminal-muted">Margin mode</span>
                    <Show
                      when={availableMarginModes().length > 1}
                      fallback={
                        <span class="rounded border border-terminal-border bg-terminal-widget px-2 py-0.5 font-medium text-terminal-text">
                          {MARGIN_MODE_LABELS[mode()]}
                        </span>
                      }
                    >
                      <Segmented
                        label="Margin mode"
                        value={mode()}
                        options={availableMarginModes().map((m) => ({ id: m, label: MARGIN_MODE_LABELS[m] }))}
                        onChange={setPickedMarginMode}
                      />
                    </Show>
                  </div>
                  <Show when={marginEntry() && availableLoanOptions().length > 0}>
                    <div class="space-y-1">
                      <div class="text-terminal-muted">Loan</div>
                      <div
                        role="radiogroup"
                        aria-label="Loan"
                        class="flex flex-col gap-1"
                        data-pm-order-loan={activeLoan() ?? ''}
                        onKeyDown={onRadioKeys}
                      >
                        <For each={availableLoanOptions()}>
                          {(opt) => {
                            const selected = () => opt.id === activeLoan();
                            const focusable = () => selected() || (activeLoan() === null && opt.id === availableLoanOptions()[0]?.id);
                            return (
                              <button
                                type="button"
                                role="radio"
                                aria-checked={selected() ? 'true' : 'false'}
                                tabindex={focusable() ? 0 : -1}
                                class={[
                                  'flex items-center gap-2 rounded-ui border px-2.5 py-1.5 text-left text-xs transition-colors',
                                  selected()
                                    ? opt.id === 'borrow'
                                      ? 'border-amber-500/60 bg-amber-500/15 font-medium text-amber-700 dark:text-amber-400'
                                      : 'border-terminal-border bg-terminal-accent font-medium text-terminal-text shadow-sm'
                                    : 'border-transparent bg-terminal-bg/60 text-terminal-muted hover:border-terminal-border hover:text-terminal-text',
                                ]}
                                onClick={() => chooseLoan(opt.id)}
                              >
                                <span
                                  class={[
                                    'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border',
                                    selected()
                                      ? opt.id === 'borrow'
                                        ? 'border-amber-600 dark:border-amber-400'
                                        : 'border-brand'
                                      : 'border-terminal-muted/60',
                                  ]}
                                >
                                  <Show when={selected()}>
                                    <span class={['h-1.5 w-1.5 rounded-full', opt.id === 'borrow' ? 'bg-amber-600 dark:bg-amber-400' : 'bg-brand']} />
                                  </Show>
                                </span>
                                <span>{opt.label}</span>
                              </button>
                            );
                          }}
                        </For>
                      </div>
                      <Show when={activeLoan() === null}>
                        <p class="text-amber-700 dark:text-amber-400" data-pm-order-loan-required="">
                          No loan is not offered on this market; choose a loan option before placing an order.
                        </p>
                      </Show>
                    </div>
                  </Show>
                  <Show when={borrow()}>
                    {(b) => (
                      <div class="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-400" data-pm-order-borrow="">
                        <Show when={b().buy}>
                          {(need) => (
                            <div class="flex items-center gap-1.5 font-medium">
                              <Icon icon={TriangleAlert} size={13} class="shrink-0" />
                              <span>
                                Buy would borrow {b().estimated ? '~' : ''}
                                <span class="font-mono tabular-nums">{showMoney(need().amount)}</span> {need().currency}
                              </span>
                            </div>
                          )}
                        </Show>
                        <Show when={b().sell}>
                          {(need) => (
                            <div class="flex items-center gap-1.5 font-medium">
                              <Icon icon={TriangleAlert} size={13} class="shrink-0" />
                              <span>
                                Sell would borrow <span class="font-mono tabular-nums">{showAmount(need().amount)}</span> {need().currency}
                              </span>
                            </div>
                          )}
                        </Show>
                        <Show when={!b().buy && !b().sell && est()?.value != null && funds()?.quote !== null && funds()?.base !== null}>
                          <div class="text-terminal-muted">Free balance covers this order; nothing would be borrowed.</div>
                        </Show>
                        <Show when={b().estimated}>
                          <div>For a market order, the borrowed amount is an estimate.</div>
                        </Show>
                        <div>Interest runs until the loan is repaid.</div>
                      </div>
                    )}
                  </Show>
                </div>
              )}
            </Show>
          </Show>

          <Show
            when={type() !== 'market'}
            fallback={
              <div class="space-y-1">
                <div class="text-xs text-terminal-muted">Price</div>
                <div class="rounded-md border border-terminal-border bg-terminal-accent/20 px-3 py-2 text-terminal-muted">Market price</div>
              </div>
            }
          >
            <DecimalField
              label={type() === 'stop' ? 'Stop price' : 'Limit price'}
              unit={rules()?.quote}
              text={priceText()}
              placeholder="Enter a price"
              error={fieldError('price')}
              hint={isStep(rules()?.priceStep) ? `Tick ${fmt(rules()!.priceStep)}` : undefined}
              field="price"
              onText={(s) => {
                setPriceText(s);
                edited.price = true;
              }}
              onLeave={() => leave('price')}
            />
          </Show>

          <DecimalField
            label="Amount"
            unit={rules() ? amountUnit(rules()!) : undefined}
            text={amountText()}
            placeholder={rules()?.minAmount ? `Min ${fmt(rules()!.minAmount)}` : '0'}
            error={fieldError('amount')}
            hint={isStep(rules()?.amountStep) ? `Lot ${fmt(rules()!.amountStep)}` : undefined}
            field="amount"
            onText={(s) => {
              setAmountText(s);
              edited.amount = true;
              setNotice(null);
            }}
            onLeave={() => leave('amount')}
            stepper={{ down: () => stepAmount(-1), up: () => stepAmount(1) }}
          />

          <Show when={shareVisible()}>
            <div class="space-y-1.5" data-pm-order-share="">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs text-terminal-muted">Size as % of</span>
                <For each={SHARE_BUTTONS}>
                  {(p) => (
                    <button
                      type="button"
                      aria-label={`Use ${p}% of ${shareCurrency()}`}
                      title={`${p}% of ${shareCurrency()}`}
                      class="rounded border border-terminal-border px-2 py-1 text-xs text-terminal-muted hover:bg-terminal-accent/40 hover:text-terminal-text disabled:opacity-50"
                      disabled={shareBlock() !== null}
                      onClick={() => pickShare(p)}
                    >
                      {p}%
                    </button>
                  )}
                </For>
                <label class="sr-only" for={shareId}>
                  Percentage of {shareCurrency()}
                </label>
                <input
                  id={shareId}
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  class="w-16 rounded border border-terminal-border bg-terminal-accent/30 px-2 py-1 text-xs text-terminal-text outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:opacity-50"
                  placeholder="1–100"
                  aria-label={`Percentage of ${shareCurrency()} to size the amount`}
                  value={shareText()}
                  disabled={shareBlock() !== null}
                  onInput={(e) => {
                    const v = e.currentTarget.value;
                    if (!/^\d{0,3}$/.test(v)) {
                      e.currentTarget.value = shareText();
                      return;
                    }
                    const n = Number.parseInt(v, 10);
                    // Refuse the keystroke that leaves 1–100 rather than size by a valid prefix of it.
                    if (v !== '' && n > 100) {
                      e.currentTarget.value = shareText();
                      setShareNote('Enter a whole percentage from 1 to 100');
                      return;
                    }
                    setShareText(v);
                    if (v !== '' && n >= 1 && n <= 100) pickShare(n);
                  }}
                  onBlur={() => {
                    const n = Number.parseInt(shareText(), 10);
                    if (shareText() === '' || !(n >= 1 && n <= 100)) setShareText('');
                  }}
                />
                <span class="text-xs text-terminal-muted" aria-hidden="true">
                  %
                </span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <Segmented
                  label="Percentage taken of"
                  value={shareOf()}
                  options={[
                    { id: 'quote', label: `${funds()!.quoteCurrency} · buy` },
                    { id: 'base', label: `${rules()!.base} · sell` },
                  ]}
                  onChange={(v) => {
                    setShareOf(v);
                    setShareNote(null);
                  }}
                />
                <Segmented
                  label="Percentage over"
                  value={shareAll() ? 'all' : 'this'}
                  options={[
                    { id: 'this', label: 'This account' },
                    { id: 'all', label: 'All accounts' },
                  ]}
                  onChange={(v) => {
                    setShareAll(v === 'all');
                    setShareNote(null);
                  }}
                />
              </div>
              <Show when={shareBlock()}>
                {(msg) => (
                  <p class="text-xs text-terminal-muted" data-pm-order-share-note="">
                    {msg()}
                  </p>
                )}
              </Show>
              <Show when={shareNote()}>
                {(msg) => (
                  <p class="text-xs text-terminal-muted" data-pm-order-share-note="">
                    {msg()}
                  </p>
                )}
              </Show>
              <Show when={shareMissingNote()}>
                {(msg) => (
                  <p class="text-xs text-terminal-muted" data-pm-order-share-note="">
                    {msg()}
                  </p>
                )}
              </Show>
            </div>
          </Show>

          <Show when={levered()}>
            <DecimalField
              label="Leverage"
              unit="x"
              text={leverage.text()}
              placeholder="Exchange default"
              error={fieldError('leverage')}
              hint={leverage.max() !== null ? `Max ${leverage.max()}x` : undefined}
              field="leverage"
              onText={(s) => {
                leverage.setText(s);
                edited.leverage = true;
              }}
              onLeave={() => {
                leave('leverage');
                leverage.commit();
              }}
            />
          </Show>

          <Show when={type() === 'limit' || rules()?.contract}>
            <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-terminal-text">
              <Show when={type() === 'limit'}>
                <span class="flex items-center gap-2" title="Rest on the book or be canceled, never take">
                  <Switch label="Post only" checked={postOnly()} onChange={setPostOnly} />
                  Post only
                </span>
                <span class="flex items-center gap-1" title={TIMES_IN_FORCE.find((t) => t.id === sentTif())?.hint}>
                  <select
                    aria-label="Time in force"
                    class="rounded border border-terminal-border bg-terminal-widget px-1 py-0.5 text-xs text-terminal-text outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:opacity-50"
                    disabled={postOnly()}
                    onChange={(e) => {
                      const picked = TIMES_IN_FORCE[e.currentTarget.selectedIndex];
                      if (picked) pickTif(picked.id);
                    }}
                  >
                    <For each={TIMES_IN_FORCE}>
                      {(t) => (
                        <option value={t.id} selected={t.id === sentTif()}>
                          {t.label}
                        </option>
                      )}
                    </For>
                  </select>
                </span>
              </Show>
              <Show when={rules()?.contract}>
                <span class="flex items-center gap-2" title="Only reduce an open position">
                  <Switch label="Reduce only" checked={reduceOnly()} onChange={setReduceOnly} />
                  Reduce only
                </span>
              </Show>
            </div>
          </Show>

          <Show when={rules()}>
            {(r) => (
              <Show
                when={type() === 'market'}
                fallback={
                  <Show when={type() === 'stop'}>
                    <div class="space-y-1 text-xs text-terminal-muted" data-pm-order-stop-note="">
                      <KeepOn can={exchangeCan() && !attended()} value={keepOn()} onChange={(k) => props.setConfig({ keepOn: k })} />
                      <p class={nobodyKeeps() ? 'text-terminal-text' : ''}>
                        {nobodyKeeps() ?? (onExchange()
                          ? 'The exchange keeps the stop and places it at market when the price reaches it, also while our server is down.'
                          : 'The server keeps a stop and places it at market when the price reaches it, on any exchange and while the terminal is closed.')}
                      </p>
                      {signInPart()}
                    </div>
                  </Show>
                }
              >
                <div class="space-y-2 rounded-md border border-terminal-border p-2 text-xs" data-pm-order-protection="">
                  <LevelRow
                    label="Take profit"
                    on={tpOn()}
                    onOn={setTpOn}
                    unit={tpUnit()}
                    onUnit={setTpUnit}
                    text={tpText()}
                    onText={setTpText}
                    time={canTime() ? { on: tpTimed(), onOn: setTpTimed, rows: tpRows(), onRows: setTpRows } : undefined}
                    quote={r().quote}
                    at={(side) => levelsAt(side)?.tpPrice ?? null}
                    last={(side) => levelsAt(side)?.tpLast ?? null}
                    show={showPrice}
                  />
                  <LevelRow
                    label={slMode() === 'trailing' ? 'Trailing stop' : 'Stop loss'}
                    on={slOn()}
                    onOn={setSlOn}
                    unit={slUnit()}
                    onUnit={setSlUnit}
                    text={slText()}
                    onText={setSlText}
                    time={canTime() ? { on: slTimed(), onOn: setSlTimed, rows: slRows(), onRows: setSlRows } : undefined}
                    quote={r().quote}
                    at={(side) => levelsAt(side)?.slPrice ?? null}
                    last={(side) => levelsAt(side)?.slLast ?? null}
                    show={showPrice}
                    mode={{ value: slMode(), onChange: setSlMode }}
                    distance={slMode() === 'trailing'}
                  />
                  <Show when={tpOn() || slOn()}>
                    <KeepOn can={exchangeCan() && !attended()} value={keepOn()} onChange={(k) => props.setConfig({ keepOn: k })} why={attended() || !r().nativeAttached ? undefined : timed() && cfg().keepOn === 'exchange' ? 'A distance that changes with time is kept by the server.' : slOn() && slMode() === 'trailing' ? 'A trailing stop is kept by the server.' : undefined} />
                    <Show when={timed()}>
                      <p class="text-terminal-muted" data-pm-order-time-note="">
                        The time counts from the entry. If a step starts and the price is already past its level, the position closes at once.
                      </p>
                    </Show>
                    <p class={nobodyKeeps() ? 'text-terminal-text' : 'text-terminal-muted'}>
                      {nobodyKeeps() ?? (onExchange()
                        ? 'Attached to the order by the exchange at these levels: it fires also while our server is down.'
                        : 'Kept by the server for what fills: it fires on any exchange and while the terminal is closed. The first to fire cancels the other.')}
                    </p>
                    {signInPart()}
                  </Show>
                </div>
              </Show>
            )}
          </Show>

          <Show when={rules()}>
            {(r) => (
              <dl class="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md bg-terminal-accent/10 p-3 text-xs" data-pm-order-estimate="">
                <Row label="Order value" value={est()?.value != null ? `${showMoney(est()!.value!)} ${r().quote}` : '—'} />
                <Row label={`Fee (${fmt(ASSUMED_TAKER_FEE * 100)}% est.)`} value={est()?.fee != null ? `~${showMoney(est()!.fee!)} ${r().quote}` : '—'} />
                <Show when={sentLeverage()}>
                  {(x) => <Row label={`Margin (${x()}x)`} value={est()?.value != null ? `${showMoney(est()!.value! / x())} ${r().quote}` : '—'} />}
                </Show>
                <Row label="Available" value={funds()?.quote != null ? `${showMoney(funds()!.quote!)} ${funds()!.quoteCurrency}` : '—'} />
                <Show when={!r().contract}>
                  <Row label="Holdings" value={funds()?.base != null ? `${showAmount(funds()!.base!)} ${r().base}` : '—'} pick={est()?.maxSell ? () => fillAmount(est()!.maxSell!) : undefined} />
                  <Row label="Max buy" value={est()?.maxBuy != null ? `${showAmount(est()!.maxBuy!)} ${r().base}` : '—'} pick={est()?.maxBuy ? () => fillAmount(est()!.maxBuy!) : undefined} />
                </Show>
                <Show when={funds()?.baseBorrowed === null || funds()?.quoteBorrowed === null || (funds()?.quoteBorrowed ?? 0) > 0 || (funds()?.baseBorrowed ?? 0) > 0}>
                  <Row
                    label="Borrowed"
                    value={
                      funds()?.baseBorrowed === null && funds()?.quoteBorrowed === null
                        ? '—'
                        : [
                            funds()?.baseBorrowed === null
                              ? `— ${r().base}`
                              : typeof funds()?.baseBorrowed === 'number' && funds()!.baseBorrowed! > 0
                                ? `${showAmount(funds()!.baseBorrowed!)} ${r().base}`
                                : '',
                            funds()?.quoteBorrowed === null
                              ? `— ${funds()!.quoteCurrency}`
                              : typeof funds()?.quoteBorrowed === 'number' && funds()!.quoteBorrowed! > 0
                                ? `${showMoney(funds()!.quoteBorrowed!)} ${funds()!.quoteCurrency}`
                                : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')
                    }
                  />
                </Show>
                <Show when={funds()?.baseInterest === null || funds()?.quoteInterest === null || (funds()?.quoteInterest ?? 0) > 0 || (funds()?.baseInterest ?? 0) > 0}>
                  <Row
                    label="Interest"
                    value={
                      funds()?.baseInterest === null && funds()?.quoteInterest === null
                        ? '—'
                        : [
                            funds()?.baseInterest === null
                              ? `— ${r().base}`
                              : typeof funds()?.baseInterest === 'number' && funds()!.baseInterest! > 0
                                ? `${showAmount(funds()!.baseInterest!)} ${r().base}`
                                : '',
                            funds()?.quoteInterest === null
                              ? `— ${funds()!.quoteCurrency}`
                              : typeof funds()?.quoteInterest === 'number' && funds()!.quoteInterest! > 0
                                ? `${showMoney(funds()!.quoteInterest!)} ${funds()!.quoteCurrency}`
                                : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')
                    }
                  />
                </Show>
              </dl>
            )}
          </Show>

          <For each={formErrors()}>{(e) => <p class="text-xs text-red-500">{e.message}</p>}</For>

          <Show when={mine().length > 0}>
            <div class="space-y-1 rounded-md bg-terminal-accent/10 p-2 text-xs" data-pm-conditionals="">
              <div class="text-terminal-muted">Kept by the server</div>
              <For each={mine()}>
                {(o) => (
                  <div class="flex items-center gap-2" data-pm-conditional={o.id}>
                    <span class="min-w-0 flex-1 truncate text-terminal-text" title={conditionalLabel(o, showPrice, fmt)}>
                      {conditionalLabel(o, showPrice, fmt)}
                    </span>
                    <button type="button" aria-label="Cancel" title="Stop watching; nothing is sent" class="text-terminal-muted hover:text-terminal-text" onClick={() => void cancelConditional(o.id)}>
                      <Icon icon={X} size={12} />
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>

          </div>

          <div class="shrink-0 space-y-2">
          <Show when={outcome()}>
            {(o) => (
              <div
                class={['flex items-start gap-2 rounded-md border p-3 text-xs', o().ok ? 'border-green-500/30 bg-green-500/10' : 'border-red-500/30 bg-red-500/10']}
                role={o().ok ? 'status' : 'alert'}
                data-pm-order-outcome={o().ok ? 'ok' : 'failed'}
              >
                <Icon icon={o().ok ? CircleCheck : CircleAlert} size={14} class={`mt-0.5 shrink-0 ${o().ok ? 'text-green-500' : 'text-red-500'}`} />
                <div class="min-w-0 flex-1">
                  <div class={['font-medium', o().ok ? 'text-green-500' : 'text-red-500']}>{o().title}</div>
                  <div class="break-words text-terminal-muted">{o().detail}</div>
                </div>
                <button type="button" aria-label="Dismiss" class="text-terminal-muted hover:text-terminal-text" onClick={() => setOutcome(null)}>
                  <Icon icon={X} size={14} />
                </button>
              </div>
            )}
          </Show>

          <div class="space-y-2">
            <Show
              when={pending()}
              fallback={
                <div class="grid grid-cols-2 gap-3">
                  <For each={['buy', 'sell'] as const}>
                    {(side) => (
                      <div class="space-y-1">
                        <button
                          type="button"
                          class={[
                            'w-full rounded-md py-2.5 font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50',
                            side === 'buy' ? 'bg-terminal-positive' : 'bg-terminal-negative',
                          ]}
                          disabled={!rules() || busy() !== null || marginUnsupported()}
                          data-pm-order-side={side}
                          onClick={() => attempt(side)}
                        >
                          {busy() === side ? 'Placing…' : `${side === 'buy' ? 'Buy' : 'Sell'} ${rules()?.base ?? ''}`}
                        </button>
                        <Show when={showChecks() && check(side)}>
                          {(c) => <p class={['text-xs', c().level === 'block' ? 'text-red-500' : 'text-amber-500']}>{c().message}</p>}
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              }
            >
              {(p) => (
                <div class="space-y-2 rounded-md border border-terminal-border p-3" data-pm-order-confirm="">
                  <div class="text-xs text-terminal-text">{p().summary}?</div>
                  <div class="grid grid-cols-2 gap-3">
                    <button type="button" class="rounded-md border border-terminal-border py-2 text-terminal-text hover:bg-terminal-accent/30" onClick={() => setPending(null)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      class={['rounded-md py-2 font-medium text-white hover:opacity-90', p().side === 'buy' ? 'bg-terminal-positive' : 'bg-terminal-negative']}
                      onClick={() => {
                        const q = pending();
                        if (!q) return;
                        // Sent only to the account and instrument it was asked for.
                        if (targetKey() !== q.key) {
                          setPending(null);
                          return setOutcome({ ok: false, title: 'Not sent', detail: 'The group changed after the question. Check the order and press Buy or Sell again.' });
                        }
                        void q.run();
                      }}
                    >
                      Confirm
                    </button>
                  </div>
                </div>
              )}
            </Show>
          </div>
          </div>
        </div>
      )}
    </Show>
  );
}

/** A line of the estimate; with `pick`, its value is a button that puts it in the amount. */
function Row(props: { label: string; value: string; pick?: (() => void) | undefined }) {
  return (
    <>
      <dt class="text-terminal-muted">{props.label}</dt>
      <dd class="text-right font-mono tabular-nums text-terminal-text">
        <Show when={props.pick} fallback={props.value}>
          {(pick) => (
            <button type="button" class="underline decoration-dotted underline-offset-2 hover:text-brand" title="Use as the amount" onClick={() => pick()()}>
              {props.value}
            </button>
          )}
        </Show>
      </dd>
    </>
  );
}

/**
 * A decimal input that keeps the typed text ("0.", "0,5") and rejects
 * anything that is not a decimal, writing the last good text back.
 */
function DecimalField(props: {
  label: string;
  field: Field;
  text: string;
  unit?: string | undefined;
  placeholder?: string;
  error?: string | undefined;
  hint?: string | undefined;
  onText: (text: string) => void;
  onLeave: () => void;
  stepper?: { down: () => void; up: () => void };
}): JSX.Element {
  const id = `pm-order-${props.field}-${Math.random().toString(36).slice(2, 8)}`;
  return (
    <div class="space-y-1">
      <div class="flex items-baseline justify-between text-xs text-terminal-muted">
        <label for={id}>{props.label}</label>
        <Show when={props.hint}><span>{props.hint}</span></Show>
      </div>
      <div class={['flex items-stretch overflow-hidden rounded-md border bg-terminal-accent/30', props.error ? 'border-red-500' : 'border-terminal-border']}>
        <input
          id={id}
          type="text"
          inputmode="decimal"
          autocomplete="off"
          class="min-w-0 flex-1 bg-transparent px-3 py-2 text-terminal-text outline-none placeholder:text-terminal-muted"
          value={props.text}
          placeholder={props.placeholder}
          aria-invalid={props.error ? 'true' : 'false'}
          data-pm-order-field={props.field}
          onInput={(e) => {
            const v = e.currentTarget.value;
            if (isDecimalDraft(v)) props.onText(v);
            else e.currentTarget.value = props.text;
          }}
          onBlur={() => props.onLeave()}
        />
        <Show when={props.unit}>
          <span class="flex items-center pr-3 text-xs text-terminal-muted">{props.unit}</span>
        </Show>
        <Show when={props.stepper}>
          {(s) => (
            <>
              <button type="button" aria-label={`Less ${props.label.toLowerCase()}`} class="border-l border-terminal-border px-3 text-terminal-muted hover:bg-terminal-accent/40" onClick={() => s().down()}>
                <Icon icon={Minus} size={14} />
              </button>
              <button type="button" aria-label={`More ${props.label.toLowerCase()}`} class="border-l border-terminal-border px-3 text-terminal-muted hover:bg-terminal-accent/40" onClick={() => s().up()}>
                <Icon icon={Plus} size={14} />
              </button>
            </>
          )}
        </Show>
      </div>
      <Show when={props.error}>{(e) => <p class="text-xs text-red-500">{e()}</p>}</Show>
    </div>
  );
}

/** One protective level: a switch, the value as a price or a percent from the entry, and where it lands for a buy and a sell now. */
function LevelRow(props: {
  label: string;
  on: boolean;
  onOn: (on: boolean) => void;
  unit: LevelUnit;
  onUnit: (u: LevelUnit) => void;
  text: string;
  onText: (t: string) => void;
  quote: string;
  at: (side: Side) => number | null;
  show: (p: number) => string;
  mode?: { value: StopMode; onChange: (m: StopMode) => void };
  /** A trailing stop: a value in quote is the distance behind the best price, not a level. */
  distance?: boolean;
  /** Where the last step puts the level, for a distance by time. */
  last: (side: Side) => number | null;
  /** The distance by time in place of the value; left out where the server cannot keep one. */
  time?: { on: boolean; onOn: (on: boolean) => void; rows: readonly StepDraft[]; onRows: (rows: StepDraft[]) => void } | undefined;
}): JSX.Element {
  const unitLabel = () => (props.unit === 'percent' ? '%' : props.quote);
  const landing = (side: Side) => {
    const [first, last] = [props.at(side), props.last(side)];
    return first === null ? '—' : `${props.show(first)}${last === null ? '' : `, later ${props.show(last)}`}`;
  };
  return (
    <div class="space-y-1" data-pm-order-level={props.label}>
      <div class="flex flex-wrap items-center gap-1.5 text-terminal-text">
        <Switch label={props.label} checked={props.on} onChange={props.onOn} />
        <span class="flex-1 whitespace-nowrap">{props.label}</span>
        <Show when={props.on ? props.time : undefined}>
          {(t) => (
            <button
              type="button"
              aria-pressed={t().on ? 'true' : 'false'}
              aria-label={`${props.label} by time`}
              title="A distance that changes with time after the entry"
              class={['flex items-center gap-1 rounded border border-terminal-border px-1.5 py-0.5', t().on ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:text-terminal-text']}
              onClick={() => t().onOn(!t().on)}
            >
              <Icon icon={Clock} size={12} />
              By time
            </button>
          )}
        </Show>
        <Show when={props.mode}>
          {(m) => (
            <div class="flex overflow-hidden rounded border border-terminal-border" role="group" aria-label="Stop kind">
              <For each={['fixed', 'trailing'] as const}>
                {(k) => (
                  <button
                    type="button"
                    aria-pressed={m().value === k ? 'true' : 'false'}
                    class={['px-1.5 py-0.5', m().value === k ? 'bg-terminal-accent text-terminal-text' : 'text-terminal-muted hover:text-terminal-text']}
                    onClick={() => m().onChange(k)}
                  >
                    {k === 'fixed' ? 'Fixed' : 'Trailing'}
                  </button>
                )}
              </For>
            </div>
          )}
        </Show>
      </div>
      <Show when={props.on}>
        <Show when={props.time?.on ? props.time : undefined}>{(t) => <StepRows label={props.label} rows={t().rows} onRows={t().onRows} />}</Show>
        <Show when={!props.time?.on}>
          <div class="flex items-stretch overflow-hidden rounded-md border border-terminal-border bg-terminal-accent/30">
            <input
              type="text"
              inputmode="decimal"
              autocomplete="off"
              aria-label={`${props.label} ${props.unit === 'percent' ? 'percent' : props.distance ? 'distance' : 'price'}`}
              class="min-w-0 flex-1 bg-transparent px-2 py-1.5 text-terminal-text outline-none placeholder:text-terminal-muted"
              placeholder={props.unit === 'percent' ? 'e.g. 2' : props.distance ? 'Distance behind the best price' : 'Price'}
              value={props.text}
              onInput={(e) => {
                const v = e.currentTarget.value;
                if (isDecimalDraft(v)) props.onText(v);
                else e.currentTarget.value = props.text;
              }}
            />
            <button
              type="button"
              title="Switch between a percent from the entry and a price"
              class="border-l border-terminal-border px-2 text-terminal-muted hover:bg-terminal-accent/40"
              onClick={() => {
                props.onUnit(props.unit === 'percent' ? 'price' : 'percent');
                props.onText('');
              }}
            >
              {unitLabel()}
            </button>
          </div>
        </Show>
        <Show when={props.at('buy') !== null || props.at('sell') !== null}>
          <div class={['flex justify-between font-mono text-[11px] text-terminal-muted', { 'flex-col': props.time?.on === true }]}>
            <span>buy now → {landing('buy')}</span>
            <span>sell now → {landing('sell')}</span>
          </div>
        </Show>
      </Show>
    </div>
  );
}

/** The steps of a distance by time: a percent and until when it lasts; the last one lasts until the order ends. */
function StepRows(props: { label: string; rows: readonly StepDraft[]; onRows: (rows: StepDraft[]) => void }): JSX.Element {
  const set = (at: number, patch: Partial<StepDraft>) => props.onRows(props.rows.map((r, i) => (i === at ? { ...r, ...patch } : r)));
  const box = 'rounded-md border border-terminal-border bg-terminal-accent/30 py-1 text-terminal-text outline-none focus-visible:ring-2 focus-visible:ring-brand/50';
  return (
    <div class="space-y-1" data-pm-order-steps={props.rows.length}>
      <For each={props.rows} keyed={false}>
        {(row, i) => (
          <div class="flex items-center gap-1.5 text-terminal-muted">
            <input
              type="text"
              inputmode="decimal"
              autocomplete="off"
              aria-label={`${props.label} step ${i + 1} percent`}
              class={[box, 'w-14 px-2 text-right']}
              value={row().percent}
              onInput={(e) => {
                const v = e.currentTarget.value;
                if (isDecimalDraft(v)) set(i, { percent: v });
                else e.currentTarget.value = row().percent;
              }}
            />
            <span>%</span>
            <Show when={i < props.rows.length - 1} fallback={<span class="flex-1">{props.rows.length > 1 ? 'after that' : 'all the time'}</span>}>
              <span>until</span>
              <input
                type="text"
                autocomplete="off"
                aria-label={`${props.label} step ${i + 1} until`}
                title="Time after the entry: 30s, 5m, 1m 30s, 2h, 1d. A plain number is seconds."
                placeholder="30s"
                class={[box, 'min-w-0 flex-1 px-2']}
                value={row().until}
                onInput={(e) => set(i, { until: e.currentTarget.value })}
              />
            </Show>
            <Show when={props.rows.length > 1}>
              <button type="button" aria-label={`Remove step ${i + 1} of the ${props.label.toLowerCase()}`} class="rounded p-0.5 hover:text-terminal-text" onClick={() => props.onRows(props.rows.filter((_, at) => at !== i))}>
                <Icon icon={X} size={12} />
              </button>
            </Show>
          </div>
        )}
      </For>
      <Show when={props.rows.length < MAX_DISTANCE_STEPS}>
        <button type="button" aria-label={`Add a step to the ${props.label.toLowerCase()}`} class="flex items-center gap-1 text-terminal-muted hover:text-terminal-text" onClick={() => props.onRows(withStep(props.rows))}>
          <Icon icon={Plus} size={12} />
          Add a step
        </button>
      </Show>
    </div>
  );
}

/** " by time (10%, 2% after 30s)" for a summary; nothing for a level that stays. */
function byTime(rows: readonly StepDraft[] | undefined): string {
  const steps = rows && readSteps(rows);
  return steps && !('error' in steps) ? ` by time (${stepsText(steps)})` : '';
}

/** Said for an account whose keys its owner confirms, where the exchange cannot keep the order either. */
const MARGIN_UNKEPT_NOTE = {
  stop: 'Server-held stops are not supported on margin. Use a market or limit order instead.',
  protection: 'Server-held take profit and stop loss are not supported on margin. Turn them off to place a plain margin order.',
};
const ATTENDED_NOTE = {
  stop: "This account's keys need your confirmation, so the server cannot place a stop while you are away, and this exchange does not keep one here. Use another account for the stop.",
  protection:
    "This account's keys need your confirmation, so the server cannot place a take profit or stop loss while you are away, and this exchange does not attach them here. Use another account, or send the order without them.",
  timed: "Only the server can change a distance with time, and this account's keys need your confirmation. Turn off By time, or use another account.",
  trailing: "Only the server can follow the price for a trailing stop, and this account's keys need your confirmation. Choose a fixed stop loss.",
};
const ACCOUNT_UNKNOWN = 'Your exchange accounts have not loaded, so it is not known whether the server can keep a take profit or stop loss for this one. Try again in a moment.';

/**
 * Where the server needs the owner's sign-in to place what it keeps: for how
 * long this order may fire without it (where the server allows that at all),
 * and what the choice means, said before the order is set.
 */
function SignInTerm(props: { on: boolean; terms: readonly number[]; days: number; onDays: (days: number) => void }) {
  const options = createMemo(() => props.terms.map((d) => ({ id: String(d), label: d === 0 ? 'No' : `${d}d` })));
  return (
    <Show when={props.on}>
      <Show when={options().length > 1}>
        <div class="flex items-center gap-2" data-pm-order-without-sign-in={props.days}>
          <span class="whitespace-nowrap text-terminal-muted">Without sign-in</span>
          <div class="flex-1">
            <Segmented label="Without sign-in" value={String(props.days)} options={options()} onChange={(d) => props.onDays(Number(d))} />
          </div>
        </div>
      </Show>
      <p class="text-terminal-text" data-pm-order-sign-in-note="">
        {props.days > 0 ? withoutSignInNote(props.days) : SIGN_IN_NOTE}
      </p>
    </Show>
  );
}

/**
 * Who keeps a stop or protection, where the exchange can keep it too: the
 * server (any exchange, trailing stops, fires after our check) or the exchange
 * (fires while our server is down). Hidden where the exchange cannot.
 */
function KeepOn(props: { can: boolean; value: Keeper; onChange: (k: Keeper) => void; why?: string | undefined }) {
  return (
    <Show when={props.can} fallback={<Show when={props.why}><p class="text-terminal-muted">{props.why}</p></Show>}>
      <div class="flex items-center gap-2" data-pm-order-keeper={props.value}>
        <span class="text-terminal-muted">Kept by</span>
        <div class="flex-1">
          <Segmented label="Kept by" value={props.value} options={KEEPERS} onChange={props.onChange} />
        </div>
      </div>
    </Show>
  );
}
