// How big a zip of parts (or HD pictures) an admin can send from their
// computer. The browser says so before sending; the server reads no more.

/** The zip file: 36 MB. */
export const MAX_PART_ZIP_BYTES = 36_000_000;

/** The request that carries it, base64 in JSON (README, "request body sizes"). */
export const PART_ZIP_BODY_LIMIT = 48 * 1024 * 1024;
