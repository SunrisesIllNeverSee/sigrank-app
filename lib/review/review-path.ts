/**
 * Turns what a reviewer typed into a same-site path for the review frame.
 * Returns null for another origin or the editor itself. Leading slashes are
 * collapsed so a path such as "//host/x" can never point at another site.
 */
export function reviewPath(value: string, origin: string): string | null {
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const pathname = "/" + url.pathname.replace(/^\/+/, "");
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname).toLowerCase();
  } catch {
    return null;
  }
  if (decoded === "/editor" || decoded.startsWith("/editor/")) return null;
  return pathname + url.search + url.hash;
}
