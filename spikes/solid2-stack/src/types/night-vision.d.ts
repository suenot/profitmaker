// night-vision 0.4 ships no "types" entry; this covers the calls the spike makes.
declare module 'night-vision' {
  export class NightVision {
    constructor(target: string, props: Record<string, unknown>);
    data: unknown;
    update(kind?: string): void;
    destroy?(): void;
  }
}
