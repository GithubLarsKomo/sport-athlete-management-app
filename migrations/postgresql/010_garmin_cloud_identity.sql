-- Additive provider identity; old manual FIT evidence is not rewritten.
ALTER TABLE activity_sources ADD COLUMN garmin_connect_activity_id VARCHAR(20);
ALTER TABLE activity_sources ADD CONSTRAINT ck_activity_source_garmin_cloud_id
  CHECK (garmin_connect_activity_id IS NULL OR
    (provider='garmin' AND garmin_connect_activity_id ~ '^[1-9][0-9]{0,19}$'));
CREATE UNIQUE INDEX uq_activity_source_garmin_cloud_id
  ON activity_sources (garmin_connect_activity_id)
  WHERE garmin_connect_activity_id IS NOT NULL;
