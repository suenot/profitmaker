/**
 * Version of the terminal API: what the host gives a module (the widget
 * context, the backend context and the module routes). A manifest asks for a
 * range in `profitmaker.minTerminalApi`; the server refuses to install a module
 * whose range excludes this version, and the terminal does not load its widgets.
 *
 * 1.0.0 was the React widget API, removed in 4.0.0 of the terminal.
 */
export const TERMINAL_API_VERSION = '2.0.0';
