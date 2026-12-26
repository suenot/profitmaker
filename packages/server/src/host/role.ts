/** What the parent may ask a host about at any time. */
export interface HostState {
  /** The installed modules, for a parent that lists them while no host runs. */
  modules: unknown[];
  /** Work that goes on without a request. The parent does not stop a host that has some. */
  jobs: number;
}

/** What one host process does (see ../host.ts). */
export interface HostRole {
  /** Gets ready. The parent sends requests only after that. */
  start(): Promise<void>;
  /**
   * Answers one request of the parent. `byParent` is true for a call that the
   * parent makes itself, not on behalf of a caller. `keepOpen` lets the answer
   * be silent for as long as it likes.
   */
  handle(request: Request, from: { byParent: boolean; keepOpen: () => void }): Response | Promise<Response>;
  state(): HostState;
  /** Deals with an error that nobody caught. False when the process has to end. */
  survives(error: unknown): boolean;
  /** Ends what still runs. The parent waits a few seconds for it. */
  stop(): Promise<void>;
}
