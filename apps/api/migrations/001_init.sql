-- DriveGrid core schema. src/db/migrate.ts runs each migration in one transaction.

CREATE EXTENSION IF NOT EXISTS btree_gist;  -- lets GiST mix "=" on uuid with "&&" on ranges
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE colleges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  domain      text NOT NULL UNIQUE CHECK (domain <> '' AND domain = lower(domain)),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           text NOT NULL UNIQUE CHECK (email = lower(email) AND position('@' IN email) > 1),
  name            text NOT NULL CHECK (btrim(name) <> ''),
  role            text NOT NULL CHECK (role IN ('admin', 'company', 'panelist', 'student')),
  college_domain  text REFERENCES colleges (domain) ON UPDATE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_student_has_college CHECK (role <> 'student' OR college_domain IS NOT NULL)
);
CREATE INDEX users_college_domain_idx ON users (college_domain);

CREATE TABLE drives (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id      uuid NOT NULL REFERENCES colleges (id),
  name            text NOT NULL CHECK (btrim(name) <> ''),
  date            date NOT NULL,
  status          text NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'scheduled', 'live', 'completed', 'cancelled')),
  last_event_seq  integer NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drives_college_date_idx ON drives (college_id, date);

CREATE TABLE companies (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id         uuid NOT NULL REFERENCES drives (id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (btrim(name) <> ''),
  priority_weight  integer NOT NULL DEFAULT 1 CHECK (priority_weight > 0),
  UNIQUE (drive_id, name),
  UNIQUE (id, drive_id)  -- target of a composite FK on interviews
);

CREATE TABLE rounds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  seq           integer NOT NULL CHECK (seq > 0),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  duration_min  integer NOT NULL CHECK (duration_min BETWEEN 5 AND 480),
  UNIQUE (company_id, seq),
  UNIQUE (id, company_id)
);

CREATE TABLE panels (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (btrim(name) <> ''),
  user_id         uuid REFERENCES users (id) ON DELETE SET NULL,
  available_from  timestamptz NOT NULL,
  available_to    timestamptz NOT NULL,
  CONSTRAINT panels_window CHECK (available_to > available_from),
  UNIQUE (company_id, name),
  UNIQUE (company_id, user_id),  -- one person cannot sit on two panels of a company
  UNIQUE (id, company_id)
);
CREATE INDEX panels_user_idx ON panels (user_id);

CREATE TABLE rooms (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id  uuid NOT NULL REFERENCES drives (id) ON DELETE CASCADE,
  name      text NOT NULL CHECK (btrim(name) <> ''),
  capacity  integer NOT NULL CHECK (capacity > 0),
  UNIQUE (drive_id, name),
  UNIQUE (id, drive_id)
);

CREATE TABLE shortlists (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id         uuid NOT NULL REFERENCES rounds (id) ON DELETE CASCADE,
  student_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  priority_weight  integer NOT NULL DEFAULT 1 CHECK (priority_weight > 0),
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'scheduled', 'completed', 'rejected', 'withdrawn')),
  UNIQUE (round_id, student_id)
);
CREATE INDEX shortlists_student_idx ON shortlists (student_id);

CREATE TABLE interviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id    uuid NOT NULL REFERENCES drives (id),
  company_id  uuid NOT NULL,
  round_id    uuid NOT NULL,
  student_id  uuid NOT NULL REFERENCES users (id),
  panel_id    uuid NOT NULL,
  room_id     uuid NOT NULL,
  during      tstzrange NOT NULL,
  status      text NOT NULL DEFAULT 'scheduled'
              CHECK (status IN ('scheduled', 'checked_in', 'in_progress', 'completed', 'no_show', 'cancelled')),
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  -- Canonical [start, end) with both ends finite. Without the upper_inf test, "[10:00,)" passes
  -- and blocks that student, panel and room forever.
  CONSTRAINT interviews_during_canonical CHECK (
        NOT isempty(during)
    AND lower_inc(during) AND NOT upper_inc(during)
    AND NOT upper_inf(during)
    AND isfinite(lower(during)) AND isfinite(upper(during))
  ),

  -- Round and panel belong to the same company; company and room belong to the same drive.
  FOREIGN KEY (company_id, drive_id) REFERENCES companies (id, drive_id),
  FOREIGN KEY (round_id, company_id) REFERENCES rounds (id, company_id),
  FOREIGN KEY (panel_id, company_id) REFERENCES panels (id, company_id),
  FOREIGN KEY (room_id, drive_id)    REFERENCES rooms (id, drive_id),

  CONSTRAINT excl_student_clash EXCLUDE USING gist (student_id WITH =, during WITH &&)
    WHERE (status <> 'cancelled') DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT excl_panel_clash EXCLUDE USING gist (panel_id WITH =, during WITH &&)
    WHERE (status <> 'cancelled') DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT excl_room_clash EXCLUDE USING gist (room_id WITH =, during WITH &&)
    WHERE (status <> 'cancelled') DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX interviews_drive_start_idx ON interviews (drive_id, lower(during));
CREATE INDEX interviews_student_idx ON interviews (student_id, drive_id);
CREATE INDEX interviews_round_idx ON interviews (round_id);
CREATE INDEX interviews_panel_idx ON interviews (panel_id);
CREATE INDEX interviews_room_idx ON interviews (room_id);

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER interviews_set_updated_at
  BEFORE UPDATE ON interviews
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE drive_events (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id  uuid NOT NULL REFERENCES drives (id) ON DELETE CASCADE,
  seq       integer NOT NULL CHECK (seq > 0),
  actor_id  uuid REFERENCES users (id),  -- NULL means the system
  type      text NOT NULL CHECK (type <> ''),
  payload   jsonb NOT NULL DEFAULT '{}',
  at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drive_id, seq)
);

CREATE TABLE audit_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id      uuid REFERENCES drives (id),
  actor_id      uuid REFERENCES users (id),
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     uuid NOT NULL,
  before_state  jsonb,
  after_state   jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_drive_idx ON audit_logs (drive_id, created_at);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);

CREATE TABLE replan_proposals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id        uuid NOT NULL REFERENCES drives (id) ON DELETE CASCADE,
  created_by      uuid NOT NULL REFERENCES users (id),
  base_event_seq  integer NOT NULL CHECK (base_event_seq >= 0),  -- drive state it was computed from
  reason          text NOT NULL,
  changes         jsonb NOT NULL DEFAULT '[]',  -- per interview: id, expected version, new values
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'ready', 'applied', 'rejected', 'expired', 'failed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  applied_at      timestamptz,
  CHECK ((status = 'applied') = (applied_at IS NOT NULL))
);
CREATE INDEX replan_proposals_drive_idx ON replan_proposals (drive_id, created_at);

CREATE TABLE idempotency_keys (
  actor_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key              text NOT NULL CHECK (length(key) BETWEEN 8 AND 200),
  endpoint         text NOT NULL,
  request_hash     text NOT NULL,  -- the same key with a different request is an error
  response_status  integer,
  response_body    jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, key)
);

CREATE TABLE walkin_queue (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id         uuid NOT NULL REFERENCES drives (id) ON DELETE CASCADE,
  round_id         uuid NOT NULL REFERENCES rounds (id) ON DELETE CASCADE,
  student_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  priority_weight  integer NOT NULL DEFAULT 1 CHECK (priority_weight > 0),
  status           text NOT NULL DEFAULT 'waiting'
                   CHECK (status IN ('waiting', 'called', 'scheduled', 'left')),
  joined_at        timestamptz NOT NULL DEFAULT now()
);
-- A student can be actively queued only once per round.
CREATE UNIQUE INDEX walkin_queue_active_idx ON walkin_queue (round_id, student_id)
  WHERE status IN ('waiting', 'called');
CREATE INDEX walkin_queue_order_idx ON walkin_queue (round_id, status, priority_weight DESC, joined_at);

CREATE TABLE push_subscriptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);

CREATE TABLE invite_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   text NOT NULL UNIQUE,  -- SHA-256 of the token; the token itself is never stored
  email        text NOT NULL CHECK (email = lower(email)),
  role         text NOT NULL CHECK (role IN ('company', 'panelist')),
  company_id   uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  panel_id     uuid REFERENCES panels (id) ON DELETE CASCADE,
  created_by   uuid NOT NULL REFERENCES users (id),
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invite_tokens_company_idx ON invite_tokens (company_id);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,  -- SHA-256 of the cookie value
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);
