-- Run as the authorized project administrator against a local/test database.
-- Everything below rolls back, including synthetic requests and quota changes.
-- The service_role/anon/authenticated roles must already exist (Supabase does this).
begin;
set local statement_timeout = '15s';

do $$
declare
  v_role text;
  v_function text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.starapple_inquiries'::regclass)
    or not (select relrowsecurity from pg_class where oid = 'starapple_private.inquiry_attempts'::regclass)
    or not (select relrowsecurity from pg_class where oid = 'starapple_private.inquiry_rate_limits'::regclass) then
    raise exception 'RLS must be enabled on every inquiry table';
  end if;
  foreach v_role in array array['anon', 'authenticated'] loop
    if has_table_privilege(v_role, 'public.starapple_inquiries', 'SELECT,INSERT,UPDATE,DELETE')
      or has_schema_privilege(v_role, 'starapple_private', 'USAGE') then
      raise exception 'Public role % unexpectedly has inquiry access', v_role;
    end if;
    foreach v_function in array array[
      'public.starapple_prepare_inquiry(uuid,text,text)',
      'public.starapple_complete_inquiry(uuid,uuid,jsonb,jsonb)',
      'public.starapple_release_inquiry(uuid,uuid)'
    ] loop
      if has_function_privilege(v_role, v_function, 'EXECUTE') then
        raise exception 'Public role % unexpectedly can execute %', v_role, v_function;
      end if;
    end loop;
  end loop;
  if exists (select 1 from pg_proc where oid in (
      'public.starapple_prepare_inquiry(uuid,text,text)'::regprocedure,
      'public.starapple_complete_inquiry(uuid,uuid,jsonb,jsonb)'::regprocedure,
      'public.starapple_release_inquiry(uuid,uuid)'::regprocedure
    ) and prosecdef) then
    raise exception 'Inquiry RPCs must not bypass caller privileges';
  end if;
  if not exists (select 1 from storage.buckets where id = 'starapple-inquiry-files'
      and public = false and file_size_limit = 5242880
      and allowed_mime_types @> array['application/pdf', 'image/png', 'image/jpeg']
      and not ('application/octet-stream' = any(allowed_mime_types))) then
    raise exception 'Private attachment bucket limits are missing';
  end if;
end;
$$;

-- Exercise actual denied statements, rather than only reading grants.
set local role anon;
do $$
begin
  begin
    perform count(*) from public.starapple_inquiries;
    raise exception 'Anonymous inquiry SELECT unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.starapple_prepare_inquiry(gen_random_uuid(), repeat('a', 64), repeat('b', 64));
    raise exception 'Anonymous inquiry RPC unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.starapple_inquiries where false;
    raise exception 'Anonymous inquiry DELETE unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

set local role authenticated;
do $$
begin
  begin
    perform count(*) from public.starapple_inquiries;
    raise exception 'Ordinary authenticated inquiry SELECT unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.starapple_release_inquiry(gen_random_uuid(), gen_random_uuid());
    raise exception 'Ordinary authenticated inquiry RPC unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.starapple_inquiries set status = 'confirmed' where false;
    raise exception 'Ordinary authenticated inquiry UPDATE unexpectedly succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

set local role service_role;
do $$
declare
  v_id uuid := gen_random_uuid();
  v_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_email_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_prepared jsonb;
  v_result jsonb;
  v_lease uuid;
  v_old_lease uuid;
  v_reference text;
  v_before integer;
  v_after integer;
  v_payload jsonb;
begin
  v_payload := jsonb_build_object('kind', 'rfq', 'name', 'StarApple SQL test',
    'email', 'booking-' || v_id::text || '@example.invalid', 'company', '',
    'brief', 'Synthetic proposal used only in a rolled-back database test.',
    'scope', 'Web Platforms', 'budget', 'Let''s discuss', 'consent', 'on');
  v_prepared := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  if v_prepared->>'result' <> 'reserved' then raise exception 'First request was not reserved'; end if;
  v_lease := (v_prepared->>'lease_token')::uuid;
  v_reference := v_prepared->>'reference';
  if v_reference !~ '^SAP-[0-9A-F]{10}$' then raise exception 'Invalid public reference'; end if;
  select coalesce(sum(hits), 0) into v_before from starapple_private.inquiry_rate_limits
    where bucket_key like 'email/%/' || v_email_hash || '/%';

  v_result := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  if v_result->>'result' <> 'busy' then raise exception 'Active lease was admitted twice'; end if;
  v_result := public.starapple_prepare_inquiry(v_id, repeat('f', 64), v_email_hash);
  if v_result->>'result' <> 'conflict' then raise exception 'Changed retry did not conflict'; end if;
  v_result := public.starapple_complete_inquiry(v_id, gen_random_uuid(), v_payload, null);
  if v_result->>'result' <> 'busy' then raise exception 'Wrong lease token was accepted'; end if;
  v_result := public.starapple_release_inquiry(v_id, gen_random_uuid());
  if v_result->>'result' <> 'ignored' then raise exception 'Wrong token released a lease'; end if;
  v_result := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  if v_result->>'result' <> 'busy' then raise exception 'Wrong token changed lease state'; end if;

  v_result := public.starapple_release_inquiry(v_id, v_lease);
  if v_result->>'result' <> 'released' then raise exception 'Owned lease was not released'; end if;
  v_result := public.starapple_complete_inquiry(v_id, v_lease, v_payload, null);
  if v_result->>'result' <> 'busy' then raise exception 'Expired lease completed a request'; end if;
  v_old_lease := v_lease;
  v_prepared := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  v_lease := (v_prepared->>'lease_token')::uuid;
  if v_prepared->>'result' <> 'reserved' or v_lease = v_old_lease
    or v_prepared->>'reference' <> v_reference then
    raise exception 'Retry must receive a new lease and retain its reference';
  end if;
  v_result := public.starapple_complete_inquiry(v_id, v_old_lease, v_payload, null);
  if v_result->>'result' <> 'busy' then raise exception 'Stale attempt completed the request'; end if;

  v_result := public.starapple_complete_inquiry(v_id, v_lease, v_payload, null);
  if v_result->>'result' <> 'completed' or v_result->>'reference' <> v_reference then
    raise exception 'Valid request did not complete';
  end if;
  if (select count(*) from public.starapple_inquiries where id = v_id and status = 'new'
      and attachment is null and consented_at is not null) <> 1 then
    raise exception 'Proposal was not stored exactly once with contact consent';
  end if;
  v_result := public.starapple_complete_inquiry(v_id, v_lease, v_payload, null);
  if v_result->>'result' <> 'replay' or v_result->>'reference' <> v_reference then
    raise exception 'Finalization retry did not return the original receipt';
  end if;
  v_result := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  if v_result->>'result' <> 'replay' or v_result->>'reference' <> v_reference
    or v_result ? 'lease_token' then
    raise exception 'Completed replay was admitted for another upload';
  end if;
  v_result := public.starapple_prepare_inquiry(v_id, v_hash, repeat('c', 64));
  if v_result->>'result' <> 'replay' or v_result->>'reference' <> v_reference then
    raise exception 'Server-key rotation invalidated a completed receipt';
  end if;
  v_result := public.starapple_release_inquiry(v_id, v_lease);
  if v_result->>'result' <> 'ignored' then raise exception 'Completed receipt was released'; end if;
  select coalesce(sum(hits), 0) into v_after from starapple_private.inquiry_rate_limits
    where bucket_key like 'email/%/' || v_email_hash || '/%';
  if v_before <> 2 or v_after <> v_before then raise exception 'Retries consumed additional quota'; end if;
end;
$$;
reset role;

rollback;
