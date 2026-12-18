#!/usr/bin/env node
/**
 * Gives the local stack what HK's staff would publish, so that a person can
 * try it by hand: the price books FOR TESTS of Cameroon and the UAE
 * (libs/core/billing/domain, pricing.fixtures.ts). Every price in them is
 * invented. Without a price book, choosing products in onboarding is
 * refused with BILLING_PRICE_BOOK_NOT_FOUND.
 *
 *   pnpm stack:up
 *   pnpm stack:seed
 *
 * It publishes through billing itself, as core's own database role, so
 * billing's rules all apply. A book already there is left as it is, so it
 * may be run again. It only ever connects to the stack's PostgreSQL on this
 * machine (127.0.0.1), on the port, database and password Compose gives it
 * (HK_PG_PORT, HK_PG_DATABASE, HK_PG_CORE_PASSWORD, from the environment or
 * deploy/compose/.env).
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OVERRIDES = join(ROOT, 'deploy/compose/.env');

/** A developer's own Compose settings, then the environment's. */
const settings = () => {
  const values = {};
  if (existsSync(OVERRIDES)) {
    for (const line of readFileSync(OVERRIDES, 'utf8').split(/\r?\n/)) {
      const found = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (found) values[found[1]] = found[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  const read = (name, fallback) =>
    process.env[name] ?? values[name] ?? fallback;
  return {
    port: read('HK_PG_PORT', '54320'),
    database: read('HK_PG_DATABASE', 'hk'),
    password: read('HK_PG_CORE_PASSWORD', 'local-core'),
  };
};

// The libs import one another by their workspace names.
const { paths } = JSON.parse(
  readFileSync(join(ROOT, 'tsconfig.base.json'), 'utf8'),
).compilerOptions;
const alias = Object.fromEntries(
  Object.entries(paths).map(([key, [target]]) => [key, join(ROOT, target)]),
);
const jiti = createJiti(import.meta.url, { alias });
const load = (name) => jiti.import(alias[name]);

const { assembleBilling } = await load('@hk/core/assembly');
const { BILLING_STAFF_PERMISSIONS, BILLING_APP_ERRORS } = await load(
  '@hk/core/billing/application',
);
const { CM_BOOK, AE_BOOK } = await load('@hk/core/billing/domain');
const { CORE_SCHEMA, coreTables } = await load('@hk/core/schema');
const { cmPack } = await load('@hk/country-packs/cm');
const { aePack } = await load('@hk/country-packs/ae');
const { createPackRegistry } = await load('@hk/country-packs/kernel');
const { createDatabase } = await load('@hk/platform/db');
const { createUuidV7Generator, systemClock } = await load(
  '@hk/platform/universal',
);
const { pgSchema } = await jiti.import('drizzle-orm/pg-core');

const { port, database: name, password } = settings();
const url = new URL(`postgres://127.0.0.1:${port}/${name}`);
url.username = 'hk_core_app';
url.password = password;
const database = createDatabase({ url: url.toString(), name: 'stack-seed' });

const { billing } = assembleBilling({
  database,
  tables: coreTables(pgSchema(CORE_SCHEMA)),
  packs: createPackRegistry([cmPack, aePack]),
  clock: systemClock,
  newId: createUuidV7Generator(),
  // As in docker-compose.yml: not used to publish a book.
  billingSettings: {
    priceMoveNoticeDays: 30,
    renewalLeadDays: 7,
    chargeValidDays: 7,
    expiryMarginHours: 48,
  },
});

/** Whether a refusal says the book, or a version of it, is there already. */
const alreadyThere = (error) =>
  error?.code === BILLING_APP_ERRORS.PRICE_BOOK_EXISTS ||
  error?.details?.reason === 'not_next';

let failed = false;
try {
  for (const book of [CM_BOOK, AE_BOOK]) {
    try {
      await billing.publishPriceBook({
        staff: {
          staffId: randomUUID(),
          permissions: [BILLING_STAFF_PERMISSIONS.priceBooks],
        },
        book,
      });
      console.log(
        'stack:seed: published the test price book of %s (%s)',
        book.country,
        book.id,
      );
    } catch (error) {
      if (!alreadyThere(error)) throw error;
      console.log(
        'stack:seed: %s has a price book already; left as it is',
        book.country,
      );
    }
  }
} catch (error) {
  failed = true;
  console.error(
    'stack:seed: failed (is the stack up? pnpm stack:up):',
    error?.code ?? error?.message ?? error,
  );
} finally {
  await database.close();
}
process.exit(failed ? 1 : 0);
