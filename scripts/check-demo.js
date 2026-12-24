// Starts the demo the way a person would, then asks both apps and the API for a page.
import { spawn } from 'node:child_process';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';

const demo = spawn(process.execPath, ['scripts/demo.js'], { stdio: 'inherit' });
const load = async (path) => {
  const response = await globalThis.fetch(`http://127.0.0.1:4000${path}`);
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
};
let failure = new Error('The demo did not start in two minutes.');
for (let tries = 0; tries < 60 && failure && demo.exitCode === null; tries += 1) {
  await wait(2000);
  try {
    for (const path of ['/api/health', '/portal/', '/operations/']) await load(path);
    failure = null;
  } catch (error) {
    failure = error;
  }
}
demo.kill('SIGINT');
await wait(3000);
if (failure) throw failure;
globalThis.console.log('The demo started, and both apps answered.');
process.exit(0);
