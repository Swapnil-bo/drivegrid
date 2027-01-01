-- Students may only be streamed events that name them here. Empty means no student sees it.
ALTER TABLE drive_events ADD COLUMN target_student_ids uuid[] NOT NULL DEFAULT '{}';
