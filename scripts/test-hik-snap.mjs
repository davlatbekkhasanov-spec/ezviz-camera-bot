/** LAN: node scripts/test-hik-snap.mjs [host ...] */
import { loadIpCameras } from "../lib/ip-cameras.mjs";
import { hikvisionSnapshot } from "../lib/hik-snapshot.mjs";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m && process.env[m[1].trim()] === undefined) process.env[m[1].trim()] = m[2].trim();
  }
}

const hosts = process.argv.slice(2);
const { cameras } = loadIpCameras();
const list = hosts.length
  ? cameras.filter((c) => hosts.includes(c.host) || hosts.includes(c.id))
  : cameras.filter((c) => c.enabled !== false);

for (const cam of list) {
  try {
    const { buf } = await hikvisionSnapshot(cam);
    console.log(`OK ${cam.host} ${cam.label} bytes=${buf.length}`);
  } catch (e) {
    console.log(`FAIL ${cam.host} ${cam.label} ${e.message}`);
  }
}