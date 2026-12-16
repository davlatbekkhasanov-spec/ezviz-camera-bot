import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadIpCameras } from "./ip-cameras.mjs";
import { ezvizCloudConfigured, listAllDevices } from "./ezviz-cloud.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_MS = Number(process.env.WATCH_CAMERA_CACHE_MS || 300_000);

let cache = { at: 0, cameras: [], cloudCameras: 0, ipCameras: 0 };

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
    cacheAgeMs: cache.at ? Date.now() - cache.at : null,
  };
}

export async function refreshWatchCameras() {
  const cfgList = loadWatchConfig();
  const cfgBySerial = new Map(
    cfgList.map((c) => [String(c.deviceSerial).trim().toUpperCase(), c])
  );

  let cloudCams = [];
  if (ezvizCloudConfigured()) {
    const devices = await listAllDevices();
    const ids = new Set();
    for (const dev of devices) {
      let cam = deviceToWatchCam(dev, cfgBySerial);
      if (ids.has(cam.id)) {
        cam = {
          ...cam,
          id: `${cam.id}-${cam.deviceSerial.slice(-4).toLowerCase()}`,
        };
      }
      ids.add(cam.id);
      cloudCams.push(cam);
    }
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