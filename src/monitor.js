// Опитує батарею і графік, визначає "чи є світло", генерує події.
import { EventEmitter } from 'node:events';
import { FelicityClient } from './felicity.js';
import { fetchSchedule, scheduleNow } from './poe.js';
import * as store from './db.js';
import { config } from './config.js';
import { kyivDay, pad } from './time.js';

// Скільки поспіль однакових вимірів потрібно, щоб оголосити зміну світла
// (зникнення — суворіше, щоб разовий стрибок не давав хибне "світла немає")
const CONFIRM = { on: 2, off: 3 };
// Потужність (Вт), вище якої вважаємо, що батарея реально заряджається / розряджається
const POWER_EPS = 15;
const LIGHT_ON_W = 25;
// Від якого заряду батарея вважається "повною" (дрібні коливання ігноруються)
const FULL_SOC = 95;
// Падіння заряду (п.п.) за вікно, що означає розряд навіть при малій потужності
const SOC_DROP = 2;
const SOC_WINDOW_MS = 60 * 60 * 1000;

/** Стан для людей: дрібні коливання повної батареї — це "повна", а не "розряд". */
function normalizeState(r) {
  const p = r.power;
  if (p !== null && p >= LIGHT_ON_W) return 'charging';
  if (p !== null && p <= -config.lightOffW) return 'discharging';
  if (r.soc !== null && r.soc >= FULL_SOC) return 'full';
  return r.state;
}

/** Узгоджує збережений графік з поточною датою в Києві. null, якщо він застарів. */
function rollSchedule(sched) {
  if (!sched?.today || sched.queue !== config.queue) return null;
  const { y, m, d } = kyivDay(0);
  const today = `${y}-${pad(m)}-${pad(d)}`;
  if (sched.today.date === today) return sched;
  if (sched.tomorrow?.date === today) return { ...sched, today: sched.tomorrow, tomorrow: null };
  return null;
}

export class Monitor extends EventEmitter {
  constructor() {
    super();
    this.felicity = new FelicityClient(config.fsolar);
    this.battery = null;
    this.batteryError = null;
    this.schedule = null;
    this.scheduleError = null;

    const last = store.lastLightEvent();
    this.light = last ? last.type === 'light_on' : null; // підтверджений стан
    this.lightSince = last ? last.ts : null;
    this.lightSource = last ? 'history' : null;
    this.pending = { value: null, count: 0 };
    this.socHistory = [];

    this.notified = store.kvGet('notified') || {};

    // Останній успішний графік — щоб пережити перезапуск, коли сайт недоступний
    this.schedule = rollSchedule(store.kvGet('schedule'));
  }

  start() {
    const safe = (fn) => () => fn.call(this).catch((e) => console.error(e.message));
    safe(this.pollSchedule)().then(safe(this.pollBattery));
    setInterval(safe(this.pollBattery), config.batteryPollSec * 1000);
    setInterval(safe(this.pollSchedule), config.schedulePollMin * 60 * 1000);
    setInterval(() => this.checkUpcoming(), 60 * 1000);
    setInterval(() => store.prune(), 6 * 3600 * 1000);
  }

  /** Позачергове оновлення (напр. після пробудження Mac) */
  pollNow() {
    const log = (e) => console.error(e.message);
    this.pollSchedule().catch(log).then(() => this.pollBattery().catch(log));
  }

  async pollSchedule() {
    try {
      this.schedule = await fetchSchedule(config.queue);
      this.scheduleError = null;
      store.kvSet('schedule', this.schedule);
      this.checkScheduleChanges();
    } catch (e) {
      // лишаємо збережений графік, лише зсуваємо "завтра" на "сьогодні" після півночі
      this.schedule = rollSchedule(this.schedule);
      this.scheduleError = e.message;
      throw new Error(`Графік: ${e.message}`);
    }
  }

  async pollBattery() {
    if (!config.fsolar.email) {
      this.batteryError = 'FSolar не налаштовано (.env)';
      this.updateLight(null);
      return;
    }
    let r;
    try {
      r = await this.felicity.readBattery();
      this.battery = r;
      this.batteryError = null;
    } catch (e) {
      this.batteryError = e.message;
      this.updateLight(null);
      throw new Error(`Батарея: ${e.message}`);
    }
    r.state = normalizeState(r);
    const guess = this.guessLight(r);
    this.updateLight(guess);
    store.saveReading(r, this.light);
    this.checkLowSoc(r);
  }

  /**
   * Евристика "чи є світло" за батареєю.
   * Повна батарея при мережі не стоїть на нулі: BMS підзаряджає/балансує, і потужність
   * "гуляє" в межах ±20 Вт (bmsChargingState при цьому теж скаче). Тому дрібний розряд
   * ігноруємо. Реальне відключення = інвертор (~30–50 Вт власного споживання) + навантаження
   * тягнуть із батареї помітно більше, і заряд починає падати.
   */
  guessLight(r) {
    const now = Date.now();
    if (r.soc !== null) {
      this.socHistory.push({ ts: now, soc: r.soc });
      this.socHistory = this.socHistory.filter((x) => now - x.ts <= SOC_WINDOW_MS);
    }
    const p = r.power;
    if (p !== null && p <= -config.lightOffW) return false; // суттєвий розряд
    const maxSoc = Math.max(...this.socHistory.map((x) => x.soc));
    if (r.soc !== null && maxSoc - r.soc >= SOC_DROP && (p === null || p < 0)) return false; // заряд падає
    if (p !== null && p >= LIGHT_ON_W) return true; // реально заряджається
    if (r.soc !== null && r.soc >= FULL_SOC) return true; // повна, дрібні коливання = мережа тримає
    return null; // неоднозначно — лишаємо попередній стан
  }

  updateLight(guess) {
    if (guess === null) return;
    if (guess === this.light) {
      this.pending = { value: null, count: 0 };
      return;
    }
    if (this.pending.value === guess) this.pending.count++;
    else this.pending = { value: guess, count: 1 };

    if (this.pending.count >= CONFIRM[guess ? 'on' : 'off'] || this.light === null) {
      const prevSince = this.lightSince;
      const prev = this.light;
      this.light = guess;
      this.lightSince = Date.now();
      this.lightSource = 'battery';
      this.pending = { value: null, count: 0 };
      store.saveEvent(guess ? 'light_on' : 'light_off');
      if (prev !== null) {
        this.emit('light', { on: guess, prevDurationMs: prevSince ? Date.now() - prevSince : null });
      }
    }
  }

  markNotified(key) {
    this.notified[key] = Date.now();
    // чистимо старі ключі
    for (const [k, t] of Object.entries(this.notified)) if (Date.now() - t > 3 * 86400000) delete this.notified[k];
    store.kvSet('notified', this.notified);
  }

  checkUpcoming() {
    if (!this.schedule) return;
    const s = scheduleNow(this.schedule);
    const now = Date.now();
    if (s.nextOff) {
      const ms = s.nextOff.at.getTime() - now;
      const key = `off:${s.nextOff.at.toISOString()}`;
      if (ms > 0 && ms <= config.notifyBeforeMin * 60000 && !this.notified[key]) {
        this.markNotified(key);
        this.emit('upcoming', { type: 'off', at: s.nextOff.at, until: s.nextOff.until, inMs: ms });
      }
    }
    if (s.nextOn && this.light === false) {
      const ms = s.nextOn.at.getTime() - now;
      const key = `on:${s.nextOn.at.toISOString()}`;
      if (ms > 0 && ms <= 15 * 60000 && !this.notified[key]) {
        this.markNotified(key);
        this.emit('upcoming', { type: 'on', at: s.nextOn.at, inMs: ms });
      }
    }
  }

  /**
   * Новий або змінений графік/пояснення від обленерго → подія 'info'.
   * Запам'ятовуємо відбиток для кожної дати, щоб не дублювати після перезапуску.
   */
  checkScheduleChanges() {
    const sent = store.kvGet('infoSent') || {};
    let changed = false;
    for (const day of [this.schedule?.today, this.schedule?.tomorrow]) {
      if (!day?.published) continue;
      const sig = day.info + '|' + day.slots.map((x) => `${x.start}${x.status[1]}`).join(',');
      if (sent[day.date] === sig) continue;
      const updated = !!sent[day.date];
      sent[day.date] = sig;
      changed = true;
      this.emit('info', { day, updated });
    }
    if (changed) {
      const keep = new Set([this.schedule?.today?.date, this.schedule?.tomorrow?.date]);
      for (const d of Object.keys(sent)) if (!keep.has(d)) delete sent[d];
      store.kvSet('infoSent', sent);
    }
  }

  checkLowSoc(r) {
    if (r.soc === null) return;
    const key = 'lowsoc';
    if (r.soc <= config.lowSocPercent && r.state === 'discharging') {
      if (!this.notified[key]) {
        this.markNotified(key);
        this.emit('lowsoc', r);
      }
    } else if (r.soc > config.lowSocPercent + 10 && this.notified[key]) {
      delete this.notified[key];
      store.kvSet('notified', this.notified);
    }
  }

  /** Знімок для API / бота */
  snapshot() {
    const sch = this.schedule ? scheduleNow(this.schedule) : null;
    // якщо від батареї нічого не знаємо — підставляємо графік
    let light = this.light;
    let lightSource = this.lightSource;
    if (light === null && sch && sch.status !== 'unknown') {
      light = sch.status === 'on';
      lightSource = 'schedule';
    }

    const b = this.battery;
    let etaMs = null;
    if (b?.power && b.soc !== null && b.ratedWh) {
      const whLeft = b.remainingWh ?? (b.ratedWh * b.soc) / 100;
      if (b.state === 'discharging') etaMs = (whLeft / -b.power) * 3600000;
      else if (b.state === 'charging' && b.power > POWER_EPS) etaMs = ((b.ratedWh - whLeft) / b.power) * 3600000;
    }

    return {
      now: new Date().toISOString(),
      queue: config.queue,
      light: { on: light, since: this.lightSince ? new Date(this.lightSince).toISOString() : null, source: lightSource },
      battery: b ? { ...b, etaMs } : null,
      batteryError: this.batteryError,
      schedule: this.schedule
        ? {
            fetchedAt: this.schedule.fetchedAt,
            today: this.schedule.today,
            tomorrow: this.schedule.tomorrow,
            status: sch.status,
            currentUntil: sch.currentUntil,
            nextOff: sch.nextOff,
            nextOn: sch.nextOn,
            segments: sch.segments,
          }
        : null,
      scheduleError: this.scheduleError,
    };
  }
}
