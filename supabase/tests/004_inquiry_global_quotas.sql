-- Local/test database or an unused project BEFORE public traffic only.
-- This test refuses to modify a pre-existing current global quota bucket.
-- Its synthetic rows and requests are rolled back in each transaction.
begin;
set local statement_timeout = '15s';
set local role service_role;
do $$
declare
  v_hour timestamptz := date_trunc('hour', clock_timestamp() at time zone 'UTC') at time zone 'UTC';
  v_day timestamptz := date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC';
  v_hour_key text;
  v_day_key text;
  v_email_hash text;
  v_result jsonb;
  v_i integer;
  v_id uuid;
begin
  v_hour_key := 'global/hour/' || to_char(v_hour at time zone 'UTC', 'YYYYMMDDHH24');
  v_day_key := 'global/day/' || to_char(v_day at time zone 'UTC', 'YYYYMMDD');
  if exists (select 1 from starapple_private.inquiry_rate_limits where bucket_key in (v_hour_key, v_day_key)) then
    raise exception 'Global quota tests require an isolated database with no current global counters';
  end if;
  for v_i in 1..60 loop
    v_email_hash := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
    v_result := public.starapple_prepare_inquiry(gen_random_uuid(), repeat('a', 64), v_email_hash);
    if v_result->>'result' <> 'reserved' then raise exception 'Global hourly cap rejected request % too early', v_i; end if;
  end loop;
  v_id := gen_random_uuid();
  v_email_hash := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_result := public.starapple_prepare_inquiry(v_id, repeat('a', 64), v_email_hash);
  if v_result->>'result' <> 'limited' then raise exception 'Global hourly cap admitted a 61st request'; end if;
  if exists (select 1 from starapple_private.inquiry_attempts where request_id = v_id)
    or exists (select 1 from starapple_private.inquiry_rate_limits where bucket_key like 'email/%/' || v_email_hash || '/%') then
    raise exception 'Globally limited request left receipt or email quota rows';
  end if;
  if (select hits from starapple_private.inquiry_rate_limits where bucket_key = v_hour_key) <> 60
    or (select hits from starapple_private.inquiry_rate_limits where bucket_key = v_day_key) <> 60 then
    raise exception 'Global rejection changed an already full counter';
  end if;
end;
$$;
reset role;
rollback;

begin;
set local statement_timeout = '15s';
set local role service_role;
do $$
declare
  v_day timestamptz := date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC';
  v_key text;
  v_result jsonb;
  v_email_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  v_key := 'global/day/' || to_char(v_day at time zone 'UTC', 'YYYYMMDD');
  if exists (select 1 from starapple_private.inquiry_rate_limits where bucket_key = v_key) then
    raise exception 'Global quota tests require an isolated database with no current global counters';
  end if;
  insert into starapple_private.inquiry_rate_limits (bucket_key, hits, expires_at)
    values (v_key, 300, v_day + interval '1 day');
  v_result := public.starapple_prepare_inquiry(gen_random_uuid(), repeat('a', 64), v_email_hash);
  if v_result->>'result' <> 'limited' then raise exception 'Global daily cap was not enforced'; end if;
  if (select hits from starapple_private.inquiry_rate_limits where bucket_key = v_key) <> 300
    or exists (select 1 from starapple_private.inquiry_rate_limits where bucket_key like 'email/%/' || v_email_hash || '/%') then
    raise exception 'Global daily rejection changed counters';
  end if;
end;
$$;
reset role;
rollback;
