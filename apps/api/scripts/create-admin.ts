import { env } from '../src/config/env.ts';
import { pool, withTransaction } from '../src/db/pool.ts';
import { makeAdmin } from '../src/modules/auth/accounts.ts';

const [email, name = 'Admin'] = process.argv.slice(2);
if (!email) {
  console.error('Usage: pnpm --filter api create-admin you@college.edu "Your Name"');
  process.exit(1);
}

const domain = await withTransaction((client) => makeAdmin(client, email, name));
console.log(`${email} is now an admin.`);
if (!env.ALLOWED_STUDENT_DOMAINS.includes(domain)) {
  console.warn(`Add ${domain} to ALLOWED_STUDENT_DOMAINS, or this admin cannot sign in with Google.`);
}
await pool.end();
