import { render } from '@solidjs/web';
import 'virtual:pm-themes.css';
import 'solid-sonner/styles.css';
import './styles.css';
import { App } from './app/App';
import { createDataClient } from './data/client';
import { createEmailSession, EMAIL_SESSION_KEY } from './session/email';
import { createSessions, SESSIONS_KEY } from './session/sessions';
import { createRenewal } from './session/renew';
import { createSso } from './session/sso';
import { apiToken, localPageToken } from './server/credentials';
import { adoptLocalConfig } from './server/localConfig';
import { CLIENT_ID } from './server/http';
import { createStream, streamUrlOf } from './server/stream';
import { initState } from './state';
import { createBus } from './sync/bus';
import { assetFeedKeyOf } from './widgets/assetfeed/key';

// Read the saved state before the first render: the page opens as it was left.
const app = await initState();
// A local server (PROFITMAKER_MODE=local) gives this page its token: before any request uses one.
await adoptLocalConfig();
app.host.flushOnHide();
if (app.legacy?.moved.length) console.info('[persist] moved the state of the old client to IndexedDB', app.legacy);

// Sign-ins are read at once from localStorage, so a reload has its token before any request.
const sessions = createSessions(safeStorage());
// A self-hosted server can also sign people in itself, with an email and a password (#190).
const email = createEmailSession({ storage: safeStorage(), baseUrl: () => app.stores.connection.serverUrl() });
window.addEventListener('storage', (e) => {
  if (e.key === SESSIONS_KEY) sessions.reload();
  if (e.key === EMAIL_SESSION_KEY) email.reload();
});
const sso = createSso(sessions);
const renewal = createRenewal({ sso, sessions, storage: safeStorage() });

// A local install's page token first, but only toward its own server (this loopback origin): it is the owner at this terminal.
// Pointed at another server, the page sends that server's credentials, never the page token.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const atOwnServer = () => {
  if (!LOOPBACK_HOSTS.has(location.hostname)) return false;
  try {
    return new URL(app.stores.connection.serverUrl() || location.origin, location.origin).origin === location.origin;
  } catch {
    return false;
  }
};
const pageToken = () => (atOwnServer() ? localPageToken() : undefined);
const token = () => pageToken() ?? sessions.token() ?? email.token() ?? apiToken();
/** The local identity that holds a token: "page" (a local install's page token), "sso:<session id>", "email:<user id>", "token" (the API token) or null. */
const identityOf = (tok: string | undefined): string | null => {
  if (!tok) return null;
  if (tok === pageToken()) return 'page';
  if (tok === apiToken()) return 'token';
  // Also a token that was just renewed: it is still its user's.
  const s = sessions.holderOf(tok);
  if (s) return `sso:${s.id}`;
  const user = email.holderOf(tok);
  return user ? `email:${user}` : null;
};
const sameUser = (a: string, b: string) => {
  const id = identityOf(a);
  return id !== null && id === identityOf(b);
};
const identity = () => identityOf(token());
const target = { baseUrl: () => app.stores.connection.serverUrl(), token };
const stream = createStream({ url: () => streamUrlOf(target.baseUrl()), token, sameUser });
const bus = createBus({
  stream,
  stores: app.stores,
  backend: app.host.backend,
  target,
  identity: identityOf,
  ownOrigins: () => [CLIENT_ID, stream.connectionId() ?? ''].filter(Boolean),
  notify: (title, message) => app.stores.notifications.add({ type: 'error', title, ...(message ? { message } : {}) }),
});
bus.start();
// The AssetFeed key is kept by the server, per user (#276).
stream.on('authenticated', (m) => assetFeedKeyOf(bus).signedIn(m.user_id));
const data = createDataClient({ stream, target, fetchSettings: () => app.stores.connection.state.fetch });
data.start();

// The cookie's session first, then the stream: it signs in with that token. From then on the token is renewed in time.
// An email session that the server has ended is dropped before the stream would use it.
void Promise.allSettled([sso.bootstrap().then((asked) => void renewal.start(asked)), email.check()]).then(() => stream.start());

const root = document.getElementById('app')!;
// The loading screen of index.html: render() adds to the element, it does not replace.
root.replaceChildren();
render(
  () => <App app={app} stream={stream} sso={sso} sessions={sessions} email={email} renewal={renewal} bus={bus} data={data} token={token} identity={identity} />,
  root,
);

function safeStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
