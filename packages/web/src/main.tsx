import { createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import './styles.css';
import { App, type RuntimeStatus } from './app/App';
import { apiToken } from './server/credentials';
import { ApiError } from './server/http';
import { loadRuntime, needsReload } from './server/runtime';
import { initState } from './state';

// Read the saved state before the first render: the page opens as it was left.
const app = await initState();
app.host.flushOnHide();
if (app.legacy?.moved.length) console.info('[persist] moved the React client state to IndexedDB', app.legacy);

const target = { baseUrl: () => app.stores.connection.serverUrl(), token: apiToken };
const [runtime, setRuntime] = createSignal<RuntimeStatus>({ state: 'checking' });

loadRuntime(target).then(
  (info) => setRuntime({ state: 'ready', info, reload: needsReload(info) }),
  (err: unknown) => setRuntime({ state: 'unreachable', message: err instanceof ApiError ? err.code : String(err) }),
);

render(
  () => <App app={app} runtime={runtime()} serverUrl={target.baseUrl()} />,
  document.getElementById('app')!,
);
