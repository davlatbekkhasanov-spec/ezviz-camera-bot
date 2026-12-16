import fs from "fs";
import { runCaptureQueued } from "./capture-queue.mjs";
import { captureDevice, getLiveAddress } from "./ezviz-cloud.mjs";
import { hikvisionSnapshot } from "./hik-snapshot.mjs";
import {
  cloudOnlyMode,
  findWatchCamera,
  getCachedWatchSummary,
  getWatchCameras,
  lanWatchMode,
} from "./watch-cameras.mjs";
import { ensureLanHlsStream, hlsFilePath } from "./rtsp-live.mjs";
import {
  expectedWatchToken,
  setAuthCookie,
  tokenFromRequest,
  watchTokenConfigured,
} from "./watch-auth.mjs";

const TILE_STAGGER_MS = Number(process.env.WATCH_TILE_STAGGER_MS || 600);
const STREAM_RENEW_PAD_MS = 120_000;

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

function hostedOnRailway() {
  return Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
}

function canRunLanRtsp() {
  if (process.env.WATCH_LAN_BRIDGE === "1") return true;
  if (hostedOnRailway()) return false;
  return true;
}

function serveLanBridgeGuide() {
  if (canRunLanRtsp()) return false;
  if (lanWatchMode()) return true;
  if (hostedOnRailway() && process.env.WATCH_CLOUD_ONLY === "0") return true;
  return process.env.WATCH_PROD_LAN_ONLY === "1";
}

function lanBridgeGuideHtml(watchToken = "") {
  const host = (process.env.LAN_BRIDGE_HOST || "192.168.110.247").trim();
  const port = (process.env.LAN_BRIDGE_PORT || process.env.PORT || "8080").trim();
  const tok = watchToken || "";
  const lanUrl = tok
    ? `http://${host}:${port}/watch?token=${encodeURIComponent(tok)}`
    : `http://${host}:${port}/watch?token=`;
  const lanUrlJs = JSON.stringify(lanUrl);
  return `<!DOCTYPE html><html lang="uz"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Qora Ko‘z — 3 ta Mi (LAN)</title>
<style>
body{margin:0;font-family:system-ui,sans-serif;background:#0b0f14;color:#e7ecf3;line-height:1.5}
main{max-width:42rem;margin:0 auto;padding:1.25rem}
h1{font-size:1.15rem} .box{background:#141b26;border:1px solid #1e293b;border-radius:10px;padding:1rem;margin:1rem 0}
a{color:#60a5fa;word-break:break-all} ul{padding-left:1.2rem} .note{color:#94a3b8;font-size:.9rem}
.warn{color:#fbbf24}
</style></head><body>
<main>
<h1>Qora Ko‘z — faqat 3 ta Mi kamera (jonli)</h1>
<p class="warn">Ushbu <strong>Railway</strong> manzili EZVIZ bulut oqimini ko‘rsatmaydi. Sklad-3 va boshqa bulut kameralar bu yerda yo‘q.</p>
<div class="box">
<p><strong>Telefonda jonli video:</strong></p>
<ol>
<li>Sklad Wi‑Fi: <strong>192.168.110.x</strong> (masalan StationerySklad1 yoki Skald05) — mobil internet emas.</li>
<li>PC sklad LAN da, Ethernet ko‘prik <code>${host}:${port}</code> da ishlaydi.</li>
<li>Brauzerda LAN havolani oching:</li>
</ol>
<p><a id="lanlink" href="${lanUrl.replace(/"/g, "&quot;")}">${lanUrl}</a></p>
<p class="note">Parol — xuddi shu <code>WATCH_PAGE_TOKEN</code> (Railway env).</p>
</div>
<div class="box">
<p><strong>Kameralar (RTSP/LAN):</strong></p>
<ul>
<li>Mi-1 — 192.168.110.14</li>
<li>Mi-2 — 192.168.110.15</li>
<li>Mi-3 — 192.168.110.23</li>
</ul>
</div>
<p class="note">LAN ko‘prik: <code>npm start</code> yoki <code>start-lan-bridge.ps1</code>, <code>WATCH_DEVICES_SOURCE=lan</code>.</p>
<script>const u=${lanUrlJs};const a=document.getElementById('lanlink');if(a&&!a.href)a.href=u;</script>
</main></body></html>`;
}

function watchHtml(watchToken = "", { lanNotice = false } = {}) {
  const tokJs = JSON.stringify(watchToken || "");
  const staggerMs = TILE_STAGGER_MS;
  const notice = lanNotice
    ? `<p class="meta" style="padding:0 1rem .5rem;color:#fbbf24">Mi jonli video faqat sklad Wi‑Fi da LAN ko‘prik orqali (PC: <code>npm start</code> / <code>start-lan-bridge.ps1</code>). Ushbu URL bulut Railway da oqim bermaydi.</p>`
    : "";
  return `<!DOCTYPE html><html lang="uz"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Qora Ko‘z — jonli video</title>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.7/dist/hls.min.js" crossorigin="anonymous"></script>
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#0b0f14;color:#e7ecf3}
header{padding:.75rem 1rem;display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;justify-content:space-between;border-bottom:1px solid #1e293b;background:#111827}
h1{font-size:1rem;margin:0;font-weight:600}.meta{font-size:.8rem;color:#94a3b8}
#grid{display:grid;gap:10px;padding:10px;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr))}
.tile{background:#141b26;border-radius:10px;overflow:hidden;border:1px solid #1e293b}
.tile h2{margin:0;padding:.5rem .65rem;font-size:.85rem;font-weight:500;border-bottom:1px solid #1e293b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tile video{display:block;width:100%;aspect-ratio:16/10;object-fit:contain;background:#000;min-height:120px}
.tile .st{padding:.35rem .65rem;font-size:.75rem;color:#64748b}
.err{color:#f87171}
</style></head><body>
<header><h1>Qora Ko‘z — jonli video (HLS)</h1><span class="meta" id="meta">Yuklanmoqda…</span></header>
${notice}
<div id="grid"></div>
<script>
const STAGGER=${staggerMs};
const WATCH_TOKEN=${tokJs};
const grid=document.getElementById('grid');const meta=document.getElementById('meta');
const players=new Map();
function streamUrl(id){return'/api/stream/'+encodeURIComponent(id)+(WATCH_TOKEN?'?token='+encodeURIComponent(WATCH_TOKEN):'');}
function camerasUrl(){return WATCH_TOKEN?'/api/cameras?token='+encodeURIComponent(WATCH_TOKEN):'/api/cameras';}
function sub(cam){return cam.subtitle||cam.host||'bulut';}
function destroyPlayer(id){
  const p=players.get(id);
  if(!p)return;
  if(p.hls){try{p.hls.destroy();}catch(e){}}
  players.delete(id);
}
function attachHls(video,st,url){
  video.onplaying=()=>{st.textContent='Jonli';st.className='st';};
  video.onerror=()=>{st.textContent='Video xatosi';st.className='st err';};
  if(video.canPlayType('application/vnd.apple.mpegurl')){
    video.src=url;
    video.play().catch(()=>{});
    return null;
  }
  if(typeof Hls!=='undefined'&&Hls.isSupported()){
    const hls=new Hls({enableWorker:true,maxBufferLength:12});
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED,()=>video.play().catch(()=>{}));
    hls.on(Hls.Events.ERROR,(_,data)=>{if(data.fatal){st.textContent='HLS xatosi';st.className='st err';}});
    return hls;
  }
  st.textContent='Brauzer HLS ni qo‘llab-quvvatlamaydi';
  st.className='st err';
  return null;
}
async function startStream(cam,tile){
  const video=tile.querySelector('video');
  const st=tile.querySelector('.st');
  st.textContent='Oqim ochilmoqda…';
  try{
    const r=await fetch(streamUrl(cam.id),{credentials:'same-origin'});
    const d=await r.json();
    if(!d.ok){st.textContent=d.error||'Xato';st.className='st err';return;}
    destroyPlayer(cam.id);
    const hls=attachHls(video,st,d.url);
    players.set(cam.id,{hls,video,renewAt:d.expiresAt||0});
    const renewIn=Math.max(15000,(d.expiresAt||0)-Date.now()-90000);
    if(renewIn>0)setTimeout(()=>startStream(cam,tile),renewIn);
  }catch(e){
    st.textContent='Oqim yo\\'q';
    st.className='st err';
  }
}
async function loadList(){
  const r=await fetch(camerasUrl(),{credentials:'same-origin'});
  const d=await r.json();
  if(!d.ok){meta.textContent=d.error||'Xato';return;}
  meta.textContent=d.count+' ta kamera · jonli HLS';
  const ids=new Set(d.cameras.map(c=>c.id));
  for(const id of players.keys()){if(!ids.has(id))destroyPlayer(id);}
  d.cameras.forEach((cam,idx)=>{
    if(players.has(cam.id))return;
    const tile=document.createElement('div');tile.className='tile';tile.id='tile-'+cam.id;
    tile.innerHTML='<h2></h2><video autoplay muted playsinline controls></video><p class="st"></p>';
    tile.querySelector('h2').textContent=cam.label+' ('+sub(cam)+')';
    grid.appendChild(tile);
    setTimeout(()=>startStream(cam,tile),idx*STAGGER);
  });
  [...grid.children].forEach(el=>{if(!ids.has(el.id.replace('tile-',''))){destroyPlayer(el.id.replace('tile-',''));el.remove();}});
}
loadList();setInterval(loadList,120000);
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
const streamCache = new Map();
const SNAP_MIN_MS = Number(process.env.SNAPSHOT_MIN_INTERVAL_MS || 2000);

async function captureForCamera(cam) {
  if (cam.type === "ezviz" || cam.deviceSerial) {
    const buf = await captureDevice(cam.deviceSerial, cam.channelNo || 1);
    return { buf, mime: "image/jpeg" };
  }
  return hikvisionSnapshot(cam);
}

async function streamInfoForId(id) {
  const hit = streamCache.get(id);
  if (hit && hit.expiresAt > Date.now() + STREAM_RENEW_PAD_MS) return hit;

  const cameras = await getWatchCameras();
  const cam = findWatchCamera(id, cameras);
  if (!cam) throw new Error("kamera topilmadi");

  if (cam.host && cam.type !== "ezviz" && !cam.deviceSerial) {
    if (!canRunLanRtsp()) {
      throw new Error("Mi faqat sklad Wi‑Fi + LAN ko‘prik");
    }
    const live = await ensureLanHlsStream(cam);
    const entry = { url: live.playlistUrl, expiresAt: live.expiresAt };
    streamCache.set(id, entry);
    return entry;
  }

  if (lanWatchMode()) {
    throw new Error("LAN rejimida faqat Mi/IP kameralar");
  }

  if (cam.deviceSerial || cam.type === "ezviz") {
    const live = await getLiveAddress(cam.deviceSerial, cam.channelNo || cam.channel || 1);
    const entry = { url: live.url, expiresAt: live.expiresAt, id: live.id };
    streamCache.set(id, entry);
    return entry;
  }

  throw new Error("oqim manbasi topilmadi");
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
        res.end(watchHtml("", { lanNotice: lanWatchMode() && hostedOnRailway() }));
        return true;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(loginHtml());
      return true;
    }
    if (auth.token) setAuthCookie(res, auth.token);
    const clientTok = watchTokenConfigured() ? expectedWatchToken() : "";
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (serveLanBridgeGuide()) {
      res.end(lanBridgeGuideHtml(clientTok));
    } else {
      res.end(watchHtml(clientTok, { lanNotice: lanWatchMode() && hostedOnRailway() }));
    }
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
    if (serveLanBridgeGuide()) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          ok: true,
          count: 0,
          mode: "lan-bridge-only",
          cameras: [],
          miLan: [
            { id: "mi-1", host: "192.168.110.14", label: "Mi-1" },
            { id: "mi-2", host: "192.168.110.15", label: "Mi-2" },
            { id: "mi-3", host: "192.168.110.23", label: "Mi-3" },
          ],
          message: "Jonli video faqat LAN ko‘prikda (192.168.110.x Wi‑Fi).",
        })
      );
      return true;
    }
    const cameras = await getWatchCameras();
    const mode = lanWatchMode()
      ? "lan-mi-hls"
      : useUpstreamProxy()
        ? "railway-proxy"
        : cloudOnlyMode()
          ? "ezviz-cloud"
          : "mixed";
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

  const streamMatch = pathname.match(/^\/api\/stream\/([^/]+)$/);
  if (method === "GET" && streamMatch) {
    const camId = decodeURIComponent(streamMatch[1]);
    const auth = tokenFromRequest(req, url);
    const bridgeOk = bridgeAuthOk(req);
    if (!auth.ok && !bridgeOk && watchTokenConfigured()) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      return true;
    }
    if (useUpstreamProxy() && !bridgeOk) {
      const qs = url.search || "";
      const proxied = await proxyUpstream(`${pathname}${qs}`, req);
      if (proxied) {
        const text = await proxied.text();
        res.writeHead(proxied.status, { "Content-Type": "application/json" });
        res.end(text);
        return true;
      }
    }
    if (serveLanBridgeGuide()) {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Faqat LAN ko‘prik — Railway da EZVIZ/Mi oqim yo‘q" }));
      return true;
    }
    try {
      const info = await streamInfoForId(camId);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          ok: true,
          url: info.url,
          expiresAt: info.expiresAt,
        })
      );
    } catch (e) {
      res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: e.message || "stream failed" }));
    }
    return true;
  }

  const hlsMatch = pathname.match(/^\/hls\/([^/]+)\/(.+)$/);
  if (method === "GET" && hlsMatch) {
    const camId = decodeURIComponent(hlsMatch[1]);
    const file = hlsMatch[2];
    const auth = tokenFromRequest(req, url);
    if (!auth.ok && watchTokenConfigured()) {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end("unauthorized");
      return true;
    }
    const abs = hlsFilePath(camId, file);
    if (!abs || !fs.existsSync(abs)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return true;
    }
    const ct = file.endsWith(".m3u8")
      ? "application/vnd.apple.mpegurl"
      : file.endsWith(".ts")
        ? "video/mp2t"
        : "application/octet-stream";
    res.writeHead(200, { "Content-Type": ct, "Cache-Control": "no-store" });
    fs.createReadStream(abs).pipe(res);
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
    liveHls: true,
    lanRtsp: lanWatchMode(),
    tileStaggerMs: TILE_STAGGER_MS,
  };
}