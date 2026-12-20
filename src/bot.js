import { Bot, InlineKeyboard } from 'grammy';
import { config } from './config.js';
import { isAllowed } from './auth.js';
import { fmtHM, fmtDuration } from './time.js';

const STATE_UA = { charging: 'заряджається ⚡', discharging: 'розряджається 🔻', idle: 'в очікуванні', full: 'повна ✓' };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hmMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const dayTitle = (date) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', weekday: 'long', day: 'numeric', month: 'long' });

/** Відключення черги за день: злиті діапазони */
function dayRanges(day) {
  if (!day.published) return 'графік не опубліковано';
  const off = day.slots.filter((x) => x.status !== 'on');
  if (!off.length) return 'відключень немає ✅';
  const ranges = [];
  for (const x of off) {
    const last = ranges[ranges.length - 1];
    if (last && last.end === x.start) last.end = x.end;
    else ranges.push({ ...x });
  }
  const total = off.reduce((a, x) => a + (x.end - x.start), 0);
  return ranges.map((r) => `⛔ ${hmMin(r.start)}–${hmMin(r.end)}`).join('\n') + `\n<i>без світла ≈ ${fmtDuration(total * 60000)}</i>`;
}

/** Повідомлення: пояснення від обленерго + відключення черги */
export function dayText(day, { header = '' } = {}) {
  const parts = [`📅 <b>${header}${dayTitle(day.date)}</b>`];
  if (day.info) parts.push(`📢 <b>Полтаваобленерго:</b>\n${esc(day.info)}`);
  parts.push(`<b>Черга ${config.queue}:</b>\n${dayRanges(day)}`);
  return parts.join('\n\n');
}

export function statusText(snap) {
  const lines = [];
  const l = snap.light;
  if (l.on === true) lines.push('💡 <b>Світло є</b>');
  else if (l.on === false) lines.push('🕯 <b>Світла немає</b>');
  else lines.push('❔ <b>Невідомо, чи є світло</b>');
  if (l.since) lines.push(`   уже ${fmtDuration(Date.now() - new Date(l.since).getTime())}`);
  if (l.source === 'schedule') lines.push('   <i>(за графіком — батарея не відповідає)</i>');

  const b = snap.battery;
  if (b) {
    lines.push('');
    lines.push(`🔋 <b>${b.soc ?? '?'}%</b> — ${STATE_UA[b.state] || b.state}`);
    if (b.power !== null) lines.push(`   потужність: ${Math.round(b.power)} Вт`);
    if (b.etaMs) lines.push(`   ${b.state === 'charging' ? 'до повного' : 'вистачить на'} ≈ ${fmtDuration(b.etaMs)}`);
  } else if (snap.batteryError) {
    lines.push('', `🔋 помилка: ${snap.batteryError}`);
  }

  const s = snap.schedule;
  if (s) {
    lines.push('', `📅 Черга ${snap.queue}`);
    if (s.nextOff) {
      const at = new Date(s.nextOff.at);
      lines.push(`   ⛔ вимкнення о <b>${fmtHM(at)}</b> (через ${fmtDuration(at - Date.now())}) до ${fmtHM(new Date(s.nextOff.until))}`);
    }
    if (s.nextOn) {
      const at = new Date(s.nextOn.at);
      lines.push(`   ✅ увімкнення о <b>${fmtHM(at)}</b> (через ${fmtDuration(at - Date.now())})`);
    }
    if (!s.nextOff && !s.nextOn) lines.push('   змін не заплановано');
    if (s.tomorrow && !s.tomorrow.published) lines.push('   графік на завтра ще не опубліковано');
  }
  return lines.join('\n');
}

export function createBot(monitor) {
  if (!config.botToken) {
    console.warn('BOT_TOKEN не задано — бот вимкнено');
    return null;
  }
  const bot = new Bot(config.botToken);
  let webAppUrl = config.publicUrl || null;

  const keyboard = () => (webAppUrl ? new InlineKeyboard().webApp('📊 Відкрити панель', webAppUrl) : undefined);

  // Пропускаємо далі тільки дозволених
  bot.use(async (ctx, next) => {
    const id = ctx.from?.id;
    if (id && isAllowed(id)) return next();
    if (ctx.message) {
      await ctx.reply(
        `⛔ Доступ закрито.\nТвій Telegram ID: <code>${id}</code>\nДодай його в ALLOWED_USER_IDS у .env і перезапусти сервер.`,
        { parse_mode: 'HTML' }
      );
    }
  });

  bot.command('start', (ctx) =>
    ctx.reply('Привіт! Я стежу за світлом і батареєю вдома.\n/status — поточний стан', { reply_markup: keyboard() })
  );
  bot.command(['status', 's'], (ctx) =>
    ctx.reply(statusText(monitor.snapshot()), { parse_mode: 'HTML', reply_markup: keyboard() })
  );
  bot.command('schedule', (ctx) => {
    const s = monitor.schedule;
    if (!s) return ctx.reply('Графік ще не завантажено');
    const days = [
      dayText(s.today, { header: 'Сьогодні, ' }),
      s.tomorrow ? dayText(s.tomorrow, { header: 'Завтра, ' }) : null,
    ].filter(Boolean);
    return ctx.reply(days.join('\n\n━━━━━━━━━━\n\n'), { parse_mode: 'HTML' });
  });

  const broadcast = (text) =>
    Promise.all(
      config.allowedUserIds.map((id) =>
        bot.api.sendMessage(id, text, { parse_mode: 'HTML', reply_markup: keyboard() }).catch((e) => console.error('TG:', e.message))
      )
    );

  if (config.notifyLight) {
    monitor.on('light', ({ on, prevDurationMs }) => {
      const dur = prevDurationMs ? `\n(${on ? 'не було' : 'було'} ${fmtDuration(prevDurationMs)})` : '';
      broadcast(on ? `💡 <b>Світло з'явилося!</b>${dur}` : `🕯 <b>Світло зникло</b>${dur}`);
    });
  }
  monitor.on('upcoming', ({ type, at, until, inMs }) => {
    if (type === 'off')
      broadcast(`⏰ Через ${fmtDuration(inMs)} (о ${fmtHM(at)}) вимкнення за графіком до ${fmtHM(until)}`);
    else broadcast(`⏰ Через ${fmtDuration(inMs)} (о ${fmtHM(at)}) мають увімкнути світло`);
  });
  monitor.on('lowsoc', (b) => broadcast(`🪫 Батарея ${b.soc}% і розряджається`));
  // Новий/змінений графік і пояснення від обленерго
  monitor.on('info', ({ day, updated }) => {
    const isTomorrow = day.date === monitor.schedule?.tomorrow?.date;
    const header = (updated ? '🔄 Оновлено · ' : '') + (isTomorrow ? 'Завтра, ' : 'Сьогодні, ');
    broadcast(dayText(day, { header }));
  });

  bot.catch((err) => console.error('Bot error:', err.message));

  return {
    bot,
    async start() {
      await bot.api.setMyCommands([
        { command: 'status', description: 'Поточний стан' },
        { command: 'schedule', description: 'Графік на сьогодні/завтра' },
      ]);
      bot.start({ drop_pending_updates: true, onStart: (me) => console.log(`Бот: @${me.username}`) });
    },
    /** Оновити URL Mini App (кнопка меню для кожного дозволеного користувача) */
    async setWebAppUrl(url) {
      webAppUrl = url;
      for (const id of config.allowedUserIds) {
        await bot.api
          .setChatMenuButton({ chat_id: id, menu_button: { type: 'web_app', text: 'Є Світло?', web_app: { url } } })
          .catch((e) => console.error('setChatMenuButton:', e.message));
      }
    },
  };
}
