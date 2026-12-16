// Re-export shim: chart types live in @profitmaker/types, the one source of the
// contract (#103). Kept so existing `types/chart` imports keep resolving.
// Add or change fields in packages/types/src/chart.ts, never here.
export * from '@profitmaker/types';
