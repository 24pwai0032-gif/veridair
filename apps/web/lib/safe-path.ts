/** Only paths on this site, so a crafted link can't send someone elsewhere after signing in. */
export function safePath(next: string | null): string {
  const here = "https://veridair.invalid";
  if (!next?.startsWith("/")) return "/overview";
  const url = new URL(next, here);
  return url.origin === here ? url.pathname + url.search : "/overview";
}
