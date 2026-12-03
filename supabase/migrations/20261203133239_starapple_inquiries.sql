-- The public website submits through the Edge Function only. These tables and
-- RPCs intentionally grant no access to anonymous or ordinary signed-in users.
create schema if not exists starapple_private;
revoke all on schema starapple_private from public, anon, authenticated;
grant usage on schema starapple_private to service_role;

create table starapple_private.inquiry_attempts (
  request_id uuid primary key,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  reference text not null constraint starapple_attempt_reference_unique unique
    check (reference ~ '^SAP-[0-9A-F]{10}$'),
  state text not null default 'pending' check (state in ('pending', 'completed')),
  lease_token uuid not null,
  lease_expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  check ((state = 'completed') = (completed_at is not null))
);

create table starapple_private.inquiry_rate_limits (
  bucket_key text primary key check (char_length(bucket_key) between 1 and 160),
  hits integer not null check (hits >= 0),
  expires_at timestamptz not null
);
create index starapple_rate_limits_expiry_idx
  on starapple_private.inquiry_rate_limits (expires_at);

create table public.starapple_inquiries (
  id uuid primary key references starapple_private.inquiry_attempts(request_id),
  reference text not null unique check (reference ~ '^SAP-[0-9A-F]{10}$'),
  kind text not null check (kind in ('meeting', 'rfq')),
  status text not null check (status in
    ('requested', 'new', 'reviewing', 'confirmed', 'declined', 'cancelled', 'completed', 'closed')),
  name text not null check (char_length(name) between 2 and 100),
  email text not null check (char_length(email) between 3 and 254
    and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  company text not null default '' check (char_length(company) <= 120),
  brief text not null default '' check (char_length(brief) <= 5000),
  scope text,
  budget text,
  meeting_date date,
  meeting_time time without time zone,
  timezone text,
  attachment jsonb check (attachment is null or jsonb_typeof(attachment) = 'object'),
  consented_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint starapple_inquiry_kind_fields check (
    (kind = 'meeting'
      and status in ('requested', 'reviewing', 'confirmed', 'declined', 'cancelled', 'completed')
      and meeting_date is not null and meeting_time is not null
      and timezone = 'Asia/Manila' and timezone is not null
      and extract(isodow from meeting_date) between 1 and 5
      and meeting_time in (time '09:00', time '11:00', time '14:00', time '16:00')
      and char_length(brief) <= 2000
      and scope is null and budget is null and attachment is null and consented_at is null)
    or
    (kind = 'rfq'
      and status in ('new', 'reviewing', 'declined', 'closed')
      and meeting_date is null and meeting_time is null and timezone is null
      and scope is not null and scope in ('Custom App Development', 'Web Platforms',
        'IT Consulting', 'Cloud Infrastructure', 'Something else / Not sure yet')
      and budget is not null and budget in ('Under $5,000', '$5,000–$15,000',
        '$15,000–$50,000', '$50,000+', 'Let''s discuss')
      and char_length(brief) between 20 and 5000 and consented_at is not null)
  )
);
create index starapple_inquiries_status_created_idx
  on public.starapple_inquiries (status, created_at desc);
create index starapple_inquiries_meeting_date_idx
  on public.starapple_inquiries (meeting_date, meeting_time)
  where kind = 'meeting';

alter table public.starapple_inquiries enable row level security;
alter table starapple_private.inquiry_attempts enable row level security;
alter table starapple_private.inquiry_rate_limits enable row level security;
revoke all on table public.starapple_inquiries,
  starapple_private.inquiry_attempts, starapple_private.inquiry_rate_limits
  from public, anon, authenticated;
grant select, insert, update, delete on table public.starapple_inquiries,
  starapple_private.inquiry_attempts, starapple_private.inquiry_rate_limits to service_role;

-- Operators manage requests through Supabase's authorized dashboard. Neither
-- a supplied email nor a public API key grants access to anybody's requests.
create function starapple_private.touch_inquiry_updated_at()
returns trigger language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function starapple_private.touch_inquiry_updated_at()
  from public, anon, authenticated;
grant execute on function starapple_private.touch_inquiry_updated_at() to service_role;
create trigger starapple_inquiry_updated_at before update on public.starapple_inquiries
  for each row execute function starapple_private.touch_inquiry_updated_at();

create function public.starapple_prepare_inquiry(
  p_request_id uuid, p_payload_hash text, p_email_hash text
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  v_attempt starapple_private.inquiry_attempts%rowtype;
  v_now timestamptz;
  v_hour timestamptz;
  v_day timestamptz;
  v_keys text[];
  v_caps integer[] := array[3, 10, 60, 300];
  v_expiries timestamptz[];
  v_i integer;
  v_hits integer;
  v_lease uuid;
  v_reference text;
  v_constraint text;
  v_reference_tries integer := 0;
begin
  if p_request_id is null or p_payload_hash is null or p_email_hash is null
    or p_payload_hash !~ '^[0-9a-f]{64}$' or p_email_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid_inquiry_identity';
  end if;

  -- All three RPCs take this request lock before examining a lease. A hash
  -- collision only serializes two unrelated requests; it cannot admit a retry.
  perform pg_advisory_xact_lock(1835886064, hashtext(p_request_id::text));
  v_now := clock_timestamp();
  select * into v_attempt from starapple_private.inquiry_attempts
    where request_id = p_request_id for update;
  if found then
    -- The payload hash already binds the normalized email. The separate quota
    -- HMAC can change after server-key rotation without invalidating a receipt.
    if v_attempt.payload_hash <> p_payload_hash then
      return jsonb_build_object('result', 'conflict');
    end if;
    if v_attempt.state = 'completed' then
      return jsonb_build_object('result', 'replay', 'reference', v_attempt.reference);
    end if;
    if v_attempt.lease_expires_at > v_now then
      return jsonb_build_object('result', 'busy', 'reference', v_attempt.reference,
        'retry_after', greatest(1, ceil(extract(epoch from (v_attempt.lease_expires_at - v_now)))::integer));
    end if;
    v_lease := gen_random_uuid();
    update starapple_private.inquiry_attempts
      set lease_token = v_lease, lease_expires_at = v_now + interval '120 seconds', updated_at = v_now
      where request_id = p_request_id;
    return jsonb_build_object('result', 'reserved', 'reference', v_attempt.reference,
      'lease_token', v_lease);
  end if;

  v_hour := date_trunc('hour', v_now at time zone 'UTC') at time zone 'UTC';
  v_day := date_trunc('day', v_now at time zone 'UTC') at time zone 'UTC';
  v_keys := array[
    'email/hour/' || p_email_hash || '/' || to_char(v_hour at time zone 'UTC', 'YYYYMMDDHH24'),
    'email/day/' || p_email_hash || '/' || to_char(v_day at time zone 'UTC', 'YYYYMMDD'),
    'global/hour/' || to_char(v_hour at time zone 'UTC', 'YYYYMMDDHH24'),
    'global/day/' || to_char(v_day at time zone 'UTC', 'YYYYMMDD')
  ];
  v_expiries := array[v_hour + interval '1 hour', v_day + interval '1 day',
    v_hour + interval '1 hour', v_day + interval '1 day'];

  -- Acquire every quota lock in a consistent order before checking any quota.
  -- This makes the four checks and increments one transaction, including
  -- concurrent requests with different emails sharing the global counters.
  for v_i in select i from generate_subscripts(v_keys, 1) as i order by v_keys[i] loop
    perform pg_advisory_xact_lock(1835886065, hashtext(v_keys[v_i]));
  end loop;
  for v_i in 1..4 loop
    select hits into v_hits from starapple_private.inquiry_rate_limits where bucket_key = v_keys[v_i];
    if coalesce(v_hits, 0) >= v_caps[v_i] then
      return jsonb_build_object('result', 'limited',
        'retry_after', greatest(1, ceil(extract(epoch from (v_expiries[v_i] - v_now)))::integer));
    end if;
  end loop;
  for v_i in 1..4 loop
    insert into starapple_private.inquiry_rate_limits (bucket_key, hits, expires_at)
      values (v_keys[v_i], 1, v_expiries[v_i])
    on conflict (bucket_key) do update
      set hits = starapple_private.inquiry_rate_limits.hits + 1;
  end loop;

  -- Bounded housekeeping never removes an inquiry or an idempotency receipt.
  -- Skip rows another request is already cleaning instead of waiting on them.
  delete from starapple_private.inquiry_rate_limits where bucket_key in (
    select bucket_key from starapple_private.inquiry_rate_limits
    where expires_at < v_now - interval '1 day'
    order by expires_at, bucket_key limit 200 for update skip locked
  );

  v_lease := gen_random_uuid();
  loop
    v_reference_tries := v_reference_tries + 1;
    v_reference := 'SAP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    begin
      insert into starapple_private.inquiry_attempts
        (request_id, payload_hash, email_hash, reference, lease_token, lease_expires_at, created_at, updated_at)
      values (p_request_id, p_payload_hash, p_email_hash, v_reference, v_lease,
        v_now + interval '120 seconds', v_now, v_now);
      exit;
    exception when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint <> 'starapple_attempt_reference_unique' or v_reference_tries >= 5 then
        raise;
      end if;
    end;
  end loop;
  return jsonb_build_object('result', 'reserved', 'reference', v_reference, 'lease_token', v_lease);
end;
$$;

create function public.starapple_complete_inquiry(
  p_request_id uuid, p_lease_token uuid, p_payload jsonb, p_attachment jsonb
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  v_attempt starapple_private.inquiry_attempts%rowtype;
  v_now timestamptz;
  v_today date;
  v_kind text;
  v_name text;
  v_email text;
  v_company text;
  v_brief text;
  v_scope text;
  v_budget text;
  v_meeting_date date;
  v_meeting_time time without time zone;
  v_timezone text;
  v_consent timestamptz;
  v_path text;
  v_filename text;
  v_mime text;
  v_size bigint;
  v_prefix text;
  v_suffix text;
begin
  if p_request_id is null or p_lease_token is null then
    raise exception using errcode = '22023', message = 'invalid_inquiry_identity';
  end if;
  perform pg_advisory_xact_lock(1835886064, hashtext(p_request_id::text));
  v_now := clock_timestamp();
  select * into v_attempt from starapple_private.inquiry_attempts
    where request_id = p_request_id for update;
  if not found or v_attempt.lease_token <> p_lease_token then
    return jsonb_build_object('result', 'busy');
  end if;
  if v_attempt.state = 'completed' then
    return jsonb_build_object('result', 'replay', 'reference', v_attempt.reference);
  end if;
  if v_attempt.lease_expires_at <= v_now then
    return jsonb_build_object('result', 'busy');
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception using errcode = '22023', message = 'invalid_inquiry_payload';
  end if;
  if exists (select 1 from jsonb_each(p_payload) as item
      where item.key not in ('kind', 'name', 'email', 'company', 'brief', 'scope', 'budget',
        'meetingDate', 'meetingTime', 'timezone', 'consent') or jsonb_typeof(item.value) <> 'string') then
    raise exception using errcode = '22023', message = 'invalid_inquiry_payload';
  end if;
  v_kind := coalesce(p_payload->>'kind', '');
  v_name := btrim(coalesce(p_payload->>'name', ''));
  v_email := lower(btrim(coalesce(p_payload->>'email', '')));
  v_company := btrim(coalesce(p_payload->>'company', ''));
  v_brief := btrim(coalesce(p_payload->>'brief', ''));
  if v_kind not in ('meeting', 'rfq') or char_length(v_name) not between 2 and 100
    or char_length(v_email) > 254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or char_length(v_company) > 120 or char_length(v_brief) > 5000 then
    raise exception using errcode = '22023', message = 'invalid_inquiry_payload';
  end if;

  if v_kind = 'meeting' then
    if coalesce(p_payload->>'meetingDate', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or coalesce(p_payload->>'meetingTime', '') not in ('09:00', '11:00', '14:00', '16:00')
      or coalesce(p_payload->>'timezone', '') <> 'Asia/Manila'
      or char_length(v_brief) > 2000 or p_attachment is not null
      or p_payload ?| array['scope', 'budget', 'consent'] then
      raise exception using errcode = '22023', message = 'invalid_inquiry_payload';
    end if;
    begin
      v_meeting_date := (p_payload->>'meetingDate')::date;
      v_meeting_time := (p_payload->>'meetingTime')::time;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception using errcode = '22023', message = 'invalid_inquiry_payload';
    end;
    v_today := (v_now at time zone 'Asia/Manila')::date;
    if v_meeting_date <= v_today or v_meeting_date > v_today + 90
      or extract(isodow from v_meeting_date) not between 1 and 5 then
      raise exception using errcode = '22023', message = 'invalid_inquiry_payload';
    end if;
    v_timezone := 'Asia/Manila';
  else
    v_scope := coalesce(p_payload->>'scope', '');
    v_budget := coalesce(p_payload->>'budget', '');
    if v_scope not in ('Custom App Development', 'Web Platforms', 'IT Consulting',
        'Cloud Infrastructure', 'Something else / Not sure yet')
      or v_budget not in ('Under $5,000', '$5,000–$15,000', '$15,000–$50,000', '$50,000+', 'Let''s discuss')
      or char_length(v_brief) < 20 or coalesce(p_payload->>'consent', '') <> 'on'
      or p_payload ?| array['meetingDate', 'meetingTime', 'timezone'] then
      raise exception using errcode = '22023', message = 'invalid_inquiry_payload';
    end if;
    v_consent := v_now;
  end if;

  if p_attachment is not null then
    if jsonb_typeof(p_attachment) <> 'object' then
      raise exception using errcode = '22023', message = 'invalid_inquiry_attachment';
    end if;
    if not (p_attachment ?& array['storagePath', 'originalFilename', 'contentType', 'size', 'sha256'])
      or exists (select 1 from jsonb_each(p_attachment) as item
        where item.key not in ('storagePath', 'originalFilename', 'contentType', 'size', 'sha256')
          or (item.key <> 'size' and jsonb_typeof(item.value) <> 'string'))
      or jsonb_typeof(p_attachment->'size') <> 'number'
      or coalesce(p_attachment->>'size', '') !~ '^[0-9]{1,7}$'
      or coalesce(p_attachment->>'sha256', '') !~ '^[0-9a-f]{64}$' then
      raise exception using errcode = '22023', message = 'invalid_inquiry_attachment';
    end if;
    v_path := p_attachment->>'storagePath';
    v_filename := p_attachment->>'originalFilename';
    v_mime := p_attachment->>'contentType';
    v_size := (p_attachment->>'size')::bigint;
    v_prefix := p_request_id::text || '/' || p_lease_token::text || '/';
    v_suffix := substr(v_path, char_length(v_prefix) + 1);
    if left(v_path, char_length(v_prefix)) <> v_prefix
      or v_suffix !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$'
      or strpos(v_suffix, '..') > 0
      or char_length(v_filename) not between 1 and 255
      or v_filename ~ '[[:cntrl:]]' or strpos(v_filename, '/') > 0 or strpos(v_filename, chr(92)) > 0
      or v_size not between 1 and 5242880
      or not (
        (lower(v_filename) ~ '\.pdf$' and v_mime = 'application/pdf')
        or (lower(v_filename) ~ '\.doc$' and v_mime = 'application/msword')
        or (lower(v_filename) ~ '\.docx$' and v_mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        or (lower(v_filename) ~ '\.png$' and v_mime = 'image/png')
        or (lower(v_filename) ~ '\.jpe?g$' and v_mime = 'image/jpeg')
      ) then
      raise exception using errcode = '22023', message = 'invalid_inquiry_attachment';
    end if;
  end if;

  insert into public.starapple_inquiries
    (id, reference, kind, status, name, email, company, brief, scope, budget,
      meeting_date, meeting_time, timezone, attachment, consented_at, created_at, updated_at)
  values (p_request_id, v_attempt.reference, v_kind, case when v_kind = 'meeting' then 'requested' else 'new' end,
    v_name, v_email, v_company, v_brief, v_scope, v_budget, v_meeting_date,
    v_meeting_time, v_timezone, p_attachment, v_consent, v_now, v_now);
  update starapple_private.inquiry_attempts
    set state = 'completed', completed_at = v_now, updated_at = v_now
    where request_id = p_request_id;
  return jsonb_build_object('result', 'completed', 'reference', v_attempt.reference);
end;
$$;

create function public.starapple_release_inquiry(p_request_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  v_now timestamptz;
begin
  if p_request_id is null or p_lease_token is null then
    raise exception using errcode = '22023', message = 'invalid_inquiry_identity';
  end if;
  perform pg_advisory_xact_lock(1835886064, hashtext(p_request_id::text));
  v_now := clock_timestamp();
  update starapple_private.inquiry_attempts
    set lease_expires_at = least(lease_expires_at, v_now - interval '1 millisecond'), updated_at = v_now
    where request_id = p_request_id and lease_token = p_lease_token and state = 'pending';
  if found then
    return jsonb_build_object('result', 'released');
  end if;
  return jsonb_build_object('result', 'ignored');
end;
$$;

revoke all on function public.starapple_prepare_inquiry(uuid, text, text),
  public.starapple_complete_inquiry(uuid, uuid, jsonb, jsonb),
  public.starapple_release_inquiry(uuid, uuid) from public, anon, authenticated;
grant execute on function public.starapple_prepare_inquiry(uuid, text, text),
  public.starapple_complete_inquiry(uuid, uuid, jsonb, jsonb),
  public.starapple_release_inquiry(uuid, uuid) to service_role;

-- Bucket access has no anon/authenticated policies. Only the trusted Edge
-- Function and authorized dashboard operators can store or retrieve files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('starapple-inquiry-files', 'starapple-inquiry-files', false, 5242880,
  array['application/pdf', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/png', 'image/jpeg'])
on conflict (id) do nothing;

comment on table public.starapple_inquiries is
  'Private StarApple meeting preferences and proposal requests. Received requests do not confirm a meeting or send email.';
comment on table starapple_private.inquiry_attempts is
  'Server-only idempotency receipts and 120-second upload leases. Completed receipts must be retained while request retries are supported.';
