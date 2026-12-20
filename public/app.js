/* global Chart, Telegram */
const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();

const TZ = 'Europe/Kyiv';
const $ = (id) => document.getElementById(id);
const RING_LEN = 2 * Math.PI * 52;

// ---------- тема ----------
if (tg?.colorScheme === 'light') document.documentElement.dataset.theme = 'light';
const css = (v) => getComputedStyle(document.querySelector('.viz-root')).getPropertyValue(v).trim();

// ---------- форматування ----------
const hm = (d) => new Date(d).toLocaleTimeString('uk-UA', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dayName = (iso) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('uk-UA', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const pad = (n) => String(n).padStart(2, '0');
function hms(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function dur(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(m / 60);
  return h ? `${h} год ${m % 60} хв` : `${m} хв`;
}
const mins = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
function kyivMinutesNow() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value])
  );
  return (+p.hour % 24) * 60 + +p.minute;
}

// ---------- API ----------
async function api(path) {
  const res = await fetch(path, { headers: { 'X-Telegram-Init-Data': tg?.initData || '' } });
  if (res.status === 401) throw new Error('Немає доступу. Відкрий панель через бота.');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

let state = null;

// ---------- Hero + таймер ----------
const STATUS_UA = { on: 'Є світло', off: 'Відключення', maybe: 'Перемикання', unknown: 'Невідомо' };

function renderHero() {
  const l = state.light;
  const pill = $('lightPill');
  pill.className = 'pill ' + (l.on === true ? 'on' : l.on === false ? 'off' : '');
  $('lightLabel').textContent = l.on === true ? 'Світло є' : l.on === false ? 'Світла немає' : 'Невідомо';
  $('lightSince').textContent = l.since ? `уже ${dur(Date.now() - new Date(l.since))}` : '';

  const s = state.schedule;
  let note = '';
  if (l.source === 'schedule') note = 'Стан за графіком — батарея не відповідає';
  else if (s && l.on === false && s.status === 'on') note = 'За графіком світло мало б бути — можливо, аварійне відключення';
  else if (s && l.on === true && s.status === 'off') note = 'За графіком зараз відключення, але світло є';
  $('lightSource').textContent = note;
}

function tickTimer() {
  if (!state) return;
  const s = state.schedule;
  const now = Date.now();
  const ring = $('timerRing');
  let target = null, label = 'змін за графіком немає', from = null, color = css('--good');

  if (s) {
    const lightOn = state.light.on ?? s.status === 'on';
    if (lightOn && s.nextOff) {
      target = new Date(s.nextOff.at);
      label = s.nextOff.status === 'maybe' ? 'до можливого вимкнення' : 'до вимкнення';
      color = css('--good');
    } else if (!lightOn && s.nextOn) {
      target = new Date(s.nextOn.at);
      label = 'до увімкнення';
      color = css('--critical');
    }
    // початок поточного відрізку — для кільця прогресу
    if (target) {
      const segs = (s.segments || []).map((x) => ({ ...x, from: new Date(x.from), to: new Date(x.to) }));
      const prev = segs.filter((x) => x.to <= target && x.from <= now);
      const want = lightOn ? 'on' : 'off';
      let i = prev.length - 1;
      while (i > 0 && (prev[i - 1].status === want || (want === 'off' && prev[i - 1].status === 'maybe'))) i--;
      from = prev[i]?.from ?? null;
      if (state.light.since && new Date(state.light.since) > (from ?? 0)) from = new Date(state.light.since);
    }
  }

  $('timerLabel').textContent = label;
  if (target) {
    const left = target - now;
    $('timer').textContent = hms(left);
    $('timerAt').textContent = `о ${hm(target)}`;
    const total = from ? target - from : null;
    const frac = total > 0 ? Math.min(1, Math.max(0, left / total)) : 1;
    ring.style.stroke = color;
    ring.style.strokeDashoffset = String(RING_LEN * (1 - frac));
    if (left <= 0) refresh();
  } else {
    $('timer').textContent = '—';
    $('timerAt').textContent = '';
    ring.style.strokeDashoffset = String(RING_LEN);
  }
}

// ---------- Батарея ----------
const BSTATE_UA = { charging: 'Заряджається ⚡', discharging: 'Розряджається', idle: 'Очікування', full: 'Повна ✓' };

function renderBattery() {
  const b = state.battery;
  $('battError').hidden = !state.batteryError;
  $('battError').textContent = state.batteryError || '';
  if (!b) return;
  $('battName').textContent = b.name ? `· ${b.name}` : '';
  $('soc').textContent = b.soc ?? '--';
  $('socRing').style.strokeDashoffset = String(RING_LEN * (1 - (b.soc ?? 0) / 100));
  $('battState').textContent = BSTATE_UA[b.state] || b.state;
  $('battPower').textContent = b.power === null ? '—' : `${b.power > 0 ? '+' : ''}${Math.round(b.power)} Вт`;
  $('etaLabel').textContent = b.state === 'charging' ? 'До повного' : 'Вистачить на';
  $('battEta').textContent = b.etaMs ? `≈ ${dur(b.etaMs)}` : '—';
  const misc = [b.voltage !== null ? `${b.voltage.toFixed(1)} В` : null, b.tempMax !== null ? `${b.tempMax}°C` : null];
  $('battMisc').textContent = misc.filter(Boolean).join(' · ') || '—';
}

// ---------- Графік відключень ----------
function renderSchedule() {
  const s = state.schedule;
  $('schedError').hidden = !state.scheduleError;
  $('schedError').textContent = !state.scheduleError
    ? ''
    : s
      ? `Не вдалося оновити графік — показано збережений (${hm(s.fetchedAt)}). ${state.scheduleError}`
      : `Помилка графіка: ${state.scheduleError}`;
  if (!s) return;
  $('queueLabel').textContent = `· черга ${state.queue}`;
  $('schedInfo').textContent = [s.today?.info, s.tomorrow?.info].filter(Boolean).join('\n\n') || 'Немає';

  const box = $('days');
  box.innerHTML = '';
  const nowMin = kyivMinutesNow();

  [['Сьогодні', s.today, true], ['Завтра', s.tomorrow, false]].forEach(([title, day, isToday]) => {
    if (!day) return;
    const wrap = document.createElement('div');
    wrap.className = 'day';
    const offMin = day.slots.filter((x) => x.status !== 'on').reduce((a, x) => a + (x.end - x.start), 0);
    wrap.innerHTML = `<div class="day-title"><span><b>${title}</b> <span class="muted">${dayName(day.date)}</span></span>
      <span class="muted">${day.published ? (offMin ? `без світла ${dur(offMin * 60000)}` : 'без відключень') : 'не опубліковано'}</span></div>`;

    const bar = document.createElement('div');
    bar.className = 'bar';
    for (let i = 0; i < 48; i++) {
      const start = i * 30;
      const slot = day.slots.find((x) => x.start === start);
      const status = slot ? slot.status : day.published || isToday ? 'on' : 'unknown';
      const c = document.createElement('div');
      c.className = `cell ${status}` + (isToday && start + 30 <= nowMin ? ' past' : '');
      const text = `${mins(start)}–${mins(start + 30)} · ${STATUS_UA[status]}`;
      c.title = text;
      c.setAttribute('aria-label', text);
      c.onclick = () => showTip(text);
      bar.appendChild(c);
    }
    if (isToday) {
      const line = document.createElement('div');
      line.className = 'now-line';
      line.style.left = `${(nowMin / 1440) * 100}%`;
      bar.appendChild(line);
    }
    wrap.appendChild(bar);
    const hours = document.createElement('div');
    hours.className = 'hours';
    hours.innerHTML = [0, 3, 6, 9, 12, 15, 18, 21].map((h) => `<span>${pad(h)}</span>`).join('');
    wrap.appendChild(hours);
    box.appendChild(wrap);
  });
}

let tipTimer;
function showTip(text) {
  const t = $('tip');
  t.textContent = text;
  t.hidden = false;
  tg?.HapticFeedback?.selectionChanged();
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => (t.hidden = true), 3000);
}

// ---------- Історія ----------
let hours = 24;
let socChart, powerChart;

function baseOptions(unit, yOpts) {
  const grid = css('--border');
  const text = css('--text-secondary');
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          title: (items) => new Date(items[0].parsed.x).toLocaleString('uk-UA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }),
          label: (item) => ` ${Math.round(item.parsed.y)} ${unit}`,
        },
      },
    },
    scales: {
      x: {
        type: 'linear',
        grid: { display: false },
        border: { color: grid },
        ticks: { color: text, maxTicksLimit: 6, callback: (v) => hm(v) },
      },
      y: { grid: { color: grid }, border: { display: false }, ticks: { color: text, maxTicksLimit: 5 }, ...yOpts },
    },
  };
}

function crosshair() {
  return {
    id: 'crosshair',
    afterDraw(chart) {
      const a = chart.tooltip?.getActiveElements?.();
      if (!a?.length) return;
      const x = a[0].element.x;
      const { top, bottom } = chart.chartArea;
      const ctx = chart.ctx;
      ctx.save();
      ctx.strokeStyle = css('--text-secondary');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.restore();
    },
  };
}

async function renderHistory() {
  const { readings, events } = await api(`/api/history?hours=${hours}`);
  const socData = readings.filter((r) => r.soc !== null).map((r) => ({ x: r.ts, y: r.soc }));
  const powData = readings.filter((r) => r.power !== null).map((r) => ({ x: r.ts, y: r.power }));
  const blue = css('--series-1');
  const xMin = Date.now() - hours * 3600000;

  socChart?.destroy();
  powerChart?.destroy();
  const socOpts = baseOptions('%', { min: 0, max: 100 });
  socOpts.scales.x.min = xMin;
  socOpts.scales.x.max = Date.now();
  socChart = new Chart($('socChart'), {
    type: 'line',
    data: { datasets: [{ data: socData, borderColor: blue, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.25, fill: { target: 'origin', above: blue + '22' } }] },
    options: socOpts,
    plugins: [crosshair()],
  });
  const powOpts = baseOptions('Вт', {});
  powOpts.scales.x.min = xMin;
  powOpts.scales.x.max = Date.now();
  powerChart = new Chart($('powerChart'), {
    type: 'line',
    data: { datasets: [{ data: powData, borderColor: blue, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, stepped: true, fill: { target: { value: 0 }, above: blue + '22', below: blue + '22' } }] },
    options: powOpts,
    plugins: [crosshair()],
  });

  const ul = $('events');
  const lightEv = events.filter((e) => e.type === 'light_on' || e.type === 'light_off').reverse();
  ul.innerHTML = lightEv.length
    ? lightEv.map((e) => `<li><span>${e.type === 'light_on' ? '💡 Світло з\'явилось' : '🕯 Світло зникло'}</span><span class="muted">${new Date(e.ts).toLocaleString('uk-UA', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></li>`).join('')
    : '<li class="muted">Подій ще немає</li>';
}

$('range').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  hours = Number(b.dataset.h);
  [...$('range').children].forEach((x) => x.classList.toggle('active', x === b));
  renderHistory().catch(showError);
});

// ---------- цикл ----------
function showError(e) {
  $('updated').textContent = `⚠️ ${e.message}`;
}

let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    state = await api('/api/state');
    renderHero();
    renderBattery();
    renderSchedule();
    tickTimer();
    $('updated').textContent = `Оновлено ${hm(state.now)}` + (state.battery?.reportedAt ? ` · батарея звітувала ${state.battery.reportedAt}` : '');
  } catch (e) {
    showError(e);
  } finally {
    setTimeout(() => (refreshing = false), 5000);
  }
}

refresh().then(() => renderHistory().catch(showError));
setInterval(tickTimer, 1000);
setInterval(refresh, 30000);
setInterval(() => renderHistory().catch(() => {}), 120000);
document.addEventListener('visibilitychange', () => !document.hidden && refresh());
