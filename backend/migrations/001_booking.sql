-- StarApple booking v1. Apply only to the dedicated StarApple database.
-- Requires Neon Auth on the target branch. Never grant table access to browser roles.
BEGIN;
CREATE SCHEMA booking;
REVOKE ALL ON SCHEMA booking FROM PUBLIC;
CREATE SCHEMA booking_runtime;
REVOKE ALL ON SCHEMA booking_runtime FROM PUBLIC;

CREATE TABLE booking.inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE DEFAULT ('SAP-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))),
  request_id uuid NOT NULL UNIQUE,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind IN ('meeting','rfq')),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email=lower(email)),
  company text NOT NULL DEFAULT '' CHECK (length(company)<=120),
  scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 100),
  budget text NOT NULL DEFAULT '' CHECK (length(budget)<=80),
  brief text NOT NULL DEFAULT '' CHECK (length(brief)<=5000),
  timeline text NOT NULL DEFAULT '' CHECK (length(timeline)<=80),
  meeting_date date,
  meeting_time time,
  meeting_method text NOT NULL DEFAULT '' CHECK (meeting_method IN ('','video','phone','email')),
  consent_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','confirmed','declined','completed','reviewing','proposal','accepted')),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind='meeting' AND meeting_date IS NOT NULL AND meeting_time IN (time '09:00',time '11:00',time '14:00',time '16:00') AND meeting_method<>'')
     OR (kind='rfq' AND meeting_date IS NULL AND meeting_time IS NULL AND meeting_method='')),
  CHECK ((kind='meeting' AND status IN ('requested','confirmed','declined','completed'))
     OR (kind='rfq' AND status IN ('requested','reviewing','proposal','accepted','declined')))
);
CREATE UNIQUE INDEX one_confirmed_slot ON booking.inquiries(meeting_date,meeting_time) WHERE kind='meeting' AND status='confirmed';
CREATE INDEX recent_inquiries ON booking.inquiries(created_at DESC,id DESC);
CREATE INDEX inquiries_email_created ON booking.inquiries(email,created_at DESC);

CREATE TABLE booking.admin_members (
  auth_user_id uuid PRIMARY KEY,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE booking.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id uuid NOT NULL REFERENCES booking.inquiries(id),
  actor_id uuid NOT NULL,
  previous_status text NOT NULL,
  new_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE booking.attachments (
  inquiry_id uuid PRIMARY KEY REFERENCES booking.inquiries(id),
  filename text NOT NULL CHECK(length(filename) BETWEEN 1 AND 160),
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 5242880)
);
ALTER TABLE booking.inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.admin_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA booking FROM PUBLIC;

CREATE FUNCTION booking.submit(p_request uuid,p_hash text,p_payload jsonb,p_file text DEFAULT NULL)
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
    IF EXISTS(SELECT 1 FROM booking.inquiries WHERE meeting_date=d AND meeting_time=t AND status='confirmed') THEN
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

CREATE FUNCTION booking.availability(p_date date)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
 SELECT jsonb_build_object('unavailable',coalesce(jsonb_agg(to_char(meeting_time,'HH24:MI')),'[]'::jsonb))
 FROM booking.inquiries WHERE kind='meeting' AND status='confirmed' AND meeting_date=p_date;
$$;

CREATE FUNCTION booking.is_admin(p_actor uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
 SELECT EXISTS(SELECT 1 FROM booking.admin_members m JOIN neon_auth."user" u ON u.id=m.auth_user_id
 WHERE m.auth_user_id=p_actor AND m.active AND u."emailVerified" AND NOT coalesce(u.banned,false)
 AND EXISTS(SELECT 1 FROM neon_auth.session s WHERE s."userId"=u.id AND s."expiresAt">now()));
$$;

CREATE FUNCTION booking.admin_page(p_actor uuid,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
DECLARE result jsonb;
BEGIN
 IF NOT booking.is_admin(p_actor) THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC,q.id DESC),'[]'::jsonb) INTO result
 FROM (SELECT i.id,i.reference,i.kind,i.name,i.email,i.company,i.scope,i.budget,i.brief,i.timeline,i.meeting_date,
   to_char(i.meeting_time,'HH24:MI') AS meeting_time,i.meeting_method,i.status,i.version,i.created_at,i.updated_at,
   a.filename FROM booking.inquiries i LEFT JOIN booking.attachments a ON a.inquiry_id=i.id
   ORDER BY i.created_at DESC,i.id DESC LIMIT 50 OFFSET greatest(0,least(p_offset,10000))) q;
 RETURN jsonb_build_object('items',result,'total',(SELECT count(*) FROM booking.inquiries),
   'counts',(SELECT coalesce(jsonb_object_agg(status,n),'{}'::jsonb) FROM (SELECT status,count(*) n FROM booking.inquiries GROUP BY status) c));
END $$;

CREATE FUNCTION booking.admin_transition(p_actor uuid,p_id uuid,p_version integer,p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
DECLARE r booking.inquiries%ROWTYPE; today date:=(now() AT TIME ZONE 'Asia/Manila')::date;
BEGIN
 IF NOT booking.is_admin(p_actor) THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 PERFORM pg_advisory_xact_lock(84518362);
 SELECT * INTO r FROM booking.inquiries WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF r.version<>p_version THEN RETURN jsonb_build_object('error','stale'); END IF;
 IF NOT ( (r.kind='meeting' AND ((r.status='requested' AND p_status IN ('confirmed','declined')) OR (r.status='confirmed' AND p_status IN ('completed','declined'))))
       OR (r.kind='rfq' AND ((r.status='requested' AND p_status IN ('reviewing','declined')) OR (r.status='reviewing' AND p_status IN ('proposal','declined')) OR (r.status='proposal' AND p_status IN ('accepted','declined'))))) THEN
   RETURN jsonb_build_object('error','invalid_transition'); END IF;
 IF p_status='confirmed' AND (r.meeting_date<today OR (r.meeting_date=today AND r.meeting_time<=(now() AT TIME ZONE 'Asia/Manila')::time) OR EXISTS(
   SELECT 1 FROM booking.inquiries WHERE id<>r.id AND meeting_date=r.meeting_date AND meeting_time=r.meeting_time AND status='confirmed')) THEN
   RETURN jsonb_build_object('error','slot_taken'); END IF;
 UPDATE booking.inquiries SET status=p_status,version=version+1,updated_at=now() WHERE id=r.id;
 INSERT INTO booking.audit_log(inquiry_id,actor_id,previous_status,new_status) VALUES(r.id,p_actor,r.status,p_status);
 RETURN jsonb_build_object('ok',true,'status',p_status,'version',r.version+1);
END $$;

CREATE FUNCTION booking.admin_attachment(p_actor uuid,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
DECLARE result jsonb;
BEGIN
 IF NOT booking.is_admin(p_actor) THEN RETURN jsonb_build_object('error','forbidden'); END IF;
 SELECT jsonb_build_object('filename',filename,'content',encode(content,'base64')) INTO result FROM booking.attachments WHERE inquiry_id=p_id;
 RETURN coalesce(result,jsonb_build_object('error','not_found'));
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA booking FROM PUBLIC;
COMMIT;
