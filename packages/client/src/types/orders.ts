// Re-export shim: orders types live in @profitmaker/types, the one source of the
// contract (#103). Kept so existing `types/orders` imports keep resolving.
// Add or change fields in packages/types/src/orders.ts, never here.
export * from '@profitmaker/types';
