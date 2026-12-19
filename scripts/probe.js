// Перевірка доступу до хмари FSolar: npm run probe
// Друкує список пристроїв і сирий snapshot — щоб звірити поля й одиниці.
import { FelicityClient } from '../src/felicity.js';
import { config } from '../src/config.js';

if (!config.fsolar.email || !config.fsolar.password) {
  console.error('Заповни FSOLAR_EMAIL і FSOLAR_PASSWORD у .env');
  process.exit(1);
}

const c = new FelicityClient(config.fsolar);
await c.login();
console.log(`Логін ок (node ${c.node})`);

const devices = await c.listDevices();
console.log(`\nПристрої (${devices.length}):`);
for (const d of devices) {
  console.log(`  ${d.deviceType}\t${d.deviceSn}\t${d.deviceModel ?? ''}\t${d.alias ?? ''}\tstatus=${d.status}\tsoc=${d.battSoc ?? '-'}`);
}

for (const d of devices) {
  try {
    const snap = await c.snapshot(d);
    console.log(`\n=== Snapshot ${d.deviceType} ${d.deviceSn} ===`);
    console.log(JSON.stringify(snap, null, 2));
  } catch (e) {
    console.log(`\nSnapshot ${d.deviceSn}: ${e.message}`);
  }
}

console.log('\n=== Нормалізовано ===');
console.log(await c.readBattery());
