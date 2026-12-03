-- Isolated email hashes ensure only synthetic email buckets are seeded.
-- Global counters are incremented by these test requests, then rolled back.
-- Run before public traffic or in a local/test database; quota locks are held
-- until rollback. Do not use this as a recurring probe on a busy production site.
begin;
set local statement_timeout = '15s';
set local role service_role;

do $$
declare
  v_email_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_id uuid;
  v_result jsonb;
  v_i integer;
  v_count integer;
begin
  for v_i in 1..3 loop
    v_result := public.starapple_prepare_inquiry(gen_random_uuid(), v_hash, v_email_hash);
    if v_result->>'result' <> 'reserved' then raise exception 'Hourly email cap rejected request % too early', v_i; end if;
  end loop;
  v_id := gen_random_uuid();
  v_result := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  if v_result->>'result' <> 'limited' or (v_result->>'retry_after')::integer < 1 then
    raise exception 'Fourth request exceeded the hourly email cap';
  end if;
  if exists (select 1 from starapple_private.inquiry_attempts where request_id = v_id) then
    raise exception 'Rejected request created an idempotency receipt';
  end if;
  select sum(hits) into v_count from starapple_private.inquiry_rate_limits
    where bucket_key like 'email/%/' || v_email_hash || '/%';
  if v_count <> 6 then raise exception 'Rejected request incremented email counters'; end if;
end;
$$;

do $$
declare
  v_email_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_day timestamptz := date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC';
  v_key text;
  v_result jsonb;
begin
  v_key := 'email/day/' || v_email_hash || '/' || to_char(v_day at time zone 'UTC', 'YYYYMMDD');
  insert into starapple_private.inquiry_rate_limits (bucket_key, hits, expires_at)
    values (v_key, 10, v_day + interval '1 day');
  v_result := public.starapple_prepare_inquiry(gen_random_uuid(), v_hash, v_email_hash);
  if v_result->>'result' <> 'limited' then raise exception 'Daily email cap was not enforced'; end if;
  if (select hits from starapple_private.inquiry_rate_limits where bucket_key = v_key) <> 10 then
    raise exception 'Rejected request changed the daily email counter';
  end if;
  if (select count(*) from starapple_private.inquiry_rate_limits
      where bucket_key like 'email/%/' || v_email_hash || '/%') <> 1 then
    raise exception 'Rate-limited request created unnecessary quota rows';
  end if;
end;
$$;

reset role;
rollback;
