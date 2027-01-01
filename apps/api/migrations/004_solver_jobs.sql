CREATE TABLE solver_jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id     uuid NOT NULL REFERENCES drives (id) ON DELETE CASCADE,
  created_by   uuid NOT NULL REFERENCES users (id),
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  params       jsonb NOT NULL,
  result       jsonb,
  error        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
-- One solve at a time per drive, enforced here rather than by a check-then-insert.
CREATE UNIQUE INDEX solver_jobs_one_active ON solver_jobs (drive_id) WHERE status IN ('queued', 'running');
