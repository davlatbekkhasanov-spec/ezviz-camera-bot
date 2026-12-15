import DigestFetch from "digest-fetch";

const clients = new Map();

function credsFor(cam) {
  const user =
    (cam?.user || "").trim() ||
    (process.env.HIKVISION_USER || process.env.FACE_DEVICE_USER || "admin").trim();
  const pass =
    (cam?.password || "").trim() ||
    (process.env.HIKVISION_PASSWORD || process.env.FACE_DEVICE_PASSWORD || "").trim();
  return { user, pass };
}

function digestClient(user, pass) {
  const key = `${user}\0${pass}`;
  if (!clients.has(key)) {
    clients.set(key, new DigestFetch(user, pass, { fetch: globalThis.fetch }));
  }
  return clients.get(key);
}

export async function hikvisionSnapshot(cam) {
  const host = String(cam.host || "").trim();
  if (!host) throw new Error("host yo'q");
  const { user, pass } = credsFor(cam);
  if (!pass) throw new Error("HIKVISION_PASSWORD (yoki FACE_DEVICE_PASSWORD) kerak");

  const channel = Number(cam.channel || 102);
  const chCandidates = [...new Set([channel, 101, 102, 201, 1].filter(Boolean))];
  const paths = chCandidates.map((ch) => `/ISAPI/Streaming/channels/${ch}/picture`);
  const client = digestClient(user, pass);
  let lastErr = null;

  for (const p of paths) {
    try {
      const res = await client.fetch(`http://${host}${p}`, { method: "GET" });
      if (!res.ok) {
        lastErr = new Error(`ISAPI ${res.status}`);
        continue;
      }
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 200) {
        lastErr = new Error("bo'sh javob");
        continue;
      }
      const mime = ct.includes("jpeg") || ct.includes("jpg") ? "image/jpeg" : "image/jpeg";
      return { buf, mime };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("snapshot xato");
}