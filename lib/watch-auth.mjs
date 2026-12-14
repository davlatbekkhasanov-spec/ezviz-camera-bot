const COOKIE = "qora_koz_watch";

export function watchTokenConfigured() {
  return Boolean((process.env.WATCH_PAGE_TOKEN || "").trim());
}

export function expectedWatchToken() {
  return (process.env.WATCH_PAGE_TOKEN || "").trim();
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k) out[k] = decodeURIComponent(rest.join("=") || "");
  }
  return out;
}

export function tokenFromRequest(req, url) {
  const expected = expectedWatchToken();
  if (!expected) return { ok: true, token: "" };

  const q = url.searchParams.get("token") || "";
  if (q === expected) return { ok: true, token: q };

  const cookies = parseCookies(req.headers.cookie);
  if (cookies[COOKIE] === expected) return { ok: true, token: cookies[COOKIE] };

  return { ok: false };
}

export function setAuthCookie(res, token) {
  const maxAge = 60 * 60 * 24 * 14;
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
  );
}

export function clearAuthCookie(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; Max-Age=0`);
}