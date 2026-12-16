// Re-export shim: dashboard types live in @profitmaker/types, the one source of the
// contract (#103). Kept so existing `types/dashboard` imports keep resolving.
// Add or change fields in packages/types/src/dashboard.ts, never here.
export * from '@profitmaker/types';
