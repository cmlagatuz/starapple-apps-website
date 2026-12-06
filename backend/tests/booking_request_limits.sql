-- Run on a development branch with room under the daily site limit.
-- The exception handler rolls back all fixtures, including pending mail.
DO $check$
DECLARE
  email text := gen_random_uuid()::text || '@example.invalid';
  req uuid := gen_random_uuid(); h text := repeat('a',64); res jsonb; p jsonb; q jsonb;
  d date; pending integer; n integer; tm text;
BEGIN
  SELECT day::date INTO STRICT d FROM generate_series((now() AT TIME ZONE 'Asia/Manila')::date+10,(now() AT TIME ZONE 'Asia/Manila')::date+89,interval '1 day') day
    WHERE extract(isodow FROM day) <= 5 AND NOT EXISTS(SELECT FROM booking.inquiries i WHERE i.meeting_date=day::date) LIMIT 1;
  p:=jsonb_build_object('kind','meeting','name','Regression test','scope','Discovery consultation','email',email,'meetingDate',d,'meetingTime','09:00','meetingMethod','video');
  q:=jsonb_build_object('kind','rfq','name','Regression test','email',email,'scope','Discovery consultation');
  FOR n IN 1..3 LOOP
    res:=booking.submit(gen_random_uuid(),h,q); IF NOT (res ? 'reference') THEN RAISE EXCEPTION 'quote admission %',res; END IF;
  END LOOP;
  res:=booking.submit(gen_random_uuid(),h,q); IF res->>'error' IS DISTINCT FROM 'quote_request_limit' THEN RAISE EXCEPTION 'quote cap %',res; END IF;
  res:=booking.submit(req,h,p); IF NOT (res ? 'reference') THEN RAISE EXCEPTION 'booking after quotes %',res; END IF;
  res:=booking.submit(gen_random_uuid(),h,p); IF res->>'error' IS DISTINCT FROM 'slot_taken' THEN RAISE EXCEPTION 'occupied slot %',res; END IF;
  FOREACH tm IN ARRAY ARRAY['11:00','14:00'] LOOP
    res:=booking.submit(gen_random_uuid(),h,p||jsonb_build_object('meetingTime',tm));
    IF NOT (res ? 'reference') THEN RAISE EXCEPTION 'meeting insert %',res; END IF;
  END LOOP;
  res:=booking.submit(req,h,p); IF res->>'duplicate' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'retry %',res; END IF;
  res:=booking.submit(gen_random_uuid(),h,p||'{"meetingTime":"16:00"}'::jsonb);
  IF res->>'error' IS DISTINCT FROM 'meeting_request_limit' OR (res->>'retryAfter')::int IS DISTINCT FROM 86400 THEN RAISE EXCEPTION 'meeting cap %',res; END IF;
  UPDATE booking.inquiries SET status='declined' WHERE request_id=req;
  res:=booking.submit(gen_random_uuid(),h,p); IF NOT (res ? 'reference') THEN RAISE EXCEPTION 'replacement %',res; END IF;
  UPDATE booking.inquiries SET status='declined',deleted_at=now() WHERE meeting_date=d AND meeting_time='14:00';
  res:=booking.submit(gen_random_uuid(),h,p||'{"meetingTime":"16:00"}'::jsonb); IF NOT (res ? 'reference') THEN RAISE EXCEPTION 'replacement after deletion %',res; END IF;
  SELECT greatest(0,80-count(*)) INTO pending FROM booking.inquiries WHERE created_at>now()-interval '24 hours';
  INSERT INTO booking.inquiries(request_id,payload_hash,kind,name,email,scope)
    SELECT gen_random_uuid(),h,'rfq','Rate fixture',email,'Discovery consultation' FROM generate_series(1,pending);
  res:=booking.submit(gen_random_uuid(),h,q||jsonb_build_object('email','other-'||email));
  IF res->>'error' IS DISTINCT FROM 'site_request_limit' OR coalesce((res->>'retryAfter')::int,0)<=0 THEN RAISE EXCEPTION 'global cap %',res; END IF;
  RAISE EXCEPTION USING ERRCODE='ZB001',MESSAGE='roll back the synthetic records';
EXCEPTION WHEN SQLSTATE 'ZB001' THEN NULL;
END $check$;
