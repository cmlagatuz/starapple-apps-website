-- Local/test database; all synthetic records and cleanup effects roll back.
begin;
set local statement_timeout = '15s';
set local role service_role;
do $$
declare
  v_prefix text := 'cleanup-test/' || gen_random_uuid()::text || '/';
  v_id uuid := gen_random_uuid();
  v_email_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_result jsonb;
  v_lease uuid;
  v_i integer;
begin
  for v_i in 1..205 loop
    insert into starapple_private.inquiry_rate_limits (bucket_key, hits, expires_at)
      values (v_prefix || v_i::text, 1, clock_timestamp() - interval '30 days' - v_i * interval '1 second');
  end loop;
  insert into starapple_private.inquiry_rate_limits (bucket_key, hits, expires_at)
    values (v_prefix || 'recent', 1, clock_timestamp() - interval '12 hours');
  v_result := public.starapple_prepare_inquiry(v_id, repeat('a', 64), v_email_hash);
  if v_result->>'result' <> 'reserved' then raise exception 'Cleanup test request was not reserved'; end if;
  v_lease := (v_result->>'lease_token')::uuid;
  if (select count(*) from starapple_private.inquiry_rate_limits where bucket_key like v_prefix || '%') <> 6 then
    raise exception 'Cleanup must remove only 200 stale synthetic buckets per fresh admission';
  end if;
  if not exists (select 1 from starapple_private.inquiry_rate_limits where bucket_key = v_prefix || 'recent') then
    raise exception 'Cleanup removed a recent bucket';
  end if;
  perform public.starapple_release_inquiry(v_id, v_lease);
  v_result := public.starapple_prepare_inquiry(v_id, repeat('a', 64), v_email_hash);
  if v_result->>'result' <> 'reserved' or not exists
    (select 1 from starapple_private.inquiry_attempts where request_id = v_id) then
    raise exception 'Cleanup removed an idempotency receipt';
  end if;
  if (select count(*) from starapple_private.inquiry_rate_limits where bucket_key like v_prefix || '%') <> 6 then
    raise exception 'Retry performed fresh-admission housekeeping';
  end if;
end;
$$;
reset role;
rollback;
