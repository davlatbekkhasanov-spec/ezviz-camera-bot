/** RTSP → ffmpeg HLS (LAN jonli /watch). */

import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import { rtspCandidates } from "./rtsp-url.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sessions = new Map();

function ffmpegBin() {
  const local = path.join(__dirname, "..", "tools", "ffmpeg", "ffmpeg.exe");
  if (fs.existsSync(local)) return local;
  if (ffmpegInstaller?.path) return ffmpegInstaller.path;
  return process.env.FFMPEG_PATH || "ffmpeg";
}

function hlsRoot() {
  const base = process.env.DATA_DIR || path.join(__dirname, "..", "data");
  const dir = path.join(base, "hls");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function camDir(camId) {
  const safe = String(camId).replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = path.join(hlsRoot(), safe);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function stopSession(camId) {
  const s = sessions.get(camId);
  if (!s) return;
  try {
    s.proc.kill("SIGTERM");
  } catch {
    /* */
  }
  sessions.delete(camId);
}

function startFfmpeg(camId, rtspUrl) {
  stopSession(camId);
  const dir = camDir(camId);
  const playlist = path.join(dir, "index.m3u8");
  for (const f of fs.readdirSync(dir)) {
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      /* */
    }
  }

  const args = [
    "-nostdin",
    "-loglevel",
    "error",
    "-rtsp_transport",
    "tcp",
    "-i",
    rtspUrl,
    "-an",
    "-c:v",
    "copy",
    "-f",
    "hls",
    "-hls_time",
    "2",
    "-hls_list_size",
    "6",
    "-hls_flags",
    "delete_segments+append_list+omit_endlist+program_date_time",
    "-hls_segment_filename",
    path.join(dir, "seg_%03d.ts"),
    playlist,
  ];

  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin(), args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    let settled = false;
    const failTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      stopSession(camId);
      reject(new Error(err.slice(-240) || "ffmpeg boshlanmadi"));
    }, 18_000);

    proc.stderr.on("data", (c) => {
      err += c.toString();
    });
    proc.on("error", (e) => {
      clearTimeout(failTimer);
      if (!settled) {
        settled = true;
        reject(e);
      }
    });
    proc.on("close", (code) => {
      if (sessions.get(camId)?.proc === proc) sessions.delete(camId);
      if (!settled && code !== 0) {
        settled = true;
        clearTimeout(failTimer);
        reject(new Error(err.slice(-240) || `ffmpeg ${code}`));
      }
    });

    const poll = setInterval(() => {
      if (settled) {
        clearInterval(poll);
        return;
      }
      if (fs.existsSync(playlist) && fs.statSync(playlist).size > 20) {
        settled = true;
        clearTimeout(failTimer);
        clearInterval(poll);
        sessions.set(camId, { proc, rtspUrl, dir, startedAt: Date.now() });
        resolve({ playlist, dir });
      }
    }, 400);
  });
}

export async function ensureLanHlsStream(cam) {
  const camId = cam.id;
  const existing = sessions.get(camId);
  if (existing?.proc && !existing.proc.killed) {
    const playlist = path.join(existing.dir, "index.m3u8");
    if (fs.existsSync(playlist)) {
      return {
        playlistUrl: `/hls/${encodeURIComponent(camId)}/index.m3u8`,
        expiresAt: Date.now() + 3_600_000,
      };
    }
  }

  const urls = rtspCandidates(cam);
  let lastErr = null;
  for (const url of urls) {
    try {
      await startFfmpeg(camId, url);
      return {
        playlistUrl: `/hls/${encodeURIComponent(camId)}/index.m3u8`,
        expiresAt: Date.now() + 3_600_000,
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("RTSP ulanmadi");
}

export function hlsFilePath(camId, fileName) {
  const safe = String(camId).replace(/[^a-zA-Z0-9_-]/g, "_");
  const base = path.join(hlsRoot(), safe);
  const resolved = path.resolve(base, fileName);
  if (!resolved.startsWith(path.resolve(base))) return null;
  return resolved;
}

export function stopAllHls() {
  for (const id of [...sessions.keys()]) stopSession(id);
}