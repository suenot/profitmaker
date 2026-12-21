/**
 * The operator credential of the module lifecycle (install, enable, disable,
 * upgrade, uninstall): the server's MODULES_ADMIN_TOKEN, kept in this browser
 * under the React client's key and sent only with those calls, in the
 * x-modules-admin-token header. Listing and search never send it.
 */
const STORAGE_KEY = 'pm.modules-admin-token';
export const ADMIN_TOKEN_HEADER = 'x-modules-admin-token';

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export const getAdminToken = (): string => storage()?.getItem(STORAGE_KEY) ?? '';

export function setAdminToken(value: string): void {
  const s = storage();
  if (!s) return;
  if (value) s.setItem(STORAGE_KEY, value);
  else s.removeItem(STORAGE_KEY);
}

/** The header for a lifecycle call, when a token is kept. */
export const adminHeaders = (): Record<string, string> => {
  const t = getAdminToken();
  return t ? { [ADMIN_TOKEN_HEADER]: t } : {};
};
