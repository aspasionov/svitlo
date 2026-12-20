import { config } from './config.js';
import { Monitor } from './monitor.js';
import { startServer } from './server.js';
import { createBot } from './bot.js';
import { startQuickTunnel } from './tunnel.js';

if (config.devNoAuth && config.publicUrl) {
  console.error('DEV_NO_AUTH=1 разом з PUBLIC_URL відкриє дані всім. Вимкни одне з двох.');
  process.exit(1);
}
if (config.devNoAuth) {
  console.warn('⚠️  DEV_NO_AUTH=1: API відкрите без авторизації. Тунель не запускається.');
}

const ts = () => new Date().toLocaleString('uk-UA', { timeZone: config.tz });

const monitor = new Monitor();
monitor.start();
startServer(monitor);

const bot = createBot(monitor);
if (bot) await bot.start();

let url = config.publicUrl;
let quickTunnel = false;
if (!url && !config.devNoAuth) {
  try {
    const t = await startQuickTunnel(config.port);
    url = t.url;
    quickTunnel = true;
    console.log(`Тунель: ${url}`);
    // cloudflared впав → виходимо, launchd (KeepAlive) перезапустить усе з новим тунелем
    t.proc.on('exit', () => {
      console.error(`[${ts()}] cloudflared завершився — перезапуск сервісу`);
      process.exit(1);
    });
  } catch (e) {
    console.error(e.message);
  }
}
if (url && bot) await bot.setWebAppUrl(url);

// ---- Пробудження після сну (відкрив кришку) ----
// Таймери під час сну стоять, тож великий стрибок часу = Mac прокинувся.
const TICK_MS = 10_000;
let lastTick = Date.now();
let wokeAt = 0;
setInterval(() => {
  const now = Date.now();
  const gap = now - lastTick;
  lastTick = now;
  if (gap > TICK_MS + 50_000) {
    wokeAt = now;
    console.log(`[${ts()}] Прокинувся після сну (${Math.round(gap / 60000)} хв) — оновлюю дані`);
    // мережа після пробудження з'являється не одразу
    setTimeout(() => monitor.pollNow(), 15_000);
  }
}, TICK_MS);

// ---- Сторож тунелю: якщо публічний URL не відповідає — перезапуск ----
if (quickTunnel) {
  const MAX_FAILS = 3;
  let fails = 0;
  setInterval(async () => {
    if (Date.now() - wokeAt < 30_000) return; // даємо мережі піднятися після сну
    try {
      const r = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      fails = 0;
    } catch (e) {
      fails++;
      console.error(`[${ts()}] Тунель не відповідає (${fails}/${MAX_FAILS}): ${e.cause?.code || e.message}`);
      if (fails >= MAX_FAILS) {
        console.error(`[${ts()}] Перезапуск сервісу для нового тунелю`);
        process.exit(1);
      }
    }
  }, 60_000);
}
