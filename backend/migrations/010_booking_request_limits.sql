CREATE OR REPLACE FUNCTION booking.submit(p_request uuid,p_hash text,p_payload jsonb,p_file text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,booking AS $$
DECLARE r booking.inquiries%ROWTYPE; k text:=p_payload->>'kind'; d date; t time; f bytea; today date:=(now() AT TIME ZONE 'Asia/Manila')::date;
  site_retry_at timestamptz; email_retry_at timestamptz; quota_error text; retry_at timestamptz;
BEGIN
  -- Serialize admission and confirmation so limits and slot checks cannot race.
  PERFORM pg_advisory_xact_lock(84518362);
  SELECT * INTO r FROM booking.inquiries WHERE request_id=p_request;
  IF FOUND THEN
    IF r.payload_hash<>p_hash THEN RETURN jsonb_build_object('error','request_conflict'); END IF;
    RETURN jsonb_build_object('reference',r.reference,'status','received','duplicate',true);
  END IF;
  -- The Nth newest accepted request determines when the rolling window has room.
  SELECT created_at + interval '24 hours' INTO site_retry_at FROM booking.inquiries
    WHERE created_at > now() - interval '24 hours'
    ORDER BY created_at DESC OFFSET 79 LIMIT 1;
  SELECT created_at + interval '24 hours' INTO email_retry_at FROM booking.inquiries
    WHERE email = p_payload->>'email' AND kind = k AND created_at > now() - interval '24 hours'
      AND (k <> 'meeting' OR (deleted_at IS NULL AND status <> 'declined'))
    ORDER BY created_at DESC OFFSET 2 LIMIT 1;
  retry_at := greatest(site_retry_at, email_retry_at);
  IF retry_at IS NOT NULL THEN
    quota_error := CASE WHEN retry_at = site_retry_at THEN 'site_request_limit'
                        WHEN k = 'meeting' THEN 'meeting_request_limit' ELSE 'quote_request_limit' END;
    RETURN jsonb_build_object('error',quota_error,'retryAfter',ceil(extract(epoch FROM retry_at - now()))::integer);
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
