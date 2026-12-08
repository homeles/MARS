/**
 * Base URLs for the MARS API, resolved at runtime from the page's own origin.
 *
 * The client used to hardcode http://localhost:4000, so the UI only worked in a
 * browser running on the same machine as the server. Opening it from another
 * machine on the LAN loaded the page but every API call went to that machine's
 * own localhost.
 *
 * Resolution order:
 *   1. VITE_API_URL, if set at build/dev-server start (e.g. http://mars.lan:4000).
 *   2. Otherwise the page's own origin. In development the Vite dev server
 *      proxies /graphql (HTTP + WebSocket) and /api to the server, so this works
 *      from any host that can reach the UI.
 */
const configured = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '');

export const API_BASE_URL: string = configured || window.location.origin;

export const GRAPHQL_HTTP_URL = `${API_BASE_URL}/graphql`;

export const GRAPHQL_WS_URL = GRAPHQL_HTTP_URL.replace(/^http/, 'ws');
