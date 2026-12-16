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
    .filter((c) => c && c.enabled !== false && (c.host || c.ip || c.deviceSerial))
    .map((c) => ({
      id: String(c.id || c.host || c.ip || c.deviceSerial).trim(),
      label: String(c.label || c.id || c.host).trim(),
      type: (c.type || (c.deviceSerial ? "ezviz" : "ip")).trim(),
      host: String(c.host || c.ip || "").trim(),
      channel: Number(c.channel || 102),
      deviceSerial: c.deviceSerial ? String(c.deviceSerial).trim() : "",
      channelNo: Number(c.channelNo || c.channel || 1),
      rtspUrl: c.rtspUrl ? String(c.rtspUrl).trim() : "",
      user: c.user ? String(c.user).trim() : "",
      password: c.password ? String(c.password).trim() : "",
    }));
  return { cameras };
}