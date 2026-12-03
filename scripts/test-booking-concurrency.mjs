import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {promisify} from 'node:util';

// Run after test-booking-db.mjs against CI's disposable PostgreSQL service.
// Separate psql processes are separate database sessions: these checks exercise
// actual competing transactions, rather than a sequential embedded database.
if (process.env.STARAPPLE_DISPOSABLE_DATABASE !== '1') {
  throw new Error('Use only a disposable test database; set STARAPPLE_DISPOSABLE_DATABASE=1.');
}
const host = process.env.PGHOST;
if (!['127.0.0.1', 'localhost'].includes(host)) {
  throw new Error('PGHOST must explicitly name localhost or 127.0.0.1 for concurrency tests.');
}
if (process.env.PGHOSTADDR && !['127.0.0.1', '::1'].includes(process.env.PGHOSTADDR)) {
  throw new Error('PGHOSTADDR must not redirect test connections to a remote database.');
}

const run = promisify(execFile);
const connectionEnv = {...process.env};
// Explicit host/user/database arguments select the disposable local database.
// Do not let a libpq service file or a separate host address override that host.
delete connectionEnv.PGHOSTADDR;
delete connectionEnv.PGSERVICE;
delete connectionEnv.PGSERVICEFILE;
const sqlString = value => `'${String(value).replaceAll("'", "''")}'`;
const hash = () => createHash('sha256').update(randomUUID()).digest('hex');
const concurrency = 8;

async function query(expression, startAt) {
  const rendezvous = startAt
    ? `select pg_sleep(greatest(0, extract(epoch from (${sqlString(startAt)}::timestamptz - clock_timestamp()))));`
    : '';
  const sql = `begin;
    set local lock_timeout = '10s';
    set local statement_timeout = '15s';
    set local role service_role;
    ${rendezvous}
    select ${expression};
    commit;`;
  const {stdout} = await run('psql', [
    '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1',
    '-h', host, '-U', 'postgres', '-d', 'postgres', '-c', sql
  ], {env: connectionEnv, timeout: 25000, maxBuffer: 256 * 1024});
  const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  assert.equal(lines.length, 1, 'Each test query must return exactly one JSON result');
  return JSON.parse(lines[0]);
}

async function compete(expressions) {
  assert.ok(expressions.length > 1 && expressions.length <= concurrency);
  // Give the sessions a common near-future start so the contenders overlap
  // even when CI takes a little time to launch the individual psql processes.
  const startAt = new Date(Date.now() + 1500).toISOString();
  const settled = await Promise.allSettled(expressions.map(expression => query(expression, startAt)));
  const failures = settled.filter(result => result.status === 'rejected').map(result => result.reason);
  if (failures.length) throw new AggregateError(failures, 'A competing database transaction failed');
  return settled.map(result => result.value);
}

const prepare = (id, payloadHash, emailHash) =>
  `public.starapple_prepare_inquiry(${sqlString(id)}::uuid, ${sqlString(payloadHash)}, ${sqlString(emailHash)})`;

// One request submitted by eight browser retries must obtain only one lease.
const requestId = randomUUID(), payloadHash = hash(), emailHash = hash();
const prepared = await compete(Array.from({length: concurrency}, () => prepare(requestId, payloadHash, emailHash)));
const reservations = prepared.filter(result => result.result === 'reserved');
assert.equal(reservations.length, 1, 'Concurrent identical requests must reserve exactly one lease');
assert.equal(prepared.filter(result => result.result === 'busy').length, concurrency - 1);
const reserved = reservations[0];
assert.match(reserved.reference, /^SAP-[A-F0-9]{10}$/);
assert.match(reserved.lease_token, /^[a-f0-9-]{36}$/);
for (const result of prepared) {
  assert.equal(result.reference, reserved.reference, 'Every identical request must retain one reference');
  if (result.result === 'busy') assert.equal(result.lease_token, undefined, 'A competing caller must not acquire the active lease');
}
const beforeFinalization = await query(`jsonb_build_object(
  'attempts', (select count(*) from starapple_private.inquiry_attempts where request_id = ${sqlString(requestId)}::uuid),
  'inquiries', (select count(*) from public.starapple_inquiries where id = ${sqlString(requestId)}::uuid),
  'email_quota', (select coalesce(sum(hits), 0) from starapple_private.inquiry_rate_limits
    where bucket_key like ${sqlString(`email/%/${emailHash}/%`)})
)`);
assert.deepEqual(beforeFinalization, {attempts: 1, inquiries: 0, email_quota: 2});
console.log('Passed: eight competing prepares reserve one lease and consume one email admission.');

// Completing that same lease concurrently must commit exactly one record and
// return the same durable receipt to every finalization retry.
const payload = {
  kind: 'rfq', name: 'StarApple concurrency test',
  email: `booking-${requestId}@example.invalid`, company: '',
  brief: 'Synthetic concurrency test in a disposable local database.',
  scope: 'Web Platforms', budget: "Let's discuss", consent: 'on'
};
const complete = `public.starapple_complete_inquiry(
  ${sqlString(requestId)}::uuid, ${sqlString(reserved.lease_token)}::uuid,
  ${sqlString(JSON.stringify(payload))}::jsonb, null
)`;
const completed = await compete(Array.from({length: concurrency}, () => complete));
assert.equal(completed.filter(result => result.result === 'completed').length, 1,
  'Concurrent finalizations must commit exactly one inquiry');
assert.equal(completed.filter(result => result.result === 'replay').length, concurrency - 1);
for (const result of completed) assert.equal(result.reference, reserved.reference);
const finalState = await query(`jsonb_build_object(
  'attempt_state', (select state from starapple_private.inquiry_attempts where request_id = ${sqlString(requestId)}::uuid),
  'inquiries', (select count(*) from public.starapple_inquiries where id = ${sqlString(requestId)}::uuid),
  'status', (select status from public.starapple_inquiries where id = ${sqlString(requestId)}::uuid),
  'reference', (select reference from public.starapple_inquiries where id = ${sqlString(requestId)}::uuid),
  'email', (select email from public.starapple_inquiries where id = ${sqlString(requestId)}::uuid),
  'email_quota', (select coalesce(sum(hits), 0) from starapple_private.inquiry_rate_limits
    where bucket_key like ${sqlString(`email/%/${emailHash}/%`)})
)`);
assert.deepEqual(finalState, {
  attempt_state: 'completed', inquiries: 1, status: 'new', reference: reserved.reference,
  email: payload.email, email_quota: 2
});
console.log('Passed: eight competing finalizations create one inquiry and return seven replays.');

// Different requests sharing one email quota race on different request locks.
// The shared quota locks must still admit no more than three in the hour.
const sharedEmailHash = hash();
const requestIds = Array.from({length: concurrency}, () => randomUUID());
const limited = await compete(requestIds.map(id => prepare(id, hash(), sharedEmailHash)));
assert.equal(limited.filter(result => result.result === 'reserved').length, 3,
  'A fresh email must receive exactly three hourly admissions under contention');
assert.equal(limited.filter(result => result.result === 'limited').length, concurrency - 3,
  'Every remaining contender must be rate-limited');
const admittedIds = requestIds.filter((_, index) => limited[index].result === 'reserved');
const idsSql = requestIds.map(id => `${sqlString(id)}::uuid`).join(',');
const quotaState = await query(`jsonb_build_object(
  'attempt_ids', (select coalesce(jsonb_agg(request_id::text order by request_id::text), '[]'::jsonb)
    from starapple_private.inquiry_attempts where request_id in (${idsSql})),
  'inquiries', (select count(*) from public.starapple_inquiries where id in (${idsSql})),
  'email_quota', (select coalesce(sum(hits), 0) from starapple_private.inquiry_rate_limits
    where bucket_key like ${sqlString(`email/%/${sharedEmailHash}/%`)})
)`);
assert.deepEqual(quotaState, {attempt_ids: admittedIds.sort(), inquiries: 0, email_quota: 6});
console.log('Passed: eight different requests sharing an email admit three and reject five without side effects.');
console.log('Booking concurrency checks passed on real PostgreSQL using service_role.');
