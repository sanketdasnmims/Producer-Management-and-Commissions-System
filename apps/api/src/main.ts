import { anthropicModel } from './ai/language-model.js';
import { clockFor, loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { createServer } from './http/server.js';
import { samplePorts } from './ports/sample.js';
import { seedDemo } from './seed/demo.js';

const config = loadConfig(process.env);
const today = clockFor(config);
const db = await openDatabase({ url: config.DATABASE_URL, directory: config.DATA_DIR });
const ports = samplePorts(today);
if (config.DEMO_MODE) await seedDemo(db, ports, today());

const app = await createServer(
  {
    db,
    ports,
    today,
    model: config.ANTHROPIC_API_KEY
      ? anthropicModel(config.ANTHROPIC_API_KEY, config.ANTHROPIC_MODEL)
      : null,
  },
  config,
);
await app.listen({ host: config.HOST, port: config.PORT });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app
      .close()
      .then(() => db.close())
      .then(() => process.exit(0));
  });
}
