import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadIpCameras } from "./ip-cameras.mjs";
import { ezvizCloudConfigured, listAllDevices } from "./ezviz-cloud.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_MS = Number(process.env.WATCH_CAMERA_CACHE_MS || 600_000);
const MAX_CLOUD_CAMERAS = Number(process.env.WATCH_MAX_CLOUD_CAMERAS || 12);

let cache = {
  at: 0,
  cameras: [],
  cloudCameras: 0,
  ipCameras: 0,
  devicesSource: "unset",
};

export function watchDevicesSourceMode() {
  const m = (process.env.WATCH_DEVICES_SOURCE || "auto").trim().toLowerCase();
  if (m === "config" || m === "api" || m === "auto" || m === "lan") return m;
  return "auto";
}

export function lanWatchMode() {
  return watchDevicesSourceMode() === "lan";
}

function isDevicesListQuotaError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    msg.includes("upper-limit") ||
    msg.includes("upper limit") ||
    msg.includes("call times") ||
    msg.includes("frequency")
  );
}

function slug(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function loadWatchConfig() {
  const p = path.join(__dirname, "..", "config", "watch-cameras.json");
  if (!fs.existsSync(p)) return [];
  const raw = JSON.parse(fs.readFileSync(p, "utf8"));
  return (raw.cameras || []).filter((c) => c && c.deviceSerial);
}

function cloudIdFromMeta({ zone, label, deviceSerial }) {
  if (zone) {
    const z = String(zone).trim();
    return z.startsWith("cloud-") ? z : `cloud-${slug(z)}`;
  }
  const fromLabel = slug(label);
  if (fromLabel) return `cloud-${fromLabel}`;
  return `cloud-${String(deviceSerial || "cam").toLowerCase()}`;
}

function deviceToWatchCam(dev, cfgBySerial) {
  const serial = String(dev.deviceSerial || "").trim().toUpperCase();
  const cfg = cfgBySerial.get(serial);
  const label = (cfg?.label || dev.deviceName || dev.name || serial).trim();
  const id = cloudIdFromMeta({
    zone: cfg?.zone,
    label,
    deviceSerial: serial,
  });
  return {
    id,
    label,
    type: "ezviz",
    host: "ezviz-cloud",
    channel: Number(dev.channelNo || cfg?.channelNo || 1),
    channelNo: Number(dev.channelNo || cfg?.channelNo || 1),
    deviceSerial: serial,
  };
}

function configEntryToWatchCam(cfg) {
  const serial = String(cfg.deviceSerial || "").trim().toUpperCase();
  const label = (cfg.label || serial).trim();
  return {
    id: cloudIdFromMeta({ zone: cfg.zone, label, deviceSerial: serial }),
    label,
    type: "ezviz",
    host: "ezviz-cloud",
    channel: Number(cfg.channelNo || 1),
    channelNo: Number(cfg.channelNo || 1),
    deviceSerial: serial,
  };
}

function uniqueCloudCams(list) {
  const ids = new Set();
  const out = [];
  for (const cam of list) {
    let c = cam;
    if (ids.has(c.id)) {
      c = {
        ...c,
        id: `${c.id}-${c.deviceSerial.slice(-4).toLowerCase()}`,
      };
    }
    ids.add(c.id);
    out.push(c);
  }
  return out;
}

function cloudCamsFromConfig(cfgList) {
  return uniqueCloudCams(cfgList.map(configEntryToWatchCam));
}

async function cloudCamsFromApi(cfgBySerial) {
  let devices = await listAllDevices();
  if (MAX_CLOUD_CAMERAS > 0 && devices.length > MAX_CLOUD_CAMERAS) {
    devices = devices.slice(0, MAX_CLOUD_CAMERAS);
  }
  return uniqueCloudCams(devices.map((dev) => deviceToWatchCam(dev, cfgBySerial)));
}

export function cloudOnlyMode() {
  if (process.env.WATCH_CLOUD_ONLY === "1") return true;
  if (process.env.WATCH_CLOUD_ONLY === "0") return false;
  const up = (process.env.WATCH_UPSTREAM_URL || process.env.LAN_BRIDGE_URL || "").trim();
  return Boolean(!up && ezvizCloudConfigured());
}

export function getCachedWatchSummary() {
  return {
    ipCameras: cache.ipCameras,
    cloudCameras: cache.cloudCameras,
    totalCameras: cache.cameras.length,
    cloudOnly: cloudOnlyMode(),
    devicesSource: cache.devicesSource,
    devicesSourceMode: watchDevicesSourceMode(),
    cacheAgeMs: cache.at ? Date.now() - cache.at : null,
    cacheMs: CACHE_MS,
  };
}

export async function refreshWatchCameras() {
  const srcMode = watchDevicesSourceMode();

  if (srcMode === "lan") {
    const staticCams = loadIpCameras().cameras.filter((c) => c.host);
    cache = {
      at: Date.now(),
      cameras: staticCams,
      cloudCameras: 0,
      ipCameras: staticCams.length,
      devicesSource: "lan",
    };
    return staticCams;
  }

  const cfgList = loadWatchConfig();
  const cfgBySerial = new Map(
    cfgList.map((c) => [String(c.deviceSerial).trim().toUpperCase(), c])
  );

  let cloudCams = [];
  let devicesSource = "none";

  if (ezvizCloudConfigured()) {
    if (srcMode === "config") {
      cloudCams = cloudCamsFromConfig(cfgList);
      devicesSource = "config";
    } else if (srcMode === "api") {
      cloudCams = await cloudCamsFromApi(cfgBySerial);
      devicesSource = "api";
    } else {
      try {
        cloudCams = await cloudCamsFromApi(cfgBySerial);
        devicesSource = "api";
      } catch (e) {
        if (isDevicesListQuotaError(e) && cfgList.length) {
          console.warn("watch devices API limit, config fallback:", e.message);
          cloudCams = cloudCamsFromConfig(cfgList);
          devicesSource = "config-fallback";
        } else {
          throw e;
        }
      }
    }
  } else if (cfgList.length) {
    cloudCams = cloudCamsFromConfig(cfgList);
    devicesSource = "config";
  }

  const staticCams = loadIpCameras().cameras;
  let merged;
  if (cloudOnlyMode() && cloudCams.length) {
    merged = cloudCams;
  } else {
    const cloudSerials = new Set(cloudCams.map((c) => c.deviceSerial));
    const ipLan = staticCams.filter((c) => c.host && c.type !== "ezviz");
    merged = [...cloudCams, ...ipLan];
    for (const c of staticCams) {
      if (c.deviceSerial && !cloudSerials.has(c.deviceSerial.toUpperCase())) {
        merged.push(c);
      }
    }
  }

  cache = {
    at: Date.now(),
    cameras: merged,
    cloudCameras: cloudCams.length,
    ipCameras: merged.filter((c) => c.host && c.host !== "ezviz-cloud").length,
    devicesSource,
  };
  return merged;
}

export async function getWatchCameras({ refresh = false } = {}) {
  const stale = !cache.at || Date.now() - cache.at > CACHE_MS;
  if (refresh || stale || !cache.cameras.length) {
    try {
      await refreshWatchCameras();
    } catch (e) {
      if (!cache.cameras.length) throw e;
    }
  }
  return cache.cameras;
}

export function findWatchCamera(id, cameras) {
  return cameras.find((c) => c.id === id);
}