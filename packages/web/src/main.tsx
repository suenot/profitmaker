import { createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import './styles.css';
import { App, type RuntimeStatus } from './app/App';
import { createSessions, SESSIONS_KEY } from './session/sessions';
import { createSso } from './session/sso';
import { apiToken } from './server/credentials';
import { ApiError, CLIENT_ID } from './server/http';
import { loadRuntime, needsReload } from './server/runtime';
import { createStream, streamUrlOf } from './server/stream';
import { initState } from './state';
import { createBus } from './sync/bus';
import { createDataClient } from './data/client';

// Read the saved state before the first render: the page opens as it was left.
const app = await initState();
app.host.flushOnHide();
if (app.legacy?.moved.length) console.info('[persist] moved the React client state to IndexedDB', app.legacy);

// Sign-ins are read at once from localStorage, so a reload has its token before any request.
const sessions = createSessions(safeStorage());
window.addEventListener('storage', (e) => {
  if (e.key === SESSIONS_KEY) sessions.reload();
});
const sso = createSso(sessions);

const token = () => sessions.token() ?? apiToken();
const target = { baseUrl: () => app.stores.connection.serverUrl(), token };
const stream = createStream({ url: () => streamUrlOf(target.baseUrl()), token });
const bus = createBus({
  stream,
  stores: app.stores,
  backend: app.host.backend,
  target,
  ownOrigins: () => [CLIENT_ID, stream.connectionId() ?? ''].filter(Boolean),
  notify: (title, message) => app.stores.notifications.add({ type: 'error', title, ...(message ? { message } : {}) }),
});
bus.start();
const data = createDataClient({ stream, target, fetchSettings: () => app.stores.connection.state.fetch });
data.start();

const [runtime, setRuntime] = createSignal<RuntimeStatus>({ state: 'checking' });
loadRuntime(target).then(
  (info) => setRuntime({ state: 'ready', info, reload: needsReload(info) }),
  (err: unknown) => setRuntime({ state: 'unreachable', message: err instanceof ApiError ? err.code : String(err) }),
);

// The cookie's session first, then the stream: it signs in with that token.
void sso.bootstrap().finally(() => stream.start());

render(
  () => <App app={app} runtime={runtime()} serverUrl={target.baseUrl()} stream={stream} sso={sso} sessions={sessions} bus={bus} data={data} />,
  document.getElementById('app')!,
);

function safeStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
