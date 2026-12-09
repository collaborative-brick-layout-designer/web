// One place that answers "which part of the site is this request for?".
//
// Fastify percent-decodes a path before it picks a route, so `/%61pi/...`
// reaches the same handler as `/api/...`. Any check that looks at the raw
// URL must therefore look at the decoded path as well, or it and the
// router disagree. Every hook that gates on the path uses these helpers.

/** The request path without its query string, as sent. */
export function rawPath(url: string): string {
  const q = url.indexOf('?');
  return q < 0 ? url : url.slice(0, q);
}

/** The request path without its query string, percent-decoded (the raw path when an escape is malformed: Fastify answers 400 itself). */
export function decodedPath(url: string): string {
  const path = rawPath(url);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Whether the raw or the decoded path starts with `prefix`. */
export function pathStartsWith(url: string, prefix: string): boolean {
  return rawPath(url).startsWith(prefix) || decodedPath(url).startsWith(prefix);
}

/** An /api request, however its prefix is spelled. */
export function isApiPath(url: string): boolean {
  return pathStartsWith(url, '/api/');
}

/** A live-editing socket request (/ws/...), however its prefix is spelled. */
export function isSocketPath(url: string): boolean {
  return pathStartsWith(url, '/ws/');
}

/** An /api or /ws request. */
export function isApiOrSocketPath(url: string): boolean {
  return isApiPath(url) || isSocketPath(url);
}

/** A parts-library request (/parts/...). */
export function isPartsPath(url: string): boolean {
  return pathStartsWith(url, '/parts/');
}

/** The path to compare against exact API paths: decoded, no query. */
export function canonicalPath(url: string): string {
  return decodedPath(url);
}
