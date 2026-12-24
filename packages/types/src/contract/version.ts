/**
 * Version of the data contract between the Profitmaker server, its clients and
 * remote providers. Minor: optional fields or new schemas. Major: a field
 * removed, renamed or retyped. `GET /api/runtime` reports it, and a client
 * whose major differs from the server's asks for a reload.
 */
export const CONTRACT_VERSION = '1.27.0';
export const CONTRACT_MAJOR = 1;
