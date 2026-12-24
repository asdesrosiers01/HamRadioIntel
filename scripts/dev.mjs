// Runs the API (restarting on change) and the Vite dev server together.
import { spawn } from 'node:child_process';
const kids = [
  spawn(process.execPath, ['--watch', 'server/index.ts'], { stdio: 'inherit' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' }),
];
const stop = () => { for (const k of kids) k.kill(); process.exit(); };
for (const k of kids) k.on('exit', stop);
process.on('SIGINT', stop);
