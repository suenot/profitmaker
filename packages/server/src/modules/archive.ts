import { createHash } from 'node:crypto';

/** A module archive (the .tgz that `bun pm pack` makes) in memory, with what its package.json says. */
export interface ModuleArchive {
  bytes: Uint8Array<ArrayBuffer>;
  sha256: string;
  /** Where it came from, without credentials, query and fragment: every user of the server may read this. */
  sourceUrl: string;
  pkg: Record<string, unknown>;
}

const MAX_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;

function httpsUrl(link: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(link, base);
  } catch {
    throw new Error('the link of a module archive is not a valid URL');
  }
  if (url.protocol !== 'https:') throw new Error('the link of a module archive must start with https://');
  return url;
}

/** Follow redirects by hand, so that no step of the way leaves https. */
async function open(link: string, signal: AbortSignal): Promise<Response> {
  let url = httpsUrl(link);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, { redirect: 'manual', signal });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!next) return res;
    await res.body?.cancel();
    url = httpsUrl(next, url.href);
  }
  throw new Error('the link of the module archive redirects too many times');
}

async function readLimited(res: Response): Promise<Uint8Array<ArrayBuffer>> {
  const tooBig = () => new Error(`the module archive is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw tooBig();
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.byteLength;
    if (size > MAX_BYTES) throw tooBig();
    parts.push(part);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

async function readPackageJson(bytes: Uint8Array<ArrayBuffer>): Promise<Record<string, unknown>> {
  let pkg: unknown = null;
  try {
    const file = (await new Bun.Archive(bytes).files('package/package.json')).get('package/package.json');
    if (file) pkg = JSON.parse(await file.text());
  } catch {
    /* not an archive, or not JSON: the same answer below */
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error('the link does not lead to a module archive: package/package.json is missing (make the archive with `bun pm pack`)');
  }
  return pkg as Record<string, unknown>;
}

/** Download a module archive. Nothing reaches the disk here. With `sha256`, any other content is refused. */
export async function downloadArchive(link: string, sha256?: string): Promise<ModuleArchive> {
  const from = httpsUrl(link);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const res = await open(link, signal);
    if (!res.ok) throw new Error(`${from.host} answered ${res.status} for the module archive`);
    bytes = await readLimited(res);
  } catch (err) {
    if (signal.aborted) throw new Error(`${from.host} did not send the module archive in ${TIMEOUT_MS / 1000} s`);
    throw err;
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== undefined && hash !== sha256) throw new Error('the module archive is not the one this terminal expects (SHA-256 differs)');
  return { bytes, sha256: hash, sourceUrl: from.origin + from.pathname, pkg: await readPackageJson(bytes) };
}
