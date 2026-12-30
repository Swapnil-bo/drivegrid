import { env } from '../src/config/env.ts';
import { pool, withTransaction } from '../src/db/pool.ts';
import { DEV_ACCOUNTS, seedDevData } from '../src/modules/auth/devSeed.ts';

if (env.NODE_ENV === 'production') {
  console.error('Refusing to seed dev accounts with NODE_ENV=production.');
  process.exit(1);
}

await withTransaction(seedDevData);
console.table(DEV_ACCOUNTS);
await pool.end();
