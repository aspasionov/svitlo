const env = process.env;

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  botToken: env.BOT_TOKEN || '',
  allowedUserIds: (env.ALLOWED_USER_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number),

  fsolar: {
    email: env.FSOLAR_EMAIL || '',
    password: env.FSOLAR_PASSWORD || '',
    deviceSn: env.FSOLAR_DEVICE_SN || '',
  },

  queue: env.POE_QUEUE || '1.1',

  port: num(env.PORT, 8787),
  host: env.HOST || '127.0.0.1',
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  batteryPollSec: num(env.BATTERY_POLL_SEC, 60),
  schedulePollMin: num(env.SCHEDULE_POLL_MIN, 10),

  // Розряд (Вт), з якого вважаємо, що світла немає. Повна батарея при мережі "гуляє" ±20 Вт.
  lightOffW: num(env.LIGHT_OFF_W, 40),
  notifyLight: env.NOTIFY_LIGHT === '1',
  notifyBeforeMin: num(env.NOTIFY_BEFORE_MIN, 30),
  lowSocPercent: num(env.LOW_SOC_PERCENT, 20),

  devNoAuth: env.DEV_NO_AUTH === '1',
  tz: 'Europe/Kyiv',
};
