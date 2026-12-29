import { Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { Cookie, ExternalLink, X } from 'lucide';
import type { Prefs } from '../state/prefs';
import { Icon } from '../ui/Icon';

/** "Right-click to add widgets" until the first right click. */
export function RightClickHint(props: { prefs: Prefs }) {
  onSettled(() => {
    if (props.prefs.state.right_click_info_dismissed) return;
    const onMenu = () => props.prefs.set('right_click_info_dismissed', true);
    document.addEventListener('contextmenu', onMenu);
    return () => document.removeEventListener('contextmenu', onMenu);
  });
  return (
    <Show when={!props.prefs.state.right_click_info_dismissed}>
      <div class="fixed bottom-2 left-[calc(50%-var(--pm-dock,0px)/2)] z-[5000] -translate-x-1/2 max-md:hidden in-data-pm-docked:bottom-12 rounded-ui bg-terminal-accent/30 px-3 py-1 text-xs text-terminal-muted" data-testid="right-click-hint">
        <span>Right-click to add widgets</span>
      </div>
    </Show>
  );
}

/** The cookie banner, a second after the first visit. Accept and Decline are kept in prefs; the close button hides it for this visit. */
export function CookieNotice(props: { prefs: Prefs }) {
  const [visible, setVisible] = createSignal(false);
  const [closed, setClosed] = createSignal(false);
  const timer = setTimeout(() => setVisible(true), 1000);
  onCleanup(() => clearTimeout(timer));
  return (
    <Show when={visible() && !closed() && !props.prefs.state.cookie_consent}>
      <div class="fixed bottom-4 left-4 right-4 max-md:bottom-16 z-[9999] mx-auto max-w-md rounded-lg border border-terminal-border bg-terminal-widget/95 shadow-lg backdrop-blur sm:bottom-6 sm:left-6 sm:right-auto" data-testid="cookie-notice">
        <div class="relative overflow-hidden">
          <div class="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-brand/40 via-brand to-brand/40" />
          <div class="flex items-start p-5">
            <div class="mr-4 mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand/10 text-brand-text">
              <Icon icon={Cookie} size={20} />
            </div>
            <div class="flex-1 space-y-3">
              <div>
                <h4 class="text-sm font-medium">Cookie Consent</h4>
                <p class="mt-1 text-sm text-terminal-muted">We use cookies to improve your experience and analyze site usage.</p>
              </div>
              <div class="flex items-center gap-3">
                <a href="https://github.com/suenot/profitmaker/blob/master/PRIVACY_POLICY.md" target="_blank" rel="noopener noreferrer" class="inline-flex items-center text-xs text-brand-text hover:underline">
                  <span>Privacy Policy</span>
                  <Icon icon={ExternalLink} size={12} class="ml-1" />
                </a>
                <div class="flex flex-1 justify-end gap-2">
                  <button type="button" class="h-8 rounded-ui border border-terminal-border px-3 text-xs hover:bg-terminal-accent" onClick={() => props.prefs.set('cookie_consent', 'declined')}>
                    Decline
                  </button>
                  <button type="button" class="h-8 rounded-ui bg-brand px-3 text-xs text-brand-ink hover:opacity-90" onClick={() => props.prefs.set('cookie_consent', 'accepted')}>
                    Accept All
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
        <button type="button" class="absolute right-3 top-3 flex h-6 w-6 items-center justify-center rounded-full opacity-70 hover:opacity-100" aria-label="Close" onClick={() => setClosed(true)}>
          <Icon icon={X} size={14} />
        </button>
      </div>
    </Show>
  );
}
