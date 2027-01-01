// How long the server keeps the receipt of a delivery id (server/utils/
// delivered.ts). Past it, sending that id again could type the message twice.
export const DELIVERED_TTL_MS = 3 * 24 * 3600_000
