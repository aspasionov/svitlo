// Опитує батарею і графік, визначає "чи є світло", генерує події.
import { EventEmitter } from 'node:events';
import { FelicityClient } from './felicity.js';
import { fetchSchedule, scheduleNow } from './poe.js';
import * as store from './db.js';
import { config } from './config.js';
import { kyivDay, pad } from './time.js';

// Скільки поспіль однакових вимірів потрібно, щоб оголосити зміну світла
const CONFIRM_READINGS = 2;
// Потужність (Вт), вище якої вважаємо, що батарея реально заряджається / розряджається
const POWER_EPS = 15;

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
      this.checkTomorrowPublished();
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
    const guess = this.guessLight(r);
    this.updateLight(guess);
    store.saveReading(r, this.light);
    this.checkLowSoc(r);
  }

  /**
   * Евристика: світло є, якщо батарея заряджається (або стоїть повна без розряду),
   * немає — якщо розряджається. Інакше null (невідомо).
   * Must PV1800 у режимі байпасу живить навантаження з мережі, тож розряд = мережі немає.
   */
  guessLight(r) {
    if (r.state === 'charging' || (r.power !== null && r.power > POWER_EPS)) return true;
    if (r.state === 'discharging' || (r.power !== null && r.power < -POWER_EPS)) return false;
    if (r.soc !== null && r.soc >= 99) return this.light ?? true; // повна і не розряджається
    return null;
  }

  updateLight(guess) {
    if (guess === null) return;
    if (guess === this.light) {
      this.pending = { value: null, count: 0 };
      return;
    }
    if (this.pending.value === guess) this.pending.count++;
    else this.pending = { value: guess, count: 1 };

    if (this.pending.count >= CONFIRM_READINGS || this.light === null) {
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

  checkTomorrowPublished() {
    const t = this.schedule?.tomorrow;
    if (!t?.published) return;
    const key = `tomorrow:${t.date}`;
    if (this.notified[key]) return;
    this.markNotified(key);
    this.emit('tomorrow', t);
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
      if (b.power < -POWER_EPS) etaMs = (whLeft / -b.power) * 3600000;
      else if (b.power > POWER_EPS) etaMs = ((b.ratedWh - whLeft) / b.power) * 3600000;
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
