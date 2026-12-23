import { MODULE_KEYWORD } from '@profitmaker/module-sdk';

/**
 * Modules the terminal knows without npm. The archive is an asset of a GitHub
 * Release and is pinned by its hash, so a changed file is refused.
 *
 * To release a new version of one: bump it, build, `bun pm pack`, publish the
 * file as the asset of the release `<name>-v<version>` and change the entry
 * here. The test compares the entry with the module in `modules/`.
 */
export interface CatalogModule {
  /** Package name. */
  name: string;
  version: string;
  description: string;
  url: string;
  sha256: string;
}

export const MODULE_CATALOG: readonly CatalogModule[] = [
  {
    name: 'profitmaker-module-listing',
    version: '0.4.0',
    description: 'New exchange listings as they happen, trends for 7 and 30 days, and totals, from ListingAPIs.',
    url: 'https://github.com/suenot/profitmaker/releases/download/listing-v0.4.0/profitmaker-module-listing-0.4.0.tgz',
    sha256: '0f9439bbdbb92a477451ed616eca92cc0386c05afa9acce7509569cdbac36c76',
  },
];

/** One result of the module search. `source` says where an install takes it from. */
export interface ModuleHit {
  name: string;
  version: string;
  description: string;
  keywords: string[];
  source: 'catalog' | 'npm';
}

/** Listed modules that carry every word of the query. An empty query finds them all. */
export function searchCatalog(query: string): ModuleHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return MODULE_CATALOG.filter((m) => {
    const text = `${m.name} ${m.description}`.toLowerCase();
    return words.every((w) => text.includes(w));
  }).map(({ name, version, description }) => ({ name, version, description, keywords: [MODULE_KEYWORD], source: 'catalog' }));
}

/** Listed modules first, then npm. A module in both shows once, with the newer version. */
export function mergeHits(listed: readonly ModuleHit[], npm: readonly ModuleHit[]): ModuleHit[] {
  const newer = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) > 0;
  const onNpm = new Map(npm.map((h) => [h.name, h]));
  const names = new Set(listed.map((h) => h.name));
  return [
    ...listed.map((h) => {
      const other = onNpm.get(h.name);
      return other && newer(other.version, h.version) ? other : h;
    }),
    ...npm.filter((h) => !names.has(h.name)),
  ];
}
