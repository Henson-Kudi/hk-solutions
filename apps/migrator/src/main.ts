import { join } from 'node:path';
import { run } from './lib/run';

/**
 * The migrator: applies the migrations of the services named in
 * HK_SERVICES, then ends (ADR 0061, ADR 0063).
 *
 * This file only runs as the built app, where the build has put each
 * service's migrations in `migrations/<service>/` beside it.
 */
void run({
  environment: process.env,
  args: process.argv.slice(2),
  migrationsRoot: join(__dirname, 'migrations'),
}).then((code) => {
  // Not process.exit(): the process ends by itself once nothing is left
  // open. If a run ever left its connection open, it would show by hanging.
  process.exitCode = code;
});
