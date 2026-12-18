import { render } from '@solidjs/web';
import 'solid-sonner/styles.css';
import './styles.css';
import { App } from './App';
import { defaultLayout } from './wm/layout';
import { loadLayout } from './wm/persist';

// Read the saved layout before the first render: no flash of the default layout.
const saved = await loadLayout();
render(() => <App initialLayout={saved ?? defaultLayout()} />, document.getElementById('app')!);
