// Re-export shim: groups types live in @profitmaker/types, the one source of the
// contract (#103). Kept so existing `types/groups` imports keep resolving.
// Add or change fields in packages/types/src/groups.ts, never here.
export * from '@profitmaker/types';
