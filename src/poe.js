// Графік погодинних відключень Полтаваобленерго (poe.pl.ua).
// Офіційного API немає: сайт сам вантажить HTML-фрагмент з
// POST /customs/newgpv-info.php  (form: seldate={"date_in":"DD-MM-YYYY"}).
// У таблиці кожна півгодинна клітинка має title виду
//   "1.1: 01:00–01:30 — «Вимкнено», електроенергія відсутня"
// і клас gpv-s1 (є світло) / gpv-s2 (немає) / gpv-s3 (перемикання, може не бути).
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { kyivDate, kyivDay, pad } from './time.js';

const ENDPOINT = 'https://www.poe.pl.ua/customs/newgpv-info.php';

// poe.pl.ua блокує закордонні IP. POE_PROXY=http://user:pass@host:port —
// HTTP(S)-проксі з українським IP, лише для запитів до обленерго.
const PROXY_URL = process.env.POE_PROXY || '';
const dispatcher = PROXY_URL ? new ProxyAgent(PROXY_URL) : undefined;
export const proxyEnabled = !!dispatcher;

function maskProxy(u) {
  try {
    const x = new URL(u);
    return `${x.protocol}//${x.username ? '***@' : ''}${x.host}`;
  } catch {
    return '(некоректний POE_PROXY)';
  }
}
if (PROXY_URL) console.log(`Графік: через проксі ${maskProxy(PROXY_URL)}`);

const STATUS_BY_CLASS = { 'gpv-s1': 'on', 'gpv-s2': 'off', 'gpv-s3': 'maybe' };

const decodeEntities = (s) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

const toMin = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
};

/** Розбір HTML-відповіді для потрібної черги. Повертає null, якщо таблиці немає. */
export function parseSchedule(html, queue) {
  const slots = new Map();
  const re = /<td class="gpv-c ([^"]*)" title="(\d\.\d): (\d{2}:\d{2})[–-](\d{2}:\d{2})/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[2] !== queue) continue;
    const cls = m[1].split(/\s+/).find((c) => STATUS_BY_CLASS[c]);
    if (!cls) continue;
    const start = toMin(m[3]);
    let end = toMin(m[4]);
    if (end === 0) end = 1440;
    if (!slots.has(start)) slots.set(start, { start, end, status: STATUS_BY_CLASS[cls] });
  }
  if (!slots.size) return null;
  return [...slots.values()].sort((a, b) => a.start - b.start);
}

/** Текст-пояснення зверху ("з 00:00 по 06:00 застосовується ГПВ в обсязі 1.5 черги") */
export function parseInfo(html) {
  const m = html.match(/<div class="gpvinfodetail">([\s\S]*?)<p class="gpv-title">/);
  if (!m) return '';
  return decodeEntities(
    m[1]
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/[ \t]+/g, ' ')
  )
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n');
}

export async function fetchDay({ y, m, d }, queue) {
  const dateIn = `${pad(d)}-${pad(m)}-${y}`;
  const body = new URLSearchParams({ seldate: JSON.stringify({ date_in: dateIn }) });
  let res;
  try {
    res = await undiciFetch(ENDPOINT, {
      method: 'POST',
      body,
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': 'Mozilla/5.0 (svitlo-watch)',
        Referer: 'https://www.poe.pl.ua/',
      },
      dispatcher,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    const deep = e.cause?.cause?.message || '';
    const proxyStatus = deep.match(/Proxy response \((\d+)\)/)?.[1];
    let why = e.cause?.code || e.cause?.message || e.name || e.message;
    let hint = '';
    if (proxyStatus === '407') {
      why = 'проксі 407';
      hint = ' — неправильний логін/пароль у POE_PROXY';
    } else if (proxyStatus) {
      why = `проксі ${proxyStatus}`;
      hint = ' — проксі відмовив у з\'єднанні';
    } else if (dispatcher && /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/.test(String(why))) {
      hint = ' — проксі недоступний, перевір POE_PROXY';
    } else if (!dispatcher && /timeout|ETIMEDOUT|ECONNRESET|UND_ERR_CONNECT/i.test(String(why))) {
      hint = ' — сайт, ймовірно, блокує закордонні IP; задай POE_PROXY';
    }
    throw new Error(`poe.pl.ua недоступний (${why})${hint}`);
  }
  if (!res.ok) throw new Error(`poe.pl.ua HTTP ${res.status}`);
  const html = await res.text();
  const slots = parseSchedule(html, queue);
  return {
    date: `${y}-${pad(m)}-${pad(d)}`,
    published: !!slots,
    info: parseInfo(html),
    // якщо графіка немає — вважаємо, що відключень не планується
    slots: slots || [],
  };
}

/** Сьогодні + завтра. Завтра може бути ще не опубліковано. */
export async function fetchSchedule(queue) {
  const today = kyivDay(0);
  const tomorrow = kyivDay(1);
  const [t, n] = await Promise.all([
    fetchDay(today, queue),
    fetchDay(tomorrow, queue).catch(() => null),
  ]);
  return { queue, fetchedAt: new Date().toISOString(), today: t, tomorrow: n };
}

/**
 * Злиті сегменти з абсолютним часом: [{status, from: Date, to: Date}].
 * Неопубліковані дні = 'unknown' (для сьогодні — 'on').
 */
export function buildTimeline(schedule) {
  const segs = [];
  const addDay = (day, fallback) => {
    if (!day) return;
    const [y, m, d] = day.date.split('-').map(Number);
    const slots = day.slots.length ? day.slots : [{ start: 0, end: 1440, status: fallback }];
    for (const s of slots) {
      const from = kyivDate(y, m, d, s.start);
      const to = kyivDate(y, m, d, s.end);
      const last = segs[segs.length - 1];
      if (last && last.status === s.status && last.to.getTime() === from.getTime()) last.to = to;
      else segs.push({ status: s.status, from, to });
    }
  };
  addDay(schedule.today, 'on');
  addDay(schedule.tomorrow, schedule.tomorrow?.published ? 'on' : 'unknown');
  return segs;
}

/** Поточний стан за графіком і найближча зміна. */
export function scheduleNow(schedule, now = new Date()) {
  const segs = buildTimeline(schedule);
  const t = now.getTime();
  const idx = segs.findIndex((s) => s.from.getTime() <= t && t < s.to.getTime());
  const current = idx >= 0 ? segs[idx] : null;

  // "Вимкнення" = будь-який не-'on' сегмент після 'on'; "увімкнення" = перший 'on'.
  let nextOff = null;
  let nextOn = null;
  for (let i = Math.max(idx, 0) + (idx >= 0 ? 1 : 0); i < segs.length; i++) {
    const s = segs[i];
    if (s.from.getTime() <= t) continue;
    if (!nextOff && (s.status === 'off' || s.status === 'maybe')) nextOff = s;
    if (!nextOn && s.status === 'on') nextOn = s;
    if (nextOff && nextOn) break;
  }
  return {
    status: current?.status ?? 'unknown',
    currentUntil: current?.to ?? null,
    nextOff: nextOff ? { at: nextOff.from, until: nextOff.to, status: nextOff.status } : null,
    nextOn: nextOn ? { at: nextOn.from } : null,
    segments: segs,
  };
}
