-- Which accounts manage which company. Panelists are linked through panels.user_id.
CREATE TABLE company_members (
  company_id  uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX company_members_user_idx ON company_members (user_id);

-- Admins are scoped to one college, like students.
ALTER TABLE users
  DROP CONSTRAINT users_student_has_college,
  ADD CONSTRAINT users_college_required
    CHECK (role NOT IN ('admin', 'student') OR college_domain IS NOT NULL);

-- An invite that names a panel must name a panel of the invited company.
ALTER TABLE invite_tokens
  ADD CONSTRAINT invite_tokens_panel_company_fk
    FOREIGN KEY (panel_id, company_id) REFERENCES panels (id, company_id) ON DELETE CASCADE;
