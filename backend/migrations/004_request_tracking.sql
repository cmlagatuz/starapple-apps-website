BEGIN;
ALTER TABLE booking.inquiries ADD COLUMN email_reply_logged_at timestamptz,
  ADD COLUMN email_reply_logged_by uuid;

CREATE FUNCTION booking.tracker_page(p_actor uuid, p_kind text, p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT booking.is_admin(p_actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  RETURN jsonb_build_object(
    'meetings',(SELECT count(*) FROM booking.inquiries WHERE kind='meeting'),
    'quotes',(SELECT count(*) FROM booking.inquiries WHERE kind='rfq'),
    'items',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC,q.id DESC)
      FROM (SELECT id,kind,name,company,email,reference,status,version,created_at,scope,brief,
        budget,timeline,meeting_date,to_char(meeting_time,'HH24:MI') AS meeting_time,
        meeting_method,email_reply_logged_at FROM booking.inquiries WHERE kind=p_kind
        ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET greatest(0,p_offset)) q),'[]'::jsonb));
END $$;

CREATE FUNCTION booking.log_quote_reply(p_actor uuid, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT booking.is_admin(p_actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  UPDATE booking.inquiries SET email_reply_logged_at=now(), email_reply_logged_by=p_actor,
    updated_at=now(),version=version+1
    WHERE id=p_id AND kind='rfq' AND email_reply_logged_at IS NULL;
  IF NOT EXISTS(SELECT FROM booking.inquiries WHERE id=p_id AND kind='rfq')
    THEN RETURN '{"error":"not_found"}'; END IF;
  RETURN '{"ok":true}';
END $$;
REVOKE ALL ON FUNCTION booking.tracker_page(uuid,text,integer), booking.log_quote_reply(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.tracker_page(uuid,text,integer), booking.log_quote_reply(uuid,uuid) TO booking_api;
COMMIT;
