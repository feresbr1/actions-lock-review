import { command, run } from './action.js';

run().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    command('error', `actions-lock-review failed: ${(e as Error)?.stack ?? String(e)}`);
    process.exitCode = 1;
  },
);
