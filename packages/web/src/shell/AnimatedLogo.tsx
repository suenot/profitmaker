import { For, createSignal, onCleanup } from 'solid-js';

/**
 * The Profitmaker mark: two triangles that dock and spin on hover while the
 * name types out beside them (ported from the React client).
 */
type Phase = 'initial' | 'docking' | 'rotating' | 'finishing';
const NAME = 'Profitmaker.cc';
const EASE = 'transform 0.6s cubic-bezier(0.68, -0.55, 0.27, 1.55)';

export function AnimatedLogo(props: { size?: number; class?: string }) {
  const [phase, setPhase] = createSignal<Phase>('initial');
  const [letters, setLetters] = createSignal(0);
  let typing: ReturnType<typeof setInterval> | undefined;
  let step: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (typing) clearInterval(typing);
    if (step) clearTimeout(step);
  };
  onCleanup(stop);

  const enter = () => {
    if (phase() !== 'initial' && phase() !== 'finishing') return;
    stop();
    setPhase('docking');
    setLetters(0);
    typing = setInterval(() => {
      setLetters((n) => {
        if (n + 1 >= NAME.length && typing) clearInterval(typing);
        return Math.min(NAME.length, n + 1);
      });
    }, 80);
    step = setTimeout(() => setPhase('rotating'), 600);
  };
  const leave = () => {
    if (phase() !== 'rotating' && phase() !== 'docking') return;
    stop();
    setPhase('finishing');
    setLetters(0);
    step = setTimeout(() => setPhase('initial'), 600);
  };
  const docked = () => phase() === 'docking' || phase() === 'rotating';
  const moving = () => phase() === 'docking' || phase() === 'finishing';
  const textOn = () => docked();

  return (
    <div class={`relative cursor-pointer ${props.class ?? ''}`} onMouseEnter={enter} onMouseLeave={leave}>
      <svg width={props.size ?? 32} height={props.size ?? 32} viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" class="shrink-0" aria-label="Profitmaker" role="img">
        {phase() !== 'initial' && <circle cx="100" cy="100" r="100" class="fill-white dark:fill-gray-700" />}
        <g
          style={{
            'transform-origin': 'center',
            animation: phase() === 'rotating' ? 'pm-logo-spin 4s linear infinite' : 'none',
            transition: phase() === 'finishing' ? EASE : 'none',
          }}
        >
          <polygon
            points="65,125 95,75 35,75"
            fill="#ff9aab"
            style={{ 'transform-origin': '65px 105px', transform: docked() ? 'translate(20px, 0)' : 'translate(0, 0)', transition: moving() ? EASE : 'none' }}
          />
          <polygon
            points="135,75 105,125 165,125"
            fill="#98ffa0"
            style={{ 'transform-origin': '135px 105px', transform: docked() ? 'translate(-20px, 0)' : 'translate(0, 0)', transition: moving() ? EASE : 'none' }}
          />
        </g>
      </svg>
      <div
        class={`pointer-events-none absolute left-full top-1/2 z-[1000] ml-3 -translate-y-1/2 whitespace-nowrap rounded border border-gray-300 bg-white px-2 py-1 text-lg font-semibold text-gray-900 shadow-lg transition-all duration-300 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 ${textOn() ? 'translate-x-0 opacity-100' : '-translate-x-5 opacity-0'}`}
        style={{ 'font-family': "'JetBrains Mono', 'Courier New', monospace", 'letter-spacing': '0.5px' }}
        aria-hidden="true"
      >
        <For each={NAME.split('')}>
          {(char, i) => (
            <span class={`inline-block transition-all duration-200 ${i() < letters() ? 'scale-100' : 'scale-75 opacity-0'}`} style={{ color: char === '.' ? '#ff9aab' : 'inherit' }}>
              {char}
            </span>
          )}
        </For>
      </div>
    </div>
  );
}
