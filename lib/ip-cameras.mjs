import fs from "fs";
import path from "path";

export function loadIpCameras() {
  const file = (process.env.IP_CAMERAS_JSON || "config/ip-cameras.json").trim();
  const abs = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
  if (!fs.existsSync(abs)) {
    return { cameras: [] };
  }
  const raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  const list = Array.isArray(raw.cameras) ? raw.cameras : [];
  const cameras = list
    .filter((c) => c && c.enabled !== false && (c.host || c.ip))
    .map((c) => ({
      id: String(c.id || c.host || c.ip).trim(),
      label: String(c.label || c.id || c.host).trim(),
      host: String(c.host || c.ip).trim(),
      channel: Number(c.channel || 102),
      rtspUrl: c.rtspUrl ? String(c.rtspUrl).trim() : "",
    }));
  return { cameras };
}