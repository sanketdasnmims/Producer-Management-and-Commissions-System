import { addressOf, providerOf } from './ai/providers.js';
import { anthropicModel } from './ai/language-model.js';
import { clockFor, fileKeyFor, loadConfig } from './config.js';
import { connectFrom } from './db/connect.js';
import { isFree } from './db/local-server.js';
import { startDaily } from './daily.js';
import { createServer } from './http/server.js';
import { guardPorts } from './ports/guard.js';
import { samplePorts } from './ports/sample.js';
import { seedDemo } from './seed/demo.js';

const config = loadConfig(process.env);
// Never the port that is taken: following the advice must work the first time.
const otherPort = config.PORT === 4100 ? 4200 : 4100;
// Checked before the database starts, so a copy that is already running is left alone.
if (config.DEMO_MODE && !(await isFree(config.PORT))) {
  console.error(`
Port ${config.PORT} is already in use, so the demo did not start.
It may be running in another window: open http://localhost:${config.PORT} to see.

To stop that one first, in PowerShell:
  Get-NetTCPConnection -LocalPort ${config.PORT} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess }
Or use another port, in PowerShell:
  $env:PORT="${otherPort}"; npm.cmd run demo
On a Mac or Linux:
  PORT=${otherPort} npm run demo
`);
  process.exit(1);
}
const today = clockFor(config);
const db = await connectFrom(config);
const { ports, monitor } = guardPorts(samplePorts(today, fileKeyFor(config)), db);
if (config.DEMO_MODE) await seedDemo(db, ports, today());

const app = await createServer(
  {
    db,
    ports,
    monitor,
    today,
    demo: config.DEMO_MODE,
    connectModel: (key, choice) =>
      anthropicModel(
        key,
        choice.model || config.ANTHROPIC_MODEL,
        addressOf(choice),
        !providerOf(choice.provider).readsFiles,
      ),
    model: config.ANTHROPIC_API_KEY
      ? anthropicModel(config.ANTHROPIC_API_KEY, config.ANTHROPIC_MODEL)
      : null,
  },
  config,
);
await app.listen({ host: config.HOST, port: config.PORT });
const stopDaily = startDaily(db, ports, today);
console.log(`Ready. Open http://localhost:${config.PORT}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  // Once the app and the database are closed nothing is left to do, so the process ends by itself.
  process.once(signal, () => {
    stopDaily();
    void app.close().then(() => db.close());
  });
}
