/** EZVIZ Open Platform — bulut orqali snapshot (LAN/RTSP shart emas). */

function apiBase() {
  return (
    process.env.EZVIZ_API_BASE || "https://isgpopen.ezvizlife.com/api/lapp"
  ).replace(/\/$/, "");
}

let cached = { token: "", expire: 0, areaDomain: "" };

function normalizeAreaDomain(raw) {
  const s = String(raw || "").trim().replace(/\/$/, "");
  if (!s) return "";
  if (s.endsWith("/api/lapp")) return s.slice(0, -"/api/lapp".length);
  return s.replace(/^https?:\/\//, "https://");
}

export function getLappApiBase() {
  const domain = normalizeAreaDomain(cached.areaDomain);
  if (domain) {
    const host = domain.startsWith("http") ? domain : `https://${domain}`;
    return `${host.replace(/\/$/, "")}/api/lapp`;
  }
  return apiBase();
}

function requireCreds() {
  const appKey = (process.env.EZVIZ_APP_KEY || "").trim();
  const appSecret = (process.env.EZVIZ_APP_SECRET || "").trim();
  if (!appKey || !appSecret) {
    throw new Error("EZVIZ_APP_KEY va EZVIZ_APP_SECRET Railway env da kerak");
  }
  return { appKey, appSecret };
}

async function postForm(path, fields, { base } = {}) {
  const root = (base || apiBase()).replace(/\/$/, "");
  const body = new URLSearchParams(fields);
  const res = await fetch(`${root}${path}`, { method: "POST", body });
  return res.json();
}

export async function getAccessToken() {
  const now = Date.now();
  if (cached.token && cached.expire > now + 60_000) return cached.token;

  const { appKey, appSecret } = requireCreds();
  const data = await postForm("/token/get", { appKey, appSecret });
  if (data.code !== "200") {
    throw new Error(data.msg || `token: ${data.code}`);
  }
  cached = {
    token: data.data.accessToken,
    expire: Number(data.data.expireTime) || now + 3_600_000,
    areaDomain: data.data.areaDomain || cached.areaDomain,
  };
  return cached.token;
}

export async function listAllDevices() {
  const token = await getAccessToken();
  const base = getLappApiBase();
  const all = [];
  let page = 0;
  const pageSize = 50;
  for (;;) {
    const data = await postForm(
      "/device/list",
      {
      accessToken: token,
        pageStart: String(page),
        pageSize: String(pageSize),
      },
      { base }
    );
    if (data.code !== "200") throw new Error(data.msg || `list: ${data.code}`);
    const batch = data.data || [];
    if (!batch.length) break;
    all.push(...batch);
    if (batch.length < pageSize) break;
    page += pageSize;
  }
  return all;
}

export async function captureDevice(deviceSerial, channelNo = 1) {
  const serial = String(deviceSerial || "").trim().toUpperCase();
  if (!serial) throw new Error("deviceSerial yo'q");

  const token = await getAccessToken();
  const base = getLappApiBase();
  const data = await postForm(
    "/device/capture",
    {
      accessToken: token,
      deviceSerial: serial,
      channelNo: String(channelNo || 1),
    },
    { base }
  );
  if (data.code !== "200") {
    throw new Error(data.msg || `capture: ${data.code}`);
  }

  const picUrl = data.data?.picUrl;
  if (!picUrl) throw new Error("picUrl yo'q");

  const imgRes = await fetch(picUrl);
  if (!imgRes.ok) throw new Error(`rasm yuklanmadi: ${imgRes.status}`);
  return Buffer.from(await imgRes.arrayBuffer());
}

export async function getLiveAddress(deviceSerial, channelNo = 1, opts = {}) {
  const serial = String(deviceSerial || "").trim().toUpperCase();
  if (!serial) throw new Error("deviceSerial yo'q");

  const token = await getAccessToken();
  const base = getLappApiBase();
  const protocol = String(opts.protocol ?? process.env.EZVIZ_LIVE_PROTOCOL ?? 2);
  const quality = String(opts.quality ?? process.env.EZVIZ_LIVE_QUALITY ?? 2);
  const type = String(opts.type ?? 1);
  const expireTime = String(opts.expireTime ?? process.env.EZVIZ_LIVE_EXPIRE_SEC ?? 3600);

  const fields = {
    accessToken: token,
    deviceSerial: serial,
    channelNo: String(channelNo || 1),
    protocol,
    quality,
    type,
    expireTime,
  };
  const code = String(opts.code || process.env.EZVIZ_VERIFY_CODE || "").trim();
  if (code) fields.code = code;

  const paths = ["/v2/live/address/get", "/live/address/get"];
  let lastMsg = "live address yo'q";
  for (const path of paths) {
    const data = await postForm(path, fields, { base });
    if (data.code === "200" && data.data?.url) {
      const rawExp = Number(data.data.expireTime);
      const ttlMs = Number(expireTime) * 1000;
      const expiresAt =
        rawExp > 1e12 ? rawExp : rawExp > 1e9 ? rawExp * 1000 : Date.now() + ttlMs;
      return {
        url: data.data.url,
        id: data.data.id,
        expiresAt: expiresAt - 120_000,
      };
    }
    lastMsg = data.msg || `live: ${data.code}`;
  }
  throw new Error(lastMsg);
}

export function ezvizCloudConfigured() {
  return Boolean(
    (process.env.EZVIZ_APP_KEY || "").trim() &&
      (process.env.EZVIZ_APP_SECRET || "").trim()
  );
}
