import { lazy } from 'solid-js';
import { createRouter } from '@solidjs/router';
import Terminal from './pages/Terminal';

export const Router = createRouter({
  routes: [
    { path: '/', component: Terminal },
    { path: '/ui', component: lazy(() => import('./pages/UiKit')) },
    { path: '/about', component: lazy(() => import('./pages/About')) },
  ],
});
