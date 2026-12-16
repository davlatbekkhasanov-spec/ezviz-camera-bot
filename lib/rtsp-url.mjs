/** RTSP URL nomzodlari — Xiaomi / Hik (parol faqat env yoki cam maydonidan). */

export function cameraCreds(cam) {
  const user =
    (cam?.user || "").trim() ||
    (process.env.MI_CAMERA_USER || process.env.HIKVISION_USER || process.env.FACE_DEVICE_USER || "admin").trim();
  const pass =
    (cam?.password || "").trim() ||
    (process.env.MI_CAMERA_PASSWORD || process.env.HIKVISION_PASSWORD || process.env.FACE_DEVICE_PASSWORD || "").trim();
  return { user, pass };
}

function enc(s) {
  return encodeURIComponent(String(s));
}

export function rtspCandidates(cam, { channel = 101 } = {}) {
  const host = String(cam.host || cam.ip || "").trim();
  if (!host) return [];
  const { user, pass } = cameraCreds(cam);
  const auth = pass ? `${enc(user)}:${enc(pass)}@` : `${enc(user)}@`;
  const plainAuth = pass ? `${user}:${pass}@` : `${user}@`;

  if (cam.rtspUrl) return [cam.rtspUrl];

  const type = String(cam.type || cam.vendor || "ip").toLowerCase();
  const xiaomi =
    type === "xiaomi" || type === "mi" || String(cam.label || "").toLowerCase().startsWith("mi-");

  const list = [];
  if (xiaomi) {
    list.push(
      `rtsp://${auth}${host}:554/live/ch0`,
      `rtsp://${auth}${host}:554/live/ch00_0`,
      `rtsp://${auth}${host}:8554/live/ch00_0`,
      `rtsp://${plainAuth}${host}:554/unicast`,
      `rtsp://${auth}${host}:554/stream1`,
      `rtsp://${auth}${host}:554/stream2`
    );
  }
  for (const ch of [channel, 102, 101, 1]) {
    list.push(`rtsp://${auth}${host}:554/Streaming/Channels/${ch}`);
  }
  list.push(
    `rtsp://${plainAuth}${host}:554/h264/ch1/main/av_stream`,
    `rtsp://${plainAuth}${host}:554/cam/realmonitor?channel=1&subtype=1`
  );
  return [...new Set(list)];
}