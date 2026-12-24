// Starts both apps with two fictional carriers and a PostgreSQL server that comes with the project.
import process from 'node:process';

process.env.DEMO_MODE = '1';
process.env.DATA_DIR ??= '.data/demo-postgres';
process.env.PORT ??= '4000';
process.env.LOG ??= '0';
globalThis.console.log('Preparing the demo. The first start takes about half a minute.');
await import('../apps/api/dist/main.js');
