// Starts the built app with two fictional carriers and no setup. Data stays in .data/demo.
import process from 'node:process';

process.env.DEMO_MODE = '1';
process.env.DATA_DIR ??= '.data/demo';
process.env.PORT ??= '4000';
globalThis.console.log(
  `Preparing the demo. Open http://localhost:${process.env.PORT} in a few seconds.`,
);
await import('../apps/api/dist/main.js');
