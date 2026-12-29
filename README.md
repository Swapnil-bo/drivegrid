# DriveGrid

Campus placement interview scheduler in which PostgreSQL itself rejects double-booking
of a student, panel or room.

## Services with Homebrew (no Docker)

```bash
brew install postgresql@16 redis
brew services start postgresql@16 && brew services start redis
export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH"
createdb drivegrid
cp .env.example .env
```

## Services with Docker

```bash
docker compose up -d --wait
cp .env.example .env   # then switch DATABASE_URL to the Docker line
```

## Run

```bash
pnpm install
pnpm db:migrate
pnpm test:clash     # concurrency torture test
pnpm typecheck
pnpm dev:api        # http://localhost:4000/health
pnpm dev:web        # http://localhost:3000
```

## Layout

- `apps/api`: Express 5 API, SQL migrations, database client
- `apps/web`: Next.js app
- `packages/shared`: Zod schemas and types used by both
