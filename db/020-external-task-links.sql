-- Liên kết công việc với hệ thống ngoài (Marketing OS). Gửi lại cùng mã gốc không tạo việc trùng.
ALTER TABLE app_tasks ADD COLUMN IF NOT EXISTS external_source text;
ALTER TABLE app_tasks ADD COLUMN IF NOT EXISTS external_id text;
CREATE UNIQUE INDEX IF NOT EXISTS app_tasks_external_ref_idx
  ON app_tasks(external_source, external_id)
  WHERE external_source IS NOT NULL AND external_id IS NOT NULL;
