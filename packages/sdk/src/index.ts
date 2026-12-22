export * from './types';
export * from './manifest';
export { TERMINAL_API_VERSION } from './version';

// Re-export the server-provider contract from @profitmaker/types so provider
// modules can import ServerProviderFactory/Instance/etc. straight from the SDK
// (the single dependency a module declares).
export type {
  ServerProviderFactory,
  ServerProviderInstance,
  ServerProviderTrading,
  ServerWatchDataType,
  ProviderRequestConfig,
  ExchangeCapabilities,
} from '@profitmaker/types';
