/**
 * EZVIZ Camera Bot — faqat Railway + EZVIZ Cloud API.
 * Face ID (ixtiyoriy) → POST /event → bulut snapshot → Telegram.
 */
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { loadCameras } from "./lib/cameras.mjs";
import { ezvizCloudConfigured } from "./lib/ezviz-cloud.mjs";
import { handleFaceEvent } from "./lib/handle-event.mjs";
import { lanWatchMode, refreshWatchCameras } from "./lib/watch-cameras.mjs";
import { handleWatchRequest, watchSummary } from "./lib/watch-routes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m && process.env[m[1].trim()] === undefined) process.env[m[1].trim()] = m[2].trim();
  }
}

const PORT = Number(process.env.PORT || 8080);
const SECRET = (process.env.BRIDGE_SECRET || "").trim();
const cameraCfg = loadCameras();
const cloudReady = ezvizCloudConfigured();

if (!cloudReady) {
  console.warn("EZVIZ_APP_KEY/SECRET yo'q — /snap ishlamaydi, bot kutmoqda");
}

function authOk(req) {
  if (!SECRET) return true;
  const h = req.headers["x-bridge-secret"] || req.headers.authorization || "";
  if (h === SECRET) return true;
  if (h.startsWith("Bearer ") && h.slice(7) === SECRET) return true;
  return false;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function requestUrl(req) {
  const host = req.headers.host || `localhost:${PORT}`;
  return new URL(req.url || "/", `http://${host}`);
}

const server = http.createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(obj));
  };

  const url = requestUrl(req);
  const pathname = url.pathname;

  if (await handleWatchRequest(req, res, url)) return;

  if (req.method === "GET" && (pathname === "/" || pathname === "/health")) {
    const zones = Object.keys(cameraCfg.zones);
    const watch = watchSummary();
    return send(200, {
      ok: true,
      service: "ezviz-camera-bot",
      build: (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.BUILD_SHA || "unknown").slice(0, 7),
      cloud: cloudReady,
      cameras: zones.length,
      watch,
      vision: process.env.VISION_ENABLED === "1",
      eventApi: Boolean(process.env.EVENT_API_URL),
      journalDb: true,
    });
  }

  if (req.method === "POST" && pathname === "/event") {
    if (!authOk(req)) return send(401, { ok: false, error: "unauthorized" });
    let payload = {};
    try {
      payload = JSON.parse((await readBody(req)) || "{}");
    } catch {
      return send(400, { ok: false, error: "json" });
    }
    try {
      const out = await handleFaceEvent(payload, cameraCfg);
      return send(200, out);
    } catch (e) {
      console.error("event xato:", e.message);
      return send(500, { ok: false, error: e.message });
    }
  }

  if (req.method === "POST" && pathname === "/snapshot") {
    if (!authOk(req)) return send(401, { ok: false, error: "unauthorized" });
    let payload = {};
    try {
      payload = JSON.parse((await readBody(req)) || "{}");
    } catch {
      payload = {};
    }
    try {
      const out = await handleFaceEvent(
        { ...payload, kind: "manual", employeeName: payload.employeeName || "Test" },
        cameraCfg
      );
      return send(200, out);
    } catch (e) {
      return send(500, { ok: false, error: e.message });
    }
  }

  send(404, { ok: false });
});

server.listen(PORT, async () => {
  const onRailway = Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
  if (
    lanWatchMode() ||
    (cloudReady && !(onRailway && process.env.WATCH_CLOUD_ONLY === "0"))
  ) {
    refreshWatchCameras().catch((e) => console.warn("watch kameralar:", e.message));
  }
  const zones = Object.keys(cameraCfg.zones).join(", ") || "—";
  const w = watchSummary();
  console.log(
    `ezviz-camera-bot :${PORT} · zonalar: ${zones} · watch: cloud=${w.cloudCameras} lan=${w.ipCameras}`
  );
  const token = (process.env.BOT_TOKEN || "").trim();
  if (token) {
    try {
      const { startTelegramBot } = await import("./lib/telegram-bot.mjs");
      startTelegramBot(cameraCfg);
    } catch (e) {
      console.error("Telegram bot yuklanmadi:", e.message);
    }
  }
  if (process.env.CLOUD_WATCH_ENABLED === "1") {
    try {
      const { startCloudWatch } = await import("./lib/cloud-watch.mjs");
      startCloudWatch();
    } catch (e) {
      console.error("Cloud watch:", e.message);
    }
  }
});
