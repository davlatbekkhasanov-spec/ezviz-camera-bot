import { runCaptureQueued } from "./capture-queue.mjs";
import { captureDevice } from "./ezviz-cloud.mjs";
import { hikvisionSnapshot } from "./hik-snapshot.mjs";
import {
  cloudOnlyMode,
  findWatchCamera,
  getCachedWatchSummary,
  getWatchCameras,
} from "./watch-cameras.mjs";
import {
  expectedWatchToken,
  setAuthCookie,
  tokenFromRequest,
  watchTokenConfigured,
} from "./watch-auth.mjs";

const REFRESH_MS = Number(process.env.WATCH_REFRESH_MS || 2500);
const TILE_STAGGER_MS = Number(process.env.WATCH_TILE_STAGGER_MS || 400);

function upstreamBase() {
  return (process.env.WATCH_UPSTREAM_URL || process.env.LAN_BRIDGE_URL || "").trim().replace(/\/$/, "");
}

function upstreamSecret() {
  return (process.env.LAN_BRIDGE_SECRET || process.env.BRIDGE_SECRET || "").trim();
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function loginHtml(err = "") {
  return `<!DOCTYPE html><html lang="uz"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Qora Ko‘z — kirish</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;background:#0f1419;color:#e7ecf3}
form{background:#1a2332;padding:1.5rem;border-radius:12px;width:min(360px,92vw);box-shadow:0 8px 32px #0006}
h1{font-size:1.1rem;margin:0 0 1rem}input{width:100%;padding:.65rem .75rem;margin:.5rem 0 1rem;border:1px solid #334155;border-radius:8px;background:#0f1419;color:inherit}
button{width:100%;padding:.7rem;border:0;border-radius:8px;background:#3b82f6;color:#fff;font-weight:600;cursor:pointer}
.err{color:#f87171;font-size:.85rem;margin-bottom:.5rem}
</style></head><body>
<form method="post" action="/watch/login">
<h1>Qora Ko‘z — kameralar</h1>
${err ? `<p class="err">${err}</p>` : ""}
<label>Parol<input type="password" name="token" autocomplete="current-password" required autofocus/></label>
<button type="submit">Kirish</button>
</form></body></html>`;
}

function watchHtml(refreshMs, watchToken = "") {
  const tokJs = JSON.stringify(watchToken || "");
  const staggerMs = TILE_STAGGER_MS;
  return `<!DOCTYPE html><html lang="uz"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Qora Ko‘z — jonli</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#0b0f14;color:#e7ecf3}
header{padding:.75rem 1rem;display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;justify-content:space-between;border-bottom:1px solid #1e293b;background:#111827}
h1{font-size:1rem;margin:0;font-weight:600}.meta{font-size:.8rem;color:#94a3b8}
#grid{display:grid;gap:10px;padding:10px;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr))}
.tile{background:#141b26;border-radius:10px;overflow:hidden;border:1px solid #1e293b}
.tile h2{margin:0;padding:.5rem .65rem;font-size:.85rem;font-weight:500;border-bottom:1px solid #1e293b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tile img{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;background:#000;min-height:120px}
.tile .st{padding:.35rem .65rem;font-size:.75rem;color:#64748b}
.err{color:#f87171}
</style></head><body>
<header><h1>Qora Ko‘z — jonli</h1><span class="meta" id="meta">Yuklanmoqda…</span></header>
<div id="grid"></div>
<script>
const REFRESH=${refreshMs};
const STAGGER=${staggerMs};
const WATCH_TOKEN=${tokJs};
const grid=document.getElementById('grid');const meta=document.getElementById('meta');
const timers=new Map();
function tokenQs(){return WATCH_TOKEN?'&token='+encodeURIComponent(WATCH_TOKEN):'';}
function camerasUrl(){return WATCH_TOKEN?'/api/cameras?token='+encodeURIComponent(WATCH_TOKEN):'/api/cameras';}
function sub(cam){return cam.subtitle||cam.host||'bulut';}
async function loadList(){
  const r=await fetch(camerasUrl(),{credentials:'same-origin'});const d=await r.json();
  if(!d.ok){meta.textContent=d.error||'Xato';return;}
  meta.textContent=d.count+' ta kamera · ~'+Math.round(REFRESH/1000)+'s yangilanish';
  const ids=new Set(d.cameras.map(c=>c.id));
  for(const[id,t] of timers){if(!ids.has(id)){clearInterval(t);timers.delete(id);}}
  d.cameras.forEach((cam,idx)=>{
    if(timers.has(cam.id))return;
    const tile=document.createElement('div');tile.className='tile';tile.id='tile-'+cam.id;
    tile.innerHTML='<h2></h2><img alt="" loading="lazy" referrerpolicy="no-referrer"/><p class="st"></p>';
    tile.querySelector('h2').textContent=cam.label+' ('+sub(cam)+')';
    grid.appendChild(tile);
    const img=tile.querySelector('img');const st=tile.querySelector('.st');
    const tick=()=>{
      const u='/api/live/'+encodeURIComponent(cam.id)+'?t='+Date.now()+tokenQs();
      img.onerror=()=>{st.textContent='Rasm yo\\'q';st.className='st err';};
      img.onload=()=>{st.textContent='Yangilandi';st.className='st';};
      img.src=u;
    };
    const start=()=>{tick();timers.set(cam.id,setInterval(tick,REFRESH));};
    setTimeout(start,idx*STAGGER);
  });
  [...grid.children].forEach(el=>{if(!ids.has(el.id.replace('tile-','')))el.remove();});
}
loadList();setInterval(loadList,30000);
</script></body></html>`;
}

async function proxyUpstream(path, req) {
  const base = upstreamBase();
  if (!base) return null;
  const secret = upstreamSecret();
  const headers = {};
  if (secret) headers["x-lan-bridge-secret"] = secret;
  const tok = expectedWatchToken();
  if (tok) headers["x-watch-token"] = tok;
  const res = await fetch(`${base}${path}`, { headers });
  return res;
}

const snapCache = new Map();
const SNAP_MIN_MS = Number(process.env.SNAPSHOT_MIN_INTERVAL_MS || 2000);

async function captureForCamera(cam) {
  if (cam.type === "ezviz" || cam.deviceSerial) {
    const buf = await captureDevice(cam.deviceSerial, cam.channelNo || 1);
    return { buf, mime: "image/jpeg" };
  }
  return hikvisionSnapshot(cam);
}

async function snapshotForId(id) {
  const cameras = await getWatchCameras();
  const cam = findWatchCamera(id, cameras);
  if (!cam) throw new Error("kamera topilmadi");

  const now = Date.now();
  const hit = snapCache.get(id);
  if (hit && now - hit.at < SNAP_MIN_MS) return hit.data;

  const data = await runCaptureQueued(() => captureForCamera(cam));
  snapCache.set(id, { at: now, data });
  return data;
}

function bridgeAuthOk(req) {
  const secret = upstreamSecret();
  if (!secret) return true;
  const h = req.headers["x-lan-bridge-secret"] || "";
  return h === secret;
}

function useUpstreamProxy() {
  return Boolean(upstreamBase()) && !cloudOnlyMode();
}

export async function handleWatchRequest(req, res, url) {
  const pathname = url.pathname;
  const method = req.method || "GET";

  if (method === "GET" && pathname === "/watch") {
    const auth = tokenFromRequest(req, url);
    if (!auth.ok) {
      if (!watchTokenConfigured()) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(watchHtml(REFRESH_MS, ""));
        return true;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(loginHtml());
      return true;
    }
    if (auth.token) setAuthCookie(res, auth.token);
    const clientTok = watchTokenConfigured() ? expectedWatchToken() : "";
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(watchHtml(REFRESH_MS, clientTok));
    return true;
  }

  if (method === "POST" && pathname === "/watch/login") {
    const body = await parseBody(req);
    const params = new URLSearchParams(body);
    const token = (params.get("token") || "").trim();
    const expected = expectedWatchToken();
    if (!expected || token !== expected) {
      res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
      res.end(loginHtml("Parol noto‘g‘ri"));
      return true;
    }
    setAuthCookie(res, token);
    res.writeHead(302, { Location: "/watch" });
    res.end();
    return true;
  }

  if (method === "GET" && pathname === "/api/cameras") {
    const auth = tokenFromRequest(req, url);
    const fromBridge = bridgeAuthOk(req) && req.headers["x-watch-token"];
    if (!auth.ok && !fromBridge && watchTokenConfigured()) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      return true;
    }
    if (useUpstreamProxy() && !fromBridge) {
      const proxied = await proxyUpstream(
        `/api/cameras?token=${encodeURIComponent(url.searchParams.get("token") || "")}`,
        req
      );
      if (proxied) {
        const text = await proxied.text();
        res.writeHead(proxied.status, { "Content-Type": "application/json" });
        res.end(text);
        return true;
      }
    }
    const cameras = await getWatchCameras();
    const mode = useUpstreamProxy() ? "railway-proxy" : cloudOnlyMode() ? "ezviz-cloud" : "mixed";
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        ok: true,
        count: cameras.length,
        mode,
        cameras: cameras.map((c) => ({
          id: c.id,
          label: c.label,
          host: c.host || "ezviz-cloud",
          subtitle: c.host === "ezviz-cloud" ? "bulut" : c.host,
          type: c.type || (c.deviceSerial ? "ezviz" : "ip"),
          channel: c.channel,
        })),
      })
    );
    return true;
  }

  const liveMatch = pathname.match(/^\/api\/live\/([^/]+)$/);
  if (method === "GET" && liveMatch) {
    const camId = decodeURIComponent(liveMatch[1]);
    const auth = tokenFromRequest(req, url);
    const bridgeOk = bridgeAuthOk(req);
    if (!auth.ok && !bridgeOk && watchTokenConfigured()) {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end("unauthorized");
      return true;
    }
    if (useUpstreamProxy() && !bridgeOk) {
      const qs = url.search || "";
      const proxied = await proxyUpstream(`${pathname}${qs}`, req);
      if (proxied) {
        const buf = Buffer.from(await proxied.arrayBuffer());
        res.writeHead(proxied.status, {
          "Content-Type": proxied.headers.get("content-type") || "image/jpeg",
          "Cache-Control": "no-store",
        });
        res.end(buf);
        return true;
      }
    }
    try {
      const { buf, mime } = await snapshotForId(camId);
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
      res.end(buf);
    } catch (e) {
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(e.message || "snapshot failed");
    }
    return true;
  }

  return false;
}

export function watchSummary() {
  const cached = getCachedWatchSummary();
  return {
    ...cached,
    watchAuth: watchTokenConfigured(),
    upstream: Boolean(upstreamBase()),
    refreshMs: REFRESH_MS,
  };
}