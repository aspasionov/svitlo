// Клієнт хмари Felicity Solar (застосунок FSolar).
// Неофіційний API, протокол взято з open-source проєкту
// https://github.com/RicardoSantos/mcp-fsolar (MIT). Може змінитися без попередження.
import crypto from 'node:crypto';

const HOSTS = {
  INT: 'https://shine-api.felicitysolar.com',
  EU: 'https://shine-api-eu.felicitysolar.com',
};
const APP_VERSION = '4.1.13';

// RSA-ключ, яким застосунок шифрує пароль (base64 від PEM)
const RSA_PUB = Buffer.from(
  'LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUFuQUpFNjhwaldabXRTZzZaSnM5RgpadWdKWEM2YkJTbHVUVzZtSnR0T0xPYWxqcmRFclZuTTVETk4rWUZ6cEI5cEF5c1RFcmpZMWJuU1Z1RXdRU3dwCnRucVVqaTdDaDJxTWoybiswZUNwOHA2dnRTaDcvdEZyMnVsOG5EUnRrb3N3TEFOQUl3dFVrL0c4NWlwTXBtWTEKVzY0MkxJbW5FSm1Ha2tkZGxiamJqeEpUWldSNWhjL2Q5Y1BXYitBUjc3THhGRnJNaWszYys0NHYxa1FsSVBGUAo2RWpJYk92dC9MdjdmSFdEOUpJL1l6TjR5MWdLN0MvVlFkTkd1aWtReU5nKzVXM3JnOWVjWWY5STV1TEFRd1kKL2h4ZUkzbGJOc0VyZWJxS2UyRWJKOEF3Y05JQzBsREJ6NTNTcTBNTDg5UWFwRXV5M2ZCK3VwdWN0eExVTFZEQwpiTndJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0t',
  'base64'
).toString();

const TOKEN_TTL_MS = 6 * 3600 * 1000;

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

function utcDateStr(d = new Date()) {
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

export class FelicityClient {
  constructor({ email, password, deviceSn }) {
    this.email = email;
    this.password = password;
    this.deviceSn = deviceSn || '';
    this.node = 'INT';
    this.token = null;
    this.tokenAt = 0;
    this.device = null;
  }

  get baseUrl() {
    return HOSTS[this.node];
  }

  headers() {
    return { source: 'ANDROID', version: APP_VERSION, Node: this.node, lang: 'en_US' };
  }

  async raw(path, body, { auth = true } = {}) {
    const res = await fetch(this.baseUrl + path, {
      method: 'POST',
      headers: {
        ...this.headers(),
        'Content-Type': 'application/json',
        ...(auth && this.token ? { Authorization: `Bearer_${this.token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`FSolar ${path}: HTTP ${res.status}, не JSON: ${text.slice(0, 200)}`);
    }
    return json;
  }

  async login() {
    const encPass = crypto
      .publicEncrypt({ key: RSA_PUB, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(this.password))
      .toString('base64');
    const body = { userName: this.email, password: encPass, version: APP_VERSION };

    let lastErr;
    for (const node of ['INT', 'EU']) {
      this.node = node;
      const r = await this.raw('/app/base/userlogin', body, { auth: false });
      if (r.code === 200) {
        let tok = r.data?.token ?? r.data?.data?.token ?? r.data;
        if (typeof tok !== 'string') throw new Error('FSolar: токен не знайдено у відповіді логіну');
        this.token = tok.replace(/^Bearer_/, '');
        this.tokenAt = Date.now();
        return;
      }
      lastErr = `${r.code} ${r.message || ''}`;
    }
    this.token = null;
    throw new Error(`FSolar логін не вдався: ${lastErr}`);
  }

  async call(path, body) {
    if (!this.token || Date.now() - this.tokenAt > TOKEN_TTL_MS) await this.login();
    let r = await this.raw(path, body);
    const authFail = r.code === 401 || r.code === 403 || /token|auth|expired/i.test(r.message || '');
    if (r.code !== 200 && authFail) {
      await this.login();
      r = await this.raw(path, body);
    }
    if (r.code !== 200) throw new Error(`FSolar ${path}: ${r.code} ${r.message || ''}`);
    return r.data;
  }

  async listDevices() {
    const all = [];
    for (let pageNum = 1; pageNum < 20; pageNum++) {
      const data = await this.call('/app/device/list_device_all_type', { pageNum, pageSize: 100 });
      const list = data?.dataList || [];
      all.push(...list);
      if (list.length < 100) break;
    }
    return all;
  }

  async pickBattery() {
    if (this.device) return this.device;
    const devices = await this.listDevices();
    const batteries = devices.filter((d) => d.deviceType === 'BP');
    const dev =
      (this.deviceSn && devices.find((d) => d.deviceSn === this.deviceSn)) || batteries[0] || devices[0];
    if (!dev) throw new Error('FSolar: в акаунті не знайдено жодного пристрою');
    this.device = dev;
    return dev;
  }

  async snapshot(dev) {
    return this.call('/app/device/get_device_snapshot', {
      deviceSn: dev.deviceSn,
      deviceType: dev.deviceType || 'BP',
      dateStr: utcDateStr(),
    });
  }

  /** Нормалізований стан батареї */
  async readBattery() {
    const dev = await this.pickBattery();
    const s = (await this.snapshot(dev)) || {};
    const power = num(s.bmsPower) ?? num(dev.bmsPower);
    const cs = num(s.bmsChargingState);
    let state = 'idle';
    if (cs === 1) state = 'charging';
    else if (cs === 2) state = 'discharging';
    else if (power !== null && power > 15) state = 'charging';
    else if (power !== null && power < -15) state = 'discharging';

    const temps = (Array.isArray(s.cellTempList) ? s.cellTempList : []).map(num).filter((t) => t !== null && t < 200);

    // Хмара віддає ємність у кВт·год (напр. 5 для 24 В × 200 А·год), а не у Вт·год.
    // Значення < 100 — це кВт·год; залишок тоді в тих самих одиницях.
    const ratedRaw = num(s.ratedEnergy) ?? num(dev.battCapacity);
    const remainingRaw = num(s.remainingBatteryEnergy) ?? num(s.remainingBatteryEnergy1);
    const isKwh = ratedRaw !== null && ratedRaw > 0 && ratedRaw < 100;
    const ratedWh = ratedRaw === null ? null : isKwh ? ratedRaw * 1000 : ratedRaw;
    let remainingWh = remainingRaw === null ? null : isKwh ? remainingRaw * 1000 : remainingRaw;
    if (remainingWh !== null && ratedWh !== null && remainingWh > ratedWh * 1.05) remainingWh = null; // одиниці не зійшлися

    return {
      sn: dev.deviceSn,
      name: dev.alias || dev.deviceModel || dev.deviceSn,
      model: dev.deviceModel || null,
      online: s.status ?? dev.status ?? null,
      soc: num(s.battSoc) ?? num(dev.battSoc),
      soh: num(s.battSoh),
      voltage: num(s.battVolt),
      current: num(s.battCurr),
      power, // W, + заряд / − розряд
      state,
      tempMin: num(s.tempMin) ?? (temps.length ? Math.min(...temps) : null),
      tempMax: num(s.tempMax) ?? (temps.length ? Math.max(...temps) : null),
      remainingWh,
      ratedWh,
      cycles: num(s.batCycleIndex) ?? num(s.loopCount),
      wifiSignal: num(s.wifiSignal) ?? num(dev.wifiSignal),
      reportedAt: s.dataTimeStr || null,
      fetchedAt: new Date().toISOString(),
    };
  }
}
