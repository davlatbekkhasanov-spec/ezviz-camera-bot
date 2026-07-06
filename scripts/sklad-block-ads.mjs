/**
 * Sklad serverda BOT-MARKET webhookini o'chirish + bot qayta ishga tushirish.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { connect, resolveHost, run, restartBotViaTask, uploadMany, SKLAD } from "./lib/sklad-ssh.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const host = await resolveHost();
console.log("=== Reklamalarni bloklash (webhook o'chirish) ===");
console.log("Server:", host);

const conn = await connect(host);
try {
  await uploadMany(conn, [
    {
      local: path.join(root, "lib", "telegram-webhook.mjs"),
      remote: `${SKLAD.remoteRoot}/lib/telegram-webhook.mjs`,
    },
    {
      local: path.join(root, "lib", "telegram-bot.mjs"),
      remote: `${SKLAD.remoteRoot}/lib/telegram-bot.mjs`,
    },
    {
      local: path.join(root, "scripts", "clear-telegram-webhook.mjs"),
      remote: `${SKLAD.remoteRoot}/scripts/clear-telegram-webhook.mjs`,
    },
  ]);

  console.log("\nWebhook tekshiruvi...");
  const raw = await run(
    conn,
    `cd /d ${SKLAD.remoteRoot.replace(/\//g, "\\")} && node scripts/clear-telegram-webhook.mjs`,
    60000
  );
  console.log(raw);

  console.log("\nBot qayta ishga tushirilmoqda...");
  await restartBotViaTask(conn);
  await new Promise((r) => setTimeout(r, 20000));
  console.log("HEALTH:", await run(conn, "curl -s http://127.0.0.1:8080/health", 20000));
} finally {
  conn.end();
}
