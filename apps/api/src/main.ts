import { anthropicModel } from './ai/language-model.js';
import { clockFor, fileKeyFor, loadConfig } from './config.js';
import { connectFrom } from './db/connect.js';
import { startDaily } from './daily.js';
import { createServer } from './http/server.js';
import { samplePorts } from './ports/sample.js';
import { seedDemo } from './seed/demo.js';

const config = loadConfig(process.env);
const today = clockFor(config);
const db = await connectFrom(config);
const ports = samplePorts(today, fileKeyFor(config));
if (config.DEMO_MODE) await seedDemo(db, ports, today());

const app = await createServer(
  {
    db,
    ports,
    today,
    demo: config.DEMO_MODE,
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
