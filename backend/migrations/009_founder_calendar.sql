ALTER TABLE booking.admin_members ADD COLUMN codename text NOT NULL DEFAULT '' CHECK(length(codename)<=60),
  ADD COLUMN position_title text NOT NULL DEFAULT '' CHECK(length(position_title)<=80),
  ADD COLUMN profile_image text CHECK(length(profile_image)<=90000);

ALTER TABLE booking.inquiries ADD COLUMN cal_operation text CHECK(cal_operation IN ('creating','cancelling')),
  ADD COLUMN cal_uid text UNIQUE, ADD COLUMN deleted_at timestamptz;

CREATE FUNCTION booking.founder_profile(actor uuid, changes jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT booking.is_admin(actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  IF changes IS NOT NULL THEN
    UPDATE booking.admin_members SET codename=changes->>'codename', position_title=changes->>'position',
      profile_image=CASE WHEN changes ? 'image' THEN changes->>'image' ELSE profile_image END
      WHERE auth_user_id=actor;
  END IF;
  RETURN (SELECT jsonb_build_object('codename',m.codename,'position',coalesce(nullif(m.position_title,''),
    CASE WHEN EXISTS(SELECT FROM booking.password_issuers WHERE auth_user_id=actor) THEN 'Founder' ELSE 'Co-founder' END),
    'image',m.profile_image) FROM booking.admin_members m WHERE m.auth_user_id=actor);
END $$;

CREATE FUNCTION booking.founder_calendar(actor uuid, first_day date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT booking.is_admin(actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  RETURN jsonb_build_object('meetings',(SELECT count(*) FROM booking.inquiries WHERE kind='meeting' AND deleted_at IS NULL),
    'quotes',(SELECT count(*) FROM booking.inquiries WHERE kind='rfq'),
    'items',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.meeting_date,q.meeting_time,q.reference) FROM (
      SELECT i.id,i.reference,i.name,i.company,i.email,i.status,i.version,i.created_at,i.scope,i.brief,i.meeting_date,
        to_char(i.meeting_time,'HH24:MI') AS meeting_time,i.meeting_method,i.meeting_url,i.cal_operation,
        i.cal_uid IS NOT NULL AS cal_booked,m.sent_at AS confirmation_sent_at
      FROM booking.inquiries i LEFT JOIN booking.meeting_mail m ON m.inquiry_id=i.id AND m.event='confirmed'
      WHERE i.kind='meeting' AND i.deleted_at IS NULL AND i.meeting_date>=first_day AND
        i.meeting_date<first_day+interval '1 month') q),'[]'::jsonb));
END $$;

-- Serialize founder actions with the existing admission and confirmation functions.
CREATE FUNCTION booking.calendar_action(actor uuid, target uuid, expected integer, action text, detail text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r booking.inquiries%ROWTYPE; result jsonb;
BEGIN
  IF NOT booking.is_admin(actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  PERFORM pg_advisory_xact_lock(84518362);
  SELECT * INTO r FROM booking.inquiries WHERE id=target AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
  IF r.version<>expected THEN RETURN '{"error":"stale"}'; END IF;
  IF r.kind='rfq' THEN
    IF action IN ('reviewing','proposal','accepted','declined') THEN RETURN booking.admin_transition(actor,target,expected,action); END IF;
    RETURN '{"error":"invalid_transition"}';
  END IF;
  CASE action
    WHEN 'create_cal' THEN
      IF r.status<>'requested' OR r.cal_operation IS NOT NULL OR r.cal_uid IS NOT NULL THEN RETURN '{"error":"stale"}'; END IF;
      IF (r.meeting_date+r.meeting_time) AT TIME ZONE 'Asia/Manila'<=now() THEN RETURN '{"error":"invalid_slot"}'; END IF;
      UPDATE booking.inquiries SET cal_operation='creating',version=version+1 WHERE id=target RETURNING * INTO r;
    WHEN 'retry_sync' THEN
      IF r.cal_operation IS NULL THEN RETURN '{"error":"invalid_transition"}'; END IF;
    WHEN 'release_create' THEN
      IF r.cal_operation IS DISTINCT FROM 'creating' OR r.cal_uid IS NOT NULL THEN RETURN '{"error":"stale"}'; END IF;
      UPDATE booking.inquiries SET cal_operation=NULL,version=version+1 WHERE id=target;
      RETURN '{"ok":true}';
    WHEN 'store_uid' THEN
      IF r.cal_operation IS DISTINCT FROM 'creating' OR detail IS NULL OR (r.cal_uid IS NOT NULL AND r.cal_uid<>detail) THEN RETURN '{"error":"stale"}'; END IF;
      UPDATE booking.inquiries SET cal_uid=detail WHERE id=target;
      RETURN '{"ok":true}';
    WHEN 'finish_create' THEN
      IF r.cal_operation IS DISTINCT FROM 'creating' OR r.cal_uid IS NULL THEN RETURN '{"error":"stale"}'; END IF;
      result:=booking.confirm_meeting(actor,target,expected,detail);
      IF result ? 'ok' THEN UPDATE booking.inquiries SET cal_operation=NULL WHERE id=target; END IF;
      RETURN result;
    WHEN 'begin_cancel' THEN
      IF r.status NOT IN ('confirmed','requested') OR r.cal_uid IS NULL OR r.cal_operation='cancelling' THEN RETURN '{"error":"stale"}'; END IF;
      UPDATE booking.inquiries SET cal_operation='cancelling',version=version+1 WHERE id=target RETURNING * INTO r;
    WHEN 'finish_cancel' THEN
      IF r.cal_operation IS DISTINCT FROM 'cancelling' THEN RETURN '{"error":"stale"}'; END IF;
      result:=booking.admin_transition(actor,target,expected,'declined');
      IF result ? 'ok' THEN UPDATE booking.inquiries SET cal_operation=NULL WHERE id=target; END IF;
      RETURN result;
    WHEN 'delete' THEN
      IF r.status<>'declined' OR r.cal_operation IS NOT NULL THEN RETURN '{"error":"invalid_transition"}'; END IF;
      UPDATE booking.inquiries SET deleted_at=now(),version=version+1 WHERE id=target;
      RETURN '{"ok":true}';
    ELSE
      IF r.cal_operation IS NOT NULL OR (action='declined' AND r.cal_uid IS NOT NULL) THEN RETURN '{"error":"sync_required"}'; END IF;
      IF action='confirmed' THEN RETURN booking.confirm_meeting(actor,target,expected,detail); END IF;
      IF action IN ('declined','completed') THEN RETURN booking.admin_transition(actor,target,expected,action); END IF;
      RETURN '{"error":"invalid_transition"}';
  END CASE;
  RETURN jsonb_build_object('name',r.name,'email',r.email,'reference',r.reference,'date',r.meeting_date,
    'time',to_char(r.meeting_time,'HH24:MI'),'uid',r.cal_uid,'operation',r.cal_operation,'version',r.version);
END $$;

REVOKE ALL ON FUNCTION booking.founder_profile(uuid,jsonb),booking.founder_calendar(uuid,date),booking.calendar_action(uuid,uuid,integer,text,text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION booking.founder_profile(uuid,jsonb),booking.founder_calendar(uuid,date),booking.calendar_action(uuid,uuid,integer,text,text) TO booking_api;

CREATE OR REPLACE FUNCTION booking.admin_page(p_actor uuid,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
DECLARE result jsonb;
BEGIN
 IF NOT booking.is_admin(p_actor) THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb) INTO result
 FROM (SELECT i.id,i.reference,i.kind,i.name,i.email,i.company,i.scope,i.budget,i.brief,i.timeline,i.meeting_date,
   to_char(i.meeting_time,'HH24:MI') AS meeting_time,i.meeting_method,i.status,i.version,i.created_at,i.updated_at,
   a.filename FROM booking.inquiries i LEFT JOIN booking.attachments a ON a.inquiry_id=i.id
   WHERE i.deleted_at IS NULL ORDER BY i.created_at DESC,i.id DESC LIMIT 50 OFFSET greatest(0,least(p_offset,10000))) q;
 RETURN jsonb_build_object('items',result,'total',(SELECT count(*) FROM booking.inquiries WHERE deleted_at IS NULL),
   'counts',(SELECT coalesce(jsonb_object_agg(status,n),'{}'::jsonb) FROM (SELECT status,count(*) n FROM booking.inquiries WHERE deleted_at IS NULL GROUP BY status) c));
END $$;

CREATE OR REPLACE FUNCTION booking.tracker_page(p_actor uuid, p_kind text, p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT booking.is_admin(p_actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  RETURN jsonb_build_object(
    'meetings',(SELECT count(*) FROM booking.inquiries WHERE kind='meeting' AND deleted_at IS NULL),
    'quotes',(SELECT count(*) FROM booking.inquiries WHERE kind='rfq'),
    'items',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC,q.id DESC)
      FROM (SELECT id,kind,name,company,email,reference,status,version,created_at,scope,brief,
        budget,timeline,meeting_date,to_char(meeting_time,'HH24:MI') AS meeting_time,
        meeting_method,meeting_url,email_reply_logged_at,
        (SELECT sent_at FROM booking.meeting_mail WHERE inquiry_id=inquiries.id AND event='confirmed') AS confirmation_sent_at FROM booking.inquiries WHERE kind=p_kind AND deleted_at IS NULL
        ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET greatest(0,p_offset)) q),'[]'::jsonb));
END $$;
