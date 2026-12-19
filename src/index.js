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

const monitor = new Monitor();
monitor.start();
startServer(monitor);

const bot = createBot(monitor);
if (bot) await bot.start();

let url = config.publicUrl;
if (!url && !config.devNoAuth) {
  try {
    ({ url } = await startQuickTunnel(config.port));
    console.log(`Тунель: ${url}`);
  } catch (e) {
    console.error(e.message);
  }
}
if (url && bot) await bot.setWebAppUrl(url);
