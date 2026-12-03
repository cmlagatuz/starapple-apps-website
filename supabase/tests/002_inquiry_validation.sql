-- Synthetic records and quota updates are rolled back. No Storage objects are uploaded.
begin;
set local statement_timeout = '15s';
set local role service_role;

do $$
declare
  v_id uuid := gen_random_uuid();
  v_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_email_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_result jsonb;
  v_lease uuid;
  v_date date := (clock_timestamp() at time zone 'Asia/Manila')::date + 1;
  v_invalid_date date;
  v_payload jsonb;
  v_invalid jsonb;
  v_count integer := 0;
begin
  while extract(isodow from v_date) > 5 loop v_date := v_date + 1; end loop;
  v_result := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  if v_result->>'result' <> 'reserved' then raise exception 'Meeting was not reserved'; end if;
  v_lease := (v_result->>'lease_token')::uuid;
  v_payload := jsonb_build_object('kind', 'meeting', 'name', 'StarApple SQL test',
    'email', 'meeting-' || v_id::text || '@example.invalid', 'company', '', 'brief', '',
    'meetingDate', v_date::text, 'meetingTime', '09:00', 'timezone', 'Asia/Manila');
  for v_invalid in select value from jsonb_array_elements(jsonb_build_array(
    v_payload || jsonb_build_object('meetingDate', '2026-02-30'),
    v_payload || jsonb_build_object('meetingDate', ((clock_timestamp() at time zone 'Asia/Manila')::date)::text),
    v_payload || jsonb_build_object('meetingDate', ((clock_timestamp() at time zone 'Asia/Manila')::date + 91)::text),
    v_payload || jsonb_build_object('meetingTime', '10:00'),
    v_payload || jsonb_build_object('timezone', 'UTC'),
    v_payload || jsonb_build_object('status', 'confirmed'),
    v_payload || jsonb_build_object('name', 'x'),
    v_payload || jsonb_build_object('name', 123),
    v_payload || jsonb_build_object('email', 'not-an-email'),
    v_payload || jsonb_build_object('company', repeat('x', 121)),
    v_payload || jsonb_build_object('brief', repeat('x', 2001)),
    v_payload || jsonb_build_object('budget', 'Under $5,000'),
    to_jsonb('not an object'::text),
    '[]'::jsonb
  )) loop
    begin
      perform public.starapple_complete_inquiry(v_id, v_lease, v_invalid, null);
      raise exception 'Invalid meeting payload unexpectedly succeeded';
    exception when invalid_parameter_value then
      if sqlerrm <> 'invalid_inquiry_payload' then raise; end if;
      v_count := v_count + 1;
    end;
  end loop;
  v_invalid_date := v_date;
  while extract(isodow from v_invalid_date) <> 6 loop v_invalid_date := v_invalid_date + 1; end loop;
  begin
    perform public.starapple_complete_inquiry(v_id, v_lease,
      v_payload || jsonb_build_object('meetingDate', v_invalid_date::text), null);
    raise exception 'Weekend preference unexpectedly succeeded';
  exception when invalid_parameter_value then
    if sqlerrm <> 'invalid_inquiry_payload' then raise; end if;
    v_count := v_count + 1;
  end;
  if v_count <> 15 or exists (select 1 from public.starapple_inquiries where id = v_id) then
    raise exception 'A rejected meeting wrote a record';
  end if;
  v_result := public.starapple_complete_inquiry(v_id, v_lease, v_payload, null);
  if v_result->>'result' <> 'completed' or not exists
    (select 1 from public.starapple_inquiries where id = v_id and status = 'requested'
      and meeting_date = v_date and meeting_time = time '09:00' and timezone = 'Asia/Manila') then
    raise exception 'Meeting preference was not stored as awaiting confirmation';
  end if;
end;
$$;

do $$
declare
  v_id uuid := gen_random_uuid();
  v_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_email_hash text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_result jsonb;
  v_lease uuid;
  v_payload jsonb;
  v_attachment jsonb;
  v_invalid jsonb;
  v_count integer := 0;
begin
  v_result := public.starapple_prepare_inquiry(v_id, v_hash, v_email_hash);
  if v_result->>'result' <> 'reserved' then raise exception 'Proposal was not reserved'; end if;
  v_lease := (v_result->>'lease_token')::uuid;
  v_payload := jsonb_build_object('kind', 'rfq', 'name', 'StarApple SQL test',
    'email', 'proposal-' || v_id::text || '@example.invalid', 'company', '',
    'brief', 'Synthetic proposal used only in a rolled-back database test.',
    'scope', 'Web Platforms', 'budget', 'Let''s discuss', 'consent', 'on');
  begin
    perform public.starapple_complete_inquiry(v_id, v_lease, v_payload - 'consent', null);
    raise exception 'Missing proposal consent unexpectedly succeeded';
  exception when invalid_parameter_value then
    if sqlerrm <> 'invalid_inquiry_payload' then raise; end if;
  end;
  v_attachment := jsonb_build_object('storagePath', v_id::text || '/' || v_lease::text || '/brief.pdf',
    'originalFilename', 'brief.pdf', 'contentType', 'application/pdf', 'size', 100,
    'sha256', repeat('a', 64));
  for v_invalid in select value from jsonb_array_elements(jsonb_build_array(
    v_attachment || jsonb_build_object('storagePath', gen_random_uuid()::text || '/' || v_lease::text || '/brief.pdf'),
    v_attachment || jsonb_build_object('storagePath', v_id::text || '/' || gen_random_uuid()::text || '/brief.pdf'),
    v_attachment || jsonb_build_object('storagePath', v_id::text || '/' || v_lease::text || '/../brief.pdf'),
    v_attachment || jsonb_build_object('size', 0),
    v_attachment || jsonb_build_object('size', 5242881),
    v_attachment || jsonb_build_object('size', '100'),
    v_attachment || jsonb_build_object('size', 1.5),
    v_attachment || jsonb_build_object('contentType', 'application/octet-stream'),
    v_attachment || jsonb_build_object('originalFilename', 'brief.png'),
    v_attachment || jsonb_build_object('originalFilename', '../brief.pdf'),
    v_attachment || jsonb_build_object('sha256', 'invalid'),
    v_attachment - 'sha256',
    v_attachment || jsonb_build_object('publicUrl', 'https://example.invalid/brief.pdf'),
    '[]'::jsonb,
    to_jsonb('not an object'::text)
  )) loop
    begin
      perform public.starapple_complete_inquiry(v_id, v_lease, v_payload, v_invalid);
      raise exception 'Invalid attachment metadata unexpectedly succeeded';
    exception when invalid_parameter_value then
      if sqlerrm <> 'invalid_inquiry_attachment' then raise; end if;
      v_count := v_count + 1;
    end;
  end loop;
  if v_count <> 15 or exists (select 1 from public.starapple_inquiries where id = v_id) then
    raise exception 'A rejected attachment wrote a record';
  end if;
  v_result := public.starapple_complete_inquiry(v_id, v_lease, v_payload, v_attachment);
  if v_result->>'result' <> 'completed' or not exists
    (select 1 from public.starapple_inquiries where id = v_id and attachment = v_attachment) then
    raise exception 'Valid lease-owned attachment metadata did not persist';
  end if;
end;
$$;
reset role;
rollback;
