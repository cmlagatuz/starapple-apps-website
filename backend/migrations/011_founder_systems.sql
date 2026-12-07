CREATE TABLE booking.systems (
  id uuid PRIMARY KEY,
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object' AND length(record->>'name') > 0),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE booking.systems ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON booking.systems FROM PUBLIC, booking_api;

CREATE FUNCTION booking.founder_systems(actor uuid, operation text, target uuid DEFAULT NULL,
  expected integer DEFAULT NULL, changes jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE saved booking.systems%ROWTYPE;
BEGIN
  IF NOT booking.is_admin(actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  IF operation='list' THEN
    RETURN jsonb_build_object('items',coalesce((SELECT jsonb_object_agg(id,record || jsonb_build_object(
      'revision',revision,'createdAt',floor(extract(epoch FROM created_at)*1000),
      'updatedAt',floor(extract(epoch FROM updated_at)*1000))) FROM booking.systems),'{}'::jsonb));
  ELSIF operation='delete' THEN
    DELETE FROM booking.systems WHERE id=target AND revision=expected;
    IF NOT FOUND THEN RETURN '{"error":"stale"}'; END IF;
    RETURN '{"ok":true}';
  ELSIF operation='save' AND expected=0 THEN
    INSERT INTO booking.systems(id,record) VALUES(target,changes)
      ON CONFLICT DO NOTHING RETURNING * INTO saved;
    IF NOT FOUND THEN
      SELECT * INTO saved FROM booking.systems WHERE id=target AND record=changes AND revision=1;
    END IF;
  ELSIF operation='save' AND expected>0 THEN
    UPDATE booking.systems SET record=changes, revision=revision+1, updated_at=now()
      WHERE id=target AND revision=expected RETURNING * INTO saved;
  ELSE RETURN '{"error":"invalid_transition"}';
  END IF;
  IF saved.id IS NULL THEN RETURN '{"error":"stale"}'; END IF;
  RETURN jsonb_build_object('item',saved.record || jsonb_build_object('revision',saved.revision,
    'createdAt',floor(extract(epoch FROM saved.created_at)*1000),'updatedAt',floor(extract(epoch FROM saved.updated_at)*1000)));
END $$;
REVOKE ALL ON FUNCTION booking.founder_systems(uuid,text,uuid,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.founder_systems(uuid,text,uuid,integer,jsonb) TO booking_api;
