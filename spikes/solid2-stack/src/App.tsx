import { Router } from './router';
import { Shell } from './Shell';
import { LayoutContext, createLayout, type LayoutState } from './wm/layout';
import { persistLayout } from './wm/persist';

export function App(props: { initialLayout: LayoutState }) {
  const ctx = createLayout(props.initialLayout);
  persistLayout(ctx[0]);
  return (
    <LayoutContext value={ctx}>
      <Router>{(route) => <Shell>{route.children}</Shell>}</Router>
    </LayoutContext>
  );
}
