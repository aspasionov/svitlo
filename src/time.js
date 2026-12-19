// Хелпери для часу в Europe/Kyiv незалежно від таймзони ПК.
const TZ = 'Europe/Kyiv';

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** Компоненти дати в Києві: {y, m, d, hh, mm, ss} */
export function kyivParts(date = new Date()) {
  const p = Object.fromEntries(partsFmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    y: +p.year,
    m: +p.month,
    d: +p.day,
    hh: +p.hour % 24,
    mm: +p.minute,
    ss: +p.second,
  };
}

/** Зсув Києва від UTC у мс на заданий момент. */
function offsetMs(date) {
  const p = kyivParts(date);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Київський локальний час -> Date. minutes може бути 1440 (кінець доби). */
export function kyivDate(y, m, d, minutes = 0) {
  const guess = new Date(Date.UTC(y, m - 1, d, 0, minutes));
  const off = offsetMs(guess);
  const res = new Date(guess.getTime() - off);
  // уточнення біля переходу на літній/зимовий час
  const off2 = offsetMs(res);
  return off2 === off ? res : new Date(guess.getTime() - off2);
}

/** {y,m,d} для сьогодні/завтра в Києві */
export function kyivDay(addDays = 0, now = new Date()) {
  const p = kyivParts(now);
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + addDays));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export const pad = (n) => String(n).padStart(2, '0');

export function fmtHM(date) {
  const p = kyivParts(date);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}

export function fmtDuration(ms) {
  const totalMin = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? `${h} год ${m} хв` : `${m} хв`;
}
