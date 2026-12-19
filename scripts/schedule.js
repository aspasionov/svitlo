// Перевірка парсера графіка: npm run schedule [-- 2.1]
import { fetchSchedule, scheduleNow } from '../src/poe.js';
import { fmtHM } from '../src/time.js';

const queue = process.argv[2] || process.env.POE_QUEUE || '1.1';
const sched = await fetchSchedule(queue);

for (const day of [sched.today, sched.tomorrow]) {
  if (!day) continue;
  console.log(`\n== ${day.date} (черга ${queue}) ${day.published ? '' : '— графік не опубліковано'}`);
  if (day.info) console.log(day.info);
  const off = day.slots.filter((s) => s.status !== 'on');
  const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  console.log(off.map((s) => `${hm(s.start)}–${hm(s.end)} ${s.status}`).join('\n') || 'відключень немає');
}

const now = scheduleNow(sched);
console.log('\nЗараз за графіком:', now.status, now.currentUntil ? `до ${fmtHM(now.currentUntil)}` : '');
if (now.nextOff) console.log('Наступне вимкнення:', now.nextOff.at.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' }));
if (now.nextOn) console.log('Наступне увімкнення:', now.nextOn.at.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' }));
