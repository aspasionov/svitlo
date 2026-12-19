import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('data');
fs.mkdirSync(dir, { recursive: true });

export const db = new DatabaseSync(path.join(dir, 'svitlo.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS readings (
    ts      INTEGER NOT NULL,      -- unix ms
    soc     REAL,
    power   REAL,
    voltage REAL,
    current REAL,
    state   TEXT,
    light   INTEGER                -- 1 є, 0 немає, NULL невідомо
  );
  CREATE INDEX IF NOT EXISTS readings_ts ON readings(ts);

  CREATE TABLE IF NOT EXISTS events (
    ts   INTEGER NOT NULL,
    type TEXT NOT NULL,            -- light_on | light_off
    text TEXT
  );
  CREATE INDEX IF NOT EXISTS events_ts ON events(ts);

  CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
`);

const insReading = db.prepare(
  'INSERT INTO readings (ts, soc, power, voltage, current, state, light) VALUES (?, ?, ?, ?, ?, ?, ?)'
);
const insEvent = db.prepare('INSERT INTO events (ts, type, text) VALUES (?, ?, ?)');
const selReadings = db.prepare('SELECT ts, soc, power, state, light FROM readings WHERE ts >= ? ORDER BY ts');
const selEvents = db.prepare('SELECT ts, type, text FROM events WHERE ts >= ? ORDER BY ts');
const lastEvent = db.prepare("SELECT ts, type FROM events WHERE type IN ('light_on','light_off') ORDER BY ts DESC LIMIT 1");
const getKv = db.prepare('SELECT v FROM kv WHERE k = ?');
const setKv = db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');

export function saveReading(r, light) {
  insReading.run(Date.now(), r.soc, r.power, r.voltage, r.current, r.state, light === null ? null : light ? 1 : 0);
}

export function saveEvent(type, text = null) {
  insEvent.run(Date.now(), type, text);
}

export const readings = (sinceMs) => selReadings.all(sinceMs);
export const events = (sinceMs) => selEvents.all(sinceMs);
export const lastLightEvent = () => lastEvent.get() || null;

export const kvGet = (k) => {
  const row = getKv.get(k);
  return row ? JSON.parse(row.v) : null;
};
export const kvSet = (k, v) => setKv.run(k, JSON.stringify(v));

export function prune(days = 30) {
  const cutoff = Date.now() - days * 86400000;
  db.prepare('DELETE FROM readings WHERE ts < ?').run(cutoff);
  db.prepare('DELETE FROM events WHERE ts < ?').run(cutoff);
}
