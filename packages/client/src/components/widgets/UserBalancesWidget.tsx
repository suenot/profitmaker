import React, { useState, useEffect, useMemo, useCallback, useSyncExternalStore } from 'react';
import { Loader2, RefreshCw, Search, TrendingUp, TrendingDown, Wallet, User } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useDataProviderPick, useBalanceMap } from '../../store/dataProviderSelectors';
import { useUserStore, ExchangeAccount } from '../../store/userStore';
import { useUserBalancesWidgetStore } from '../../store/userBalancesWidgetStore';
import { MarketType, WalletType, Balance } from '../../types/dataProviders';
import { Input } from '../ui/input';
import UserBalancesPieChart from './UserBalancesPieChart';
import {
  createListedSpotMarketLoader,
  usdPriceKey,
  usdValueOf,
  useUsdUnitPrices,
  STALE_PRICE_HINT,
  type UsdValue,
} from './userBalancePricing';
import { groupBalancesByAccount, pickAccounts, type AccountSectionHeader, type BalanceListItem } from './userBalancesView';

const EMPTY_ACCOUNTS: ExchangeAccount[] = [];

interface UserBalancesWidgetProps {
  dashboardId?: string;
  widgetId?: string;
}

interface AccountBalance {
  account: ExchangeAccount;
  balances: Balance[];
  isLoading: boolean;
  error: string | null;
  lastUpdate: number | null;
}

interface FailedBalanceAccount {
  label: string;
  exchange: string;
  error: string;
}

// Ephemeral per-widget record of accounts whose balance fetch failed. Lives at
// module scope (not in React state) because the header refresh button and the
// widget body are mounted as separate component trees by the widget framework.
const EMPTY_FAILED_ACCOUNTS: FailedBalanceAccount[] = [];
let failedBalanceAccounts = new Map<string, FailedBalanceAccount[]>();
let failedBalanceAccountsListeners: Array<() => void> = [];

const emitFailedBalanceAccounts = () => {
  failedBalanceAccountsListeners.forEach((listener) => listener());
};

const subscribeFailedBalanceAccounts = (listener: () => void) => {
  failedBalanceAccountsListeners = [...failedBalanceAccountsListeners, listener];
  return () => {
    failedBalanceAccountsListeners = failedBalanceAccountsListeners.filter(
      (item) => item !== listener,
    );
  };
};

const resetFailedBalanceAccounts = (widgetId: string) => {
  if (!failedBalanceAccounts.has(widgetId)) return;
  failedBalanceAccounts = new Map(failedBalanceAccounts);
  failedBalanceAccounts.delete(widgetId);
  emitFailedBalanceAccounts();
};

const recordFailedBalanceAccount = (
  widgetId: string,
  account: ExchangeAccount,
  error: unknown,
) => {
  failedBalanceAccounts = new Map(failedBalanceAccounts);
  const current = failedBalanceAccounts.get(widgetId) ?? [];
  failedBalanceAccounts.set(widgetId, [...current, {
    label: account.label || account.email || account.id.slice(0, 8),
    exchange: account.exchange,
    error: error instanceof Error ? error.message : String(error),
  }]);
  emitFailedBalanceAccounts();
};

const useFailedBalanceAccounts = (widgetId: string): FailedBalanceAccount[] =>
  useSyncExternalStore(
    subscribeFailedBalanceAccounts,
    () => failedBalanceAccounts.get(widgetId) ?? EMPTY_FAILED_ACCOUNTS,
  );

// Header actions component for the widget
export const UserBalancesHeaderActions: React.FC<{ widgetId: string }> = ({ widgetId }) => {
  const { users, activeUserId } = useUserStore();
  const { initializeBalanceData, updateBalance } = useDataProviderPick('initializeBalanceData', 'updateBalance');
  const [isRefreshing, setIsRefreshing] = useState(false);
  
  const activeUser = users.find(u => u.id === activeUserId);
  const selectedAccountId = useUserBalancesWidgetStore((s) => s.getWidget(widgetId).settings.selectedAccountId);
  // Central accounts: keys live server-side, so we no longer gate on
  // acc.key/privateKey (always absent in the browser). Any listed central
  // account (own or shared-with-read) is balance-readable via the accountId flow.
  // Refresh only the accounts this widget shows (#46).
  const accountsWithKeys = pickAccounts(activeUser?.accounts?.filter(acc => !!acc.id) || EMPTY_ACCOUNTS, selectedAccountId);
  const hasValidAccounts = accountsWithKeys.length > 0;

  // Clear balance data for a specific account
  const clearBalanceData = useCallback((accountId: string, walletType: WalletType) => {
    const emptyBalance = {
      timestamp: Date.now(),
      balances: [],
      info: {}
    };
    updateBalance(accountId, emptyBalance, walletType);
  }, [updateBalance]);

  // Use the exact same logic as subscribeToAllAccounts from the main widget but with clear first
  const handleRefresh = useCallback(async () => {
    if (!hasValidAccounts || isRefreshing) return;
    
    setIsRefreshing(true);
    console.log(`🔄 [USER-BALANCES-WIDGET-REFRESH] Starting balance refresh for ${accountsWithKeys.length} accounts`);
    
    try {
      // STEP 1: Clear all balance data first
      console.log(`🗑️ [USER-BALANCES-WIDGET-REFRESH] Clearing existing balance data...`);
      for (const account of accountsWithKeys) {
        clearBalanceData(account.id, 'trading');
        clearBalanceData(account.id, 'funding');
        console.log(`🗑️ [USER-BALANCES-WIDGET-REFRESH] Cleared balances for account ${account.id} (${account.exchange})`);
      }
      
      // Small delay to ensure UI updates with cleared data
      await new Promise(resolve => setTimeout(resolve, 100));
      
      // STEP 2: Fetch fresh balance data
      console.log(`📥 [USER-BALANCES-WIDGET-REFRESH] Fetching fresh balance data...`);
      resetFailedBalanceAccounts(widgetId);
      for (const account of accountsWithKeys) {
        try {
          console.log(`🚀 [USER-BALANCES-WIDGET-REFRESH] Fetching balances for account ${account.id} (${account.exchange}:${account.label || account.email || ''})`);

          // Fetch both trading and funding balances using new architecture - EXACT SAME as subscribeToAllAccounts
          await initializeBalanceData(account.id, 'trading');
          await initializeBalanceData(account.id, 'funding');

          console.log(`✅ [USER-BALANCES-WIDGET-REFRESH] Fetched balances for account ${account.id} (${account.exchange})`);
        } catch (error) {
          console.error(`❌ [USER-BALANCES-WIDGET-REFRESH] Failed to fetch balances for account ${account.id} (${account.exchange}):`, error);
          recordFailedBalanceAccount(widgetId, account, error);
        }
      }
      
      console.log(`✅ [USER-BALANCES-WIDGET-REFRESH] Refresh completed for User Balances`);
    } catch (error) {
      console.error(`❌ [USER-BALANCES-WIDGET-REFRESH] Refresh failed:`, error);
    } finally {
      setIsRefreshing(false);
    }
  }, [hasValidAccounts, isRefreshing, accountsWithKeys, initializeBalanceData, clearBalanceData, widgetId]);

  return (
    <div className="flex items-center gap-1">
      <button
        onClick={handleRefresh}
        className="p-1 rounded-sm hover:bg-terminal-widget/50 transition-colors"
        title={isRefreshing ? "Refreshing..." : "Refresh balances"}
        disabled={!hasValidAccounts || isRefreshing}
      >
        <RefreshCw 
          size={14} 
          className={`text-terminal-muted hover:text-terminal-text transition-colors ${
            isRefreshing ? 'animate-spin' : ''
          }`} 
        />
      </button>
    </div>
  );
};

const UserBalancesWidget: React.FC<UserBalancesWidgetProps> = ({
  dashboardId = 'default',
  widgetId = 'user-balances-widget'
}) => {
  // Store integration
  const {
    subscribe,
    initializeBalanceData,
    getTickerWithRefresh,
    getSymbolsForExchange,
    activeProviderId
  } = useDataProviderPick('subscribe', 'initializeBalanceData', 'getTickerWithRefresh', 'getSymbolsForExchange', 'activeProviderId');

  // User store integration
  const { users, activeUserId } = useUserStore();
  const activeUser = users.find(u => u.id === activeUserId);
  
  // Widget settings integration
  const { getWidget } = useUserBalancesWidgetStore();
  const widgetSettings = getWidget(widgetId).settings;

  // The accounts this widget shows (#46): all, or the one picked in its settings.
  // Balances are fetched and listed for these only.
  const visibleAccounts = useMemo(
    () => pickAccounts(activeUser?.accounts ?? EMPTY_ACCOUNTS, widgetSettings.selectedAccountId),
    [activeUser?.accounts, widgetSettings.selectedAccountId],
  );
  
  // Debug user state
  useEffect(() => {
    console.log(`🔍 [UserBalances] User state:`, {
      usersCount: users.length,
      activeUserId,
      activeUser: activeUser ? {
        id: activeUser.id,
        email: activeUser.email,
        accountsCount: activeUser.accounts.length,
        accounts: activeUser.accounts.map(acc => ({
          id: acc.id,
          exchange: acc.exchange,
          label: acc.label || acc.email,
          access: acc.access_level
        }))
      } : null
    });
  }, [users, activeUserId, activeUser]);

  // Widget state
  const [accountBalances, setAccountBalances] = useState<Map<string, AccountBalance>>(new Map());
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'currency' | 'total' | 'free' | 'used' | 'account' | 'walletType' | 'usdValue' | 'percentage'>('total');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [loadingPrices, setLoadingPrices] = useState<Set<string>>(new Set());
  // Accounts whose balance fetch failed in the latest pass (header refresh or
  // the auto-subscribe sweep) — rendered as an amber strip at the bottom.
  const failedAccounts = useFailedBalanceAccounts(widgetId);

  const getListedSpotMarkets = useMemo(
    () => createListedSpotMarketLoader(getSymbolsForExchange),
    [activeProviderId, getSymbolsForExchange],
  );



  // Balances for all user accounts. useBalanceMap() changes only on balance
  // writes, so this list (and everything memoized on it) is rebuilt when a
  // balance or the account list changes, not on every market tick (#73).
  const balanceMap = useBalanceMap();
  const allBalances = useMemo(() => {
    
    const balances: Array<{
      accountId: string;
      exchange: string;
      email: string;
      walletType: WalletType;
      balances: Balance[];
      timestamp?: number;
    }> = [];
    
    visibleAccounts.forEach(account => {
      // Central accounts have no client-side keys; every listed account is
      // balance-readable server-side via the accountId flow.
      ['trading', 'funding'].forEach(walletType => {
        const exchangeBalances = balanceMap[account.id]?.[walletType as WalletType];

        if (exchangeBalances?.balances && exchangeBalances.balances.length > 0) {
          balances.push({
            accountId: account.id,
            exchange: account.exchange,
            email: account.label || account.email || account.exchange,
            walletType: walletType as WalletType,
            balances: exchangeBalances.balances,
            timestamp: exchangeBalances.timestamp
          });
        }
      });
    });
    
    return balances;
  }, [visibleAccounts, balanceMap]);

  // Debug logging for balance subscription
  useEffect(() => {
    console.log(`💰 [UserBalances-${widgetId}] Balance data updated:`, {
      widgetId,
      activeUserId,
      totalAccounts: activeUser?.accounts?.length || 0,
      balanceGroups: allBalances.length,
      totalBalances: allBalances.reduce((sum, group) => sum + group.balances.length, 0),
      lastUpdates: allBalances.map(group => ({
        accountId: group.accountId,
        exchange: group.exchange,
        walletType: group.walletType,
        balancesCount: group.balances.length,
        timestamp: group.timestamp
      }))
    });
  }, [allBalances, widgetId, activeUserId, activeUser?.accounts]);

  // USD unit prices per (exchange, currency), taken in an effect and re-taken
  // every USD_PRICE_TTL_MS; a balance change reuses the price (#80, #87).
  const pricedAssets = useMemo(
    () => allBalances.flatMap(group => group.balances.map(balance => ({ exchange: group.exchange, currency: balance.currency }))),
    [allBalances],
  );
  const usdPrices = useUsdUnitPrices(pricedAssets, getListedSpotMarkets, getTickerWithRefresh);

  const calculateUsdValue = useCallback(
    (currency: string, amount: number, exchange: string): UsdValue =>
      usdValueOf(currency, amount, usdPrices.get(usdPriceKey(exchange, currency))),
    [usdPrices],
  );

  // Filter and sort balances
  const filteredAndSortedBalances = useMemo(() => {
    // Flatten balances from all accounts
    let flatBalances: (Balance & { 
      accountId: string; 
      exchange: string; 
      email: string; 
      walletType: WalletType;
      timestamp?: number;
      usdRate?: string;
      usdStale?: boolean;
      priceLoading?: boolean;
      percentage?: number;
    })[] = [];
    
    allBalances.forEach(accountBalance => {
      accountBalance.balances.forEach(balance => {
        const usdData = calculateUsdValue(balance.currency, balance.total, accountBalance.exchange);
        
        flatBalances.push({
          ...balance,
          accountId: accountBalance.accountId,
          exchange: accountBalance.exchange,
          email: accountBalance.email,
          walletType: accountBalance.walletType,
          timestamp: accountBalance.timestamp,
          usdValue: usdData.value,
          usdRate: usdData.rate,
          usdStale: usdData.stale,
          priceLoading: usdData.loading
        });
      });
    });

    // Apply search filter
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim();
      flatBalances = flatBalances.filter(balance => 
        balance.currency.toLowerCase().includes(query) ||
        balance.exchange.toLowerCase().includes(query) ||
        balance.email.toLowerCase().includes(query)
      );
    }

    // Filter out zero balances
    flatBalances = flatBalances.filter(balance => balance.total > 0);

    // Apply small amount filtering if enabled
    if (widgetSettings.hideSmallAmounts) {
      flatBalances = flatBalances.filter(balance => 
        balance.usdValue === undefined || balance.usdValue >= widgetSettings.smallAmountThreshold
      );
    }

    // Calculate total USD value for percentage calculation
    const totalUsdValue = flatBalances.reduce((sum, balance) => {
      return sum + (balance.usdValue || 0);
    }, 0);

    // Calculate percentage for each balance
    flatBalances = flatBalances.map(balance => ({
      ...balance,
      percentage: totalUsdValue > 0 && balance.usdValue ? (balance.usdValue / totalUsdValue) * 100 : 0
    }));

    // Apply sorting
    flatBalances.sort((a, b) => {
      let compareResult = 0;
      
      switch (sortBy) {
        case 'currency':
          compareResult = a.currency.localeCompare(b.currency);
          break;
        case 'total':
          compareResult = a.total - b.total;
          break;  
        case 'free':
          compareResult = a.free - b.free;
          break;
        case 'used':
          compareResult = a.used - b.used;
          break;
        case 'account':
          compareResult = a.exchange.localeCompare(b.exchange) ||
                        a.email.localeCompare(b.email);
          break;
        case 'walletType':
          compareResult = a.walletType.localeCompare(b.walletType);
          break;
        case 'usdValue':
          // Values without a market price stay at the end in either direction.
          if (a.usdValue === undefined && b.usdValue === undefined) {
            return 0;
          } else if (a.usdValue === undefined) {
            return 1;
          } else if (b.usdValue === undefined) {
            return -1;
          } else {
            compareResult = a.usdValue - b.usdValue;
          }
          break;
        case 'percentage':
          compareResult = (a.percentage || 0) - (b.percentage || 0);
          break;
        default:
          compareResult = a.total - b.total;
      }
      
      return sortDirection === 'desc' ? -compareResult : compareResult;
    });

    return flatBalances;
  }, [allBalances, searchQuery, sortBy, sortDirection, calculateUsdValue, widgetSettings.hideSmallAmounts, widgetSettings.smallAmountThreshold]);

  // Format currency value
  const formatCurrency = useCallback((value: number, currency: string) => {
    if (value === 0) return '0';
    
    // Show more decimals for small values
    if (value < 0.001) {
      return value.toFixed(8);
    } else if (value < 1) {
      return value.toFixed(6);
    } else if (value < 1000) {
      return value.toFixed(4);  
    } else {
      return value.toFixed(2);
    }
  }, []);

  // Get wallet addresses for additional info
  const getWalletAddresses = useCallback(async (exchange: string) => {
    try {
      // This would call fetchDepositAddresses() if available
      console.log(`🏦 [UserBalances] Fetching wallet addresses for ${exchange}...`);
      // TODO: Implement wallet address fetching
      // const addresses = await exchangeInstance.fetchDepositAddresses();
    } catch (error) {
      console.warn(`⚠️ [UserBalances] Could not fetch wallet addresses for ${exchange}:`, error);
    }
  }, []);

  // Subscribe to balances for all user accounts
  const subscribeToAllAccounts = useCallback(async () => {
    resetFailedBalanceAccounts(widgetId);
    for (const account of visibleAccounts) {
      // Central accounts: no client-side keys; balances resolve server-side via
      // the accountId flow (want:'read'). No client-key gate.
      try {
        console.log(`🚀 [UserBalances] Fetching balances for account ${account.id} (${account.exchange}:${account.label || account.email || ''})`);

        // Fetch both trading and funding balances using new architecture
        await initializeBalanceData(account.id, 'trading');
        await initializeBalanceData(account.id, 'funding');

        console.log(`✅ [UserBalances] Fetched balances for account ${account.id} (${account.exchange})`);
      } catch (error) {
        console.error(`❌ [UserBalances] Failed to fetch balances for account ${account.id} (${account.exchange}):`, error);
        recordFailedBalanceAccount(widgetId, account, error);
      }
    }
  }, [visibleAccounts, initializeBalanceData, widgetId]);



  // Handle sort
  const handleSort = (column: typeof sortBy) => {
    if (sortBy === column) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(column);
      setSortDirection('desc');
    }
  };

  // Auto-fetch balances when user changes
  useEffect(() => {
    if (visibleAccounts.length > 0) {
      subscribeToAllAccounts();
    }
  }, [visibleAccounts, subscribeToAllAccounts]);

  // Central accounts: every listed account (own or shared-with-read) is
  // balance-readable server-side — no client-side key gate.
  const accountsWithKeys = activeUser?.accounts.filter(acc => !!acc.id) || [];
  const hasValidAccounts = accountsWithKeys.length > 0;

  // Calculate total portfolio value for display
  const totalPortfolioValue = useMemo(() => {
    return filteredAndSortedBalances.reduce((sum, balance) => sum + (balance.usdValue || 0), 0);
  }, [filteredAndSortedBalances]);

  // Portfolio Total Component
  const PortfolioTotal = () => {
    if (!widgetSettings.showTotal) return null;
    
    return (
      <div className="p-3 border-t border-terminal-border bg-terminal-background/30">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-terminal-text">Total Portfolio Value</span>
          <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
            ${formatCurrency(totalPortfolioValue, 'USD')}
          </span>
        </div>
        <div className="text-xs text-terminal-muted mt-1">
          {filteredAndSortedBalances.length} assets • {visibleAccounts.length} accounts
        </div>
      </div>
    );
  };

  // Table items: plain rows, or per-account sections with a header each (#46).
  const tableItems = useMemo<BalanceListItem<(typeof filteredAndSortedBalances)[number]>[]>(
    () =>
      widgetSettings.groupByAccount
        ? groupBalancesByAccount(filteredAndSortedBalances)
        : filteredAndSortedBalances.map((row) => ({ kind: 'row' as const, row })),
    [filteredAndSortedBalances, widgetSettings.groupByAccount],
  );

  // Virtualization setup
  const parentRef = React.useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: tableItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => (tableItems[index]?.kind === 'header' ? 32 : 50),
    overscan: 5,
  });

  const renderAccountHeader = (header: AccountSectionHeader, style?: React.CSSProperties) => (
    <div
      key={`account-${header.accountId}`}
      className="flex items-center justify-between gap-2 py-1.5 px-3 text-xs font-medium border-b border-terminal-border bg-terminal-accent/20 text-terminal-text"
      style={style}
    >
      <span className="truncate">
        {header.exchange} • {header.label}
      </span>
      <span className="shrink-0 text-terminal-muted">
        {header.rows} assets •{' '}
        <span className="text-emerald-600 dark:text-emerald-400">${formatCurrency(header.usdTotal, 'USD')}</span>
        {header.unpriced > 0 && ` + ${header.unpriced} unpriced`}
      </span>
    </div>
  );

  const renderBalanceRow = useCallback((balance: Balance & { 
    accountId: string; 
    exchange: string; 
    email: string; 
    walletType: WalletType;
    timestamp?: number;
    usdRate?: string;
    usdStale?: boolean;
    priceLoading?: boolean;
    percentage?: number;
  }, index: number, style?: React.CSSProperties) => (
    <div
      key={`${balance.accountId}-${balance.currency}-${balance.walletType}`}
      className={`flex items-center py-2 px-3 text-sm border-b border-terminal-border/30 hover:bg-terminal-accent/10 ${
        index % 2 === 0 ? 'bg-terminal-background/50' : ''
      }`}
      style={style}
    >
      {/* Account info */}
      <div className="flex flex-col min-w-0 flex-1">
        <span className="font-medium text-terminal-text truncate">
          {balance.currency}
        </span>
        <span className="text-xs text-terminal-muted truncate">
          {balance.exchange} • {balance.email}
        </span>
      </div>

      {/* Wallet Type */}
      <div className="text-center min-w-0 flex-1">
        <div className={`inline-block px-2 py-1 rounded text-xs font-medium ${
          balance.walletType === 'funding' 
            ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200' 
            : 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200'
        }`}>
          {balance.walletType.toUpperCase()}
        </div>
      </div>
      
      {/* Free amount */}
      <div className="text-right min-w-0 flex-1">
        <div className="text-terminal-text truncate">
          {formatCurrency(balance.free, balance.currency)}
        </div>
        <div className="text-xs text-terminal-muted">Free</div>
      </div>
      
      {/* Used amount */}
      <div className="text-right min-w-0 flex-1">
        <div className="text-terminal-text truncate">
          {formatCurrency(balance.used, balance.currency)}
        </div>
        <div className="text-xs text-terminal-muted">Locked</div>
      </div>
      
      {/* Total amount */}
      <div className="text-right min-w-0 flex-1">
        <div className="font-medium text-terminal-text truncate">
          {formatCurrency(balance.total, balance.currency)}
        </div>
        <div className="text-xs text-terminal-muted">Total</div>
      </div>
      
      {/* USD Value */}
      <div className="text-right min-w-0 flex-1">
        <div
          className={`font-medium truncate flex items-center justify-end gap-1 ${
            balance.usdStale ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'
          }`}
          title={balance.usdStale ? STALE_PRICE_HINT : undefined}
        >
          {balance.priceLoading ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : balance.usdValue !== undefined ? (
            `$${formatCurrency(balance.usdValue, 'USD')}`
          ) : (
            '-'
          )}
        </div>
        <div className="text-xs text-terminal-muted">
          {balance.usdRate ? `(${balance.usdRate}${balance.usdStale ? ', stale' : ''})` : 'USD'}
        </div>
      </div>
      
      {/* Percentage */}
      <div className="text-right min-w-0 flex-1">
        <div className="font-medium text-terminal-text truncate">
          {balance.percentage !== undefined && balance.percentage > 0 ? (
            `${balance.percentage.toFixed(2)}%`
          ) : (
            '-'
          )}
        </div>
        <div className="text-xs text-terminal-muted">Share</div>
      </div>
    </div>
  ), [formatCurrency]);

  if (!activeUser) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-4">
        <User className="h-12 w-12 text-terminal-text/80 mb-4" />
        <h3 className="text-lg font-medium text-terminal-text mb-2">No Active User</h3>
        <p className="text-terminal-muted">
          Please select or create a user account to view balances
        </p>
      </div>
    );
  }

  if (!hasValidAccounts) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-4">
        <Wallet className="h-12 w-12 text-terminal-text/80 mb-4" />
        <h3 className="text-lg font-medium text-terminal-text mb-2">No exchange accounts</h3>
        <p className="text-terminal-muted mb-4">
          Add an exchange account (Accounts panel) to view balances
        </p>
        <div className="text-sm text-terminal-muted">
          <p>Current identity: {activeUser.email}</p>
          <p>Accounts: {activeUser.accounts.length}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">

      {/* Search */}
      <div className="p-3 border-b border-terminal-border">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-terminal-text/80" />
          <Input
            type="text"
            placeholder="Search currencies, exchanges, or accounts..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10 bg-terminal-bg border-terminal-border text-terminal-text placeholder-terminal-muted focus:outline-none focus:border-terminal-accent"
          />
        </div>
      </div>

      {/* Table Header - only show for table view */}
      {widgetSettings.displayType === 'table' && (
        <div className="flex items-center py-2 px-3 text-xs font-medium text-terminal-muted border-b border-terminal-border bg-terminal-background/50">
        <button
          onClick={() => handleSort('account')}
          className="flex items-center gap-1 min-w-0 flex-1 hover:text-terminal-text"
        >
          Account
          {sortBy === 'account' && (
            sortDirection === 'asc' ? <TrendingUp className="h-3 w-3 text-terminal-text/80" /> : <TrendingDown className="h-3 w-3 text-terminal-text/80" />
          )}
        </button>
        
        <button 
          onClick={() => handleSort('walletType')}
          className="flex items-center gap-1 justify-center text-center min-w-0 flex-1 hover:text-terminal-text"
        >
          Wallet Type
          {sortBy === 'walletType' && (
            sortDirection === 'asc' ? <TrendingUp className="h-3 w-3 text-terminal-text/80" /> : <TrendingDown className="h-3 w-3 text-terminal-text/80" />
          )}
        </button>
        
        <button 
          onClick={() => handleSort('free')}
          className="flex items-center gap-1 justify-end text-right min-w-0 flex-1 hover:text-terminal-text"
        >
          Free
          {sortBy === 'free' && (
            sortDirection === 'asc' ? <TrendingUp className="h-3 w-3 text-terminal-text/80" /> : <TrendingDown className="h-3 w-3 text-terminal-text/80" />
          )}
        </button>
        
        <button 
          onClick={() => handleSort('used')}
          className="flex items-center gap-1 justify-end text-right min-w-0 flex-1 hover:text-terminal-text"
        >
          Locked
          {sortBy === 'used' && (
            sortDirection === 'asc' ? <TrendingUp className="h-3 w-3 text-terminal-text/80" /> : <TrendingDown className="h-3 w-3 text-terminal-text/80" />
          )}
        </button>
        
        <button 
          onClick={() => handleSort('total')}
          className="flex items-center gap-1 justify-end text-right min-w-0 flex-1 hover:text-terminal-text"
        >
          Total
          {sortBy === 'total' && (
            sortDirection === 'asc' ? <TrendingUp className="h-3 w-3 text-terminal-text/80" /> : <TrendingDown className="h-3 w-3 text-terminal-text/80" />
          )}
        </button>
        
        <button
          onClick={() => handleSort('usdValue')}
          className="flex items-center gap-1 justify-end text-right min-w-0 flex-1 hover:text-terminal-text"
          aria-label="Sort by USD Value"
          aria-sort={sortBy === 'usdValue' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
        >
          USD Value
          {sortBy === 'usdValue' && (
            sortDirection === 'asc' ? <TrendingUp className="h-3 w-3 text-terminal-text/80" /> : <TrendingDown className="h-3 w-3 text-terminal-text/80" />
          )}
        </button>
        
        <button 
          onClick={() => handleSort('percentage')}
          className="flex items-center gap-1 justify-end text-right min-w-0 flex-1 hover:text-terminal-text"
        >
          %
          {sortBy === 'percentage' && (
            sortDirection === 'asc' ? <TrendingUp className="h-3 w-3 text-terminal-text/80" /> : <TrendingDown className="h-3 w-3 text-terminal-text/80" />
          )}
        </button>
      </div>
      )}

      {/* Balance List */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {filteredAndSortedBalances.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-4">
            <Wallet className="h-8 w-8 text-terminal-text/80 mb-2" />
            <p className="text-terminal-muted">
              {searchQuery ? 'No matching balances found' : 'No balances available'}
            </p>
            <p className="text-xs text-terminal-muted mt-1">
              {activeUser.email}
            </p>
          </div>
        ) : widgetSettings.displayType === 'pie' ? (
          // Pie Chart View
          <div className="h-full p-4">
            <UserBalancesPieChart 
              balances={filteredAndSortedBalances}
              formatCurrency={formatCurrency}
            />
          </div>
        ) : tableItems.length > 50 ? (
          // Use virtualization for large table lists
          <div ref={parentRef} className="h-full overflow-auto">
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const item = tableItems[virtualRow.index];
                const style: React.CSSProperties = {
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                };
                return item.kind === 'header'
                  ? renderAccountHeader(item, style)
                  : renderBalanceRow(item.row, virtualRow.index, style);
              })}
            </div>
          </div>
        ) : (
          // Render table normally for smaller lists
          <div className="h-full overflow-auto">
            {tableItems.map((item, index) =>
              item.kind === 'header' ? renderAccountHeader(item) : renderBalanceRow(item.row, index)
            )}
          </div>
        )}
      </div>

      {/* Failed account fetches from the latest balance pass */}
      {failedAccounts.length > 0 && (
        <div className="border-t border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          <div>Failed accounts: {failedAccounts.length}</div>
          <div className="mt-1 flex flex-col gap-0.5">
            {failedAccounts.map((failed, index) => (
              <div key={`${index}-${failed.label}`} className="text-red-400">
                {failed.label} ({failed.exchange}) — {failed.error}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Portfolio Total */}
      <PortfolioTotal />
    </div>
  );
};

export default UserBalancesWidget;
