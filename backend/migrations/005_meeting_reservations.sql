BEGIN;
CREATE OR REPLACE FUNCTION booking.submit(p_request uuid,p_hash text,p_payload jsonb,p_file text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
DECLARE r booking.inquiries%ROWTYPE; k text:=p_payload->>'kind'; d date; t time; f bytea; today date:=(now() AT TIME ZONE 'Asia/Manila')::date; 
BEGIN
  -- Serialize admission and confirmation so limits and slot checks cannot race.
  PERFORM pg_advisory_xact_lock(84518362);
  SELECT * INTO r FROM booking.inquiries WHERE request_id=p_request;
  IF FOUND THEN
    IF r.payload_hash<>p_hash THEN RETURN jsonb_build_object('error','request_conflict'); END IF;
    RETURN jsonb_build_object('reference',r.reference,'status','received','duplicate',true);
  END IF;
  IF (SELECT count(*) FROM booking.inquiries WHERE created_at>now()-interval '1 day')>=80 OR
     (SELECT count(*) FROM booking.inquiries WHERE email=p_payload->>'email' AND created_at>now()-interval '1 day')>=3 THEN
    RETURN jsonb_build_object('error','rate_limit');
  END IF;
  IF k='meeting' THEN
    d:=(p_payload->>'meetingDate')::date; t:=(p_payload->>'meetingTime')::time;
    IF d<=today OR d>today+90 OR extract(isodow FROM d)>5 OR t NOT IN (time '09:00',time '11:00',time '14:00',time '16:00') THEN
      RETURN jsonb_build_object('error','invalid_slot');
    END IF;
    IF EXISTS(SELECT 1 FROM booking.inquiries WHERE meeting_date=d AND meeting_time=t AND status IN ('requested','confirmed','completed')) THEN
      RETURN jsonb_build_object('error','slot_taken');
    END IF;
  END IF;
  IF p_file IS NOT NULL THEN
    f:=decode(p_file,'base64');
    IF k<>'rfq' OR octet_length(f)>5242880 OR octet_length(f)=0 THEN RETURN jsonb_build_object('error','invalid_file'); END IF;
    IF (SELECT coalesce(sum(octet_length(content)),0) FROM booking.attachments)+octet_length(f)>104857600 THEN
      RETURN jsonb_build_object('error','attachment_capacity');
    END IF;
  END IF;
  INSERT INTO booking.inquiries(request_id,payload_hash,kind,name,email,company,scope,budget,brief,timeline,meeting_date,meeting_time,meeting_method)
    VALUES(p_request,p_hash,k,p_payload->>'name',p_payload->>'email',coalesce(p_payload->>'company',''),p_payload->>'scope',
      coalesce(p_payload->>'budget',''),coalesce(p_payload->>'brief',''),coalesce(p_payload->>'timeline',''),d,t,
      CASE WHEN k='meeting' THEN p_payload->>'meetingMethod' ELSE '' END) RETURNING * INTO r;
  IF f IS NOT NULL THEN INSERT INTO booking.attachments(inquiry_id,filename,content) VALUES(r.id,p_payload->>'filename',f); END IF;
  RETURN jsonb_build_object('reference',r.reference,'status','received','duplicate',false);
END $$;

CREATE OR REPLACE FUNCTION booking.availability(p_date date)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
 SELECT jsonb_build_object('unavailable',coalesce(jsonb_agg(DISTINCT to_char(meeting_time,'HH24:MI')),'[]'::jsonb))
 FROM booking.inquiries WHERE kind='meeting' AND status IN ('requested','confirmed','completed') AND meeting_date=p_date;
$$;

CREATE FUNCTION booking.calendar_slots()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_object_agg(day,slots),'{}'::jsonb) FROM (
    SELECT to_char(meeting_date,'YYYY-MM-DD') AS day,jsonb_agg(DISTINCT to_char(meeting_time,'HH24:MI')) AS slots
    FROM booking.inquiries WHERE kind='meeting' AND status IN ('requested','confirmed','completed')
      AND meeting_date BETWEEN (now() AT TIME ZONE 'Asia/Manila')::date AND (now() AT TIME ZONE 'Asia/Manila')::date+90
    GROUP BY meeting_date
  ) days
$$;
ALTER TABLE booking.inquiries ADD COLUMN meeting_url text;
CREATE TABLE booking.meeting_mail (
  inquiry_id uuid REFERENCES booking.inquiries(id), event text CHECK(event IN ('received','confirmed')),
  available_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, PRIMARY KEY(inquiry_id,event)
);
REVOKE ALL ON booking.meeting_mail FROM PUBLIC;
CREATE FUNCTION booking.queue_meeting_mail() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.kind='meeting' THEN
    IF TG_OP='INSERT' THEN
      INSERT INTO booking.meeting_mail(inquiry_id,event) VALUES(NEW.id,'received');
    ELSIF NEW.status='confirmed' AND OLD.status IS DISTINCT FROM NEW.status THEN
      IF NEW.meeting_url IS NULL THEN RAISE EXCEPTION 'Meeting link required'; END IF;
      INSERT INTO booking.meeting_mail(inquiry_id,event) VALUES(NEW.id,'confirmed');
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER meeting_notifications AFTER INSERT OR UPDATE OF status ON booking.inquiries
FOR EACH ROW EXECUTE FUNCTION booking.queue_meeting_mail();

CREATE FUNCTION booking.confirm_meeting(p_actor uuid,p_id uuid,p_version integer,p_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  IF NOT booking.is_admin(p_actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  PERFORM pg_advisory_xact_lock(84518362);
  IF EXISTS(SELECT FROM booking.inquiries a JOIN booking.inquiries b USING(meeting_date,meeting_time)
    WHERE a.id=p_id AND b.id<>a.id AND b.status='completed') THEN RETURN '{"error":"slot_taken"}'; END IF;
  UPDATE booking.inquiries SET meeting_url=p_url WHERE id=p_id AND kind='meeting' AND version=p_version AND status='requested';
  IF NOT FOUND THEN RETURN '{"error":"stale"}'; END IF;
  result:=booking.admin_transition(p_actor,p_id,p_version,'confirmed');
  IF result ? 'error' THEN UPDATE booking.inquiries SET meeting_url=NULL WHERE id=p_id; END IF;
  RETURN result;
END $$;

CREATE FUNCTION booking.claim_mail(p_target text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH candidate AS (
    SELECT q.inquiry_id,q.event FROM booking.meeting_mail q JOIN booking.inquiries i ON i.id=q.inquiry_id
    WHERE (p_target IS NULL OR i.reference=p_target OR i.id::text=p_target) AND q.sent_at IS NULL AND q.available_at<=now() AND i.status IN ('requested','confirmed')
      AND (i.meeting_date+i.meeting_time) AT TIME ZONE 'Asia/Manila'>now()
      AND (q.event='received' OR NOT EXISTS(SELECT FROM booking.meeting_mail earlier WHERE earlier.inquiry_id=q.inquiry_id AND earlier.event='received' AND earlier.sent_at IS NULL))
    ORDER BY q.available_at LIMIT 1 FOR UPDATE OF q SKIP LOCKED
  ), claimed AS (
    UPDATE booking.meeting_mail q SET available_at=now()+interval '5 minutes' FROM candidate c
    WHERE (q.inquiry_id,q.event)=(c.inquiry_id,c.event) RETURNING q.inquiry_id,q.event
  )
  SELECT coalesce((SELECT jsonb_build_object('id',i.id,'event',c.event,'recipient',i.email,'reference',i.reference,
    'day',i.meeting_date,'time',to_char(i.meeting_time,'HH24:MI'),'link',i.meeting_url)
    FROM claimed c JOIN booking.inquiries i ON i.id=c.inquiry_id),'{}'::jsonb)
$$;
CREATE FUNCTION booking.finish_mail(p_id uuid,p_event text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  UPDATE booking.meeting_mail SET sent_at=now() WHERE inquiry_id=p_id AND event=p_event;
  SELECT '{"ok":true}'::jsonb
$$;
CREATE OR REPLACE FUNCTION booking.tracker_page(p_actor uuid, p_kind text, p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT booking.is_admin(p_actor) THEN RETURN '{"error":"forbidden"}'; END IF;
  RETURN jsonb_build_object(
    'meetings',(SELECT count(*) FROM booking.inquiries WHERE kind='meeting'),
    'quotes',(SELECT count(*) FROM booking.inquiries WHERE kind='rfq'),
    'items',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC,q.id DESC)
      FROM (SELECT id,kind,name,company,email,reference,status,version,created_at,scope,brief,
        budget,timeline,meeting_date,to_char(meeting_time,'HH24:MI') AS meeting_time,
        meeting_method,meeting_url,email_reply_logged_at,
        (SELECT sent_at FROM booking.meeting_mail WHERE inquiry_id=inquiries.id AND event='confirmed') AS confirmation_sent_at FROM booking.inquiries WHERE kind=p_kind
        ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET greatest(0,p_offset)) q),'[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION booking.calendar_slots(),booking.queue_meeting_mail(),booking.confirm_meeting(uuid,uuid,integer,text),booking.claim_mail(text),booking.finish_mail(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.calendar_slots(),booking.confirm_meeting(uuid,uuid,integer,text),booking.claim_mail(text),booking.finish_mail(uuid,text) TO booking_api;
COMMIT;
