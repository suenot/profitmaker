// Re-export shim: deals types live in @profitmaker/types, the one source of the
// contract (#103). Kept so existing `types/deals` imports keep resolving.
// Add or change fields in packages/types/src/deals.ts, never here.
export * from '@profitmaker/types';
