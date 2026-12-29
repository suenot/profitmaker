/** Marks an account that trades on the trading sandbox (sandbox.marketmaker.cc) with virtual money. */
export function SandboxMark(props: { class?: string }) {
  return (
    <span
      class={['inline-flex shrink-0 items-center rounded-ui border border-brand/40 bg-brand/10 px-1.5 py-0.5 text-[10px] leading-none font-medium text-brand-text', props.class]}
      title="Trades on sandbox.marketmaker.cc with virtual money"
      data-pm-sandbox=""
    >
      Sandbox
    </span>
  );
}
