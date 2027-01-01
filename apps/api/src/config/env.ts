import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Load the repo-root .env if present. Variables already set in the shell win.
const envFile = fileURLToPath(new URL('../../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

// A blank line such as GOOGLE_CLIENT_ID= counts as not set.
const optionalText = z.preprocess((value) => (value === '' ? undefined : value), z.string().optional());

export const envSchema = z.object({
  // Production by default, so a server that forgets to set it has no dev login.
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).default('redis://localhost:6379'),
  SSE_HEARTBEAT_MS: z.coerce.number().int().min(100).default(20_000),
  // inline: solve on a thread inside the API. worker: a separate "pnpm worker" process does it.
  SOLVER_MODE: z.enum(['inline', 'worker']).default('inline'),
  SOLVER_TIME_MS: z.coerce.number().int().min(100).max(30_000).default(1500),
  PG_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.url().default('http://localhost:3000').transform((url) => new URL(url).origin),
  SESSION_IDLE_HOURS: z.coerce.number().int().min(1).default(12),
  SESSION_MAX_DAYS: z.coerce.number().int().min(1).default(7),
  GOOGLE_CLIENT_ID: optionalText,
  GOOGLE_CLIENT_SECRET: optionalText,
  GOOGLE_REDIRECT_URI: z.url().default('http://localhost:4000/auth/google/callback'),
  // Comma-separated. Empty means nobody can sign in with Google.
  ALLOWED_STUDENT_DOMAINS: z
    .string()
    .default('')
    .transform((list) => list.split(',').map((domain) => domain.trim().toLowerCase()).filter(Boolean)),
});
export type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error(`Invalid environment (did you copy .env.example to .env?)\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}

export const env: Env = parsed.data;
