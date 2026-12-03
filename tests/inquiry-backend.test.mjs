import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../supabase/functions/submit-inquiry/handler.js';
import { createRepository } from '../supabase/functions/submit-inquiry/repository.js';
import { MAX_BODY_BYTES, MAX_FILE_BYTES, emailBucket } from '../supabase/functions/submit-inquiry/validation.js';

const ORIGIN = 'https://starappleapps.web.app';
const PUBLIC_KEY = 'sb_publishable_test';
const REQUEST_ID = '83ba8d10-3277-4f01-b204-7392e0c575f1';
const LEASE = '50bcfc00-6fc9-4014-b490-7ef84835364d';
const REFERENCE = 'SAP-01ABCDEF23';
const EMAIL_HASH = 'a'.repeat(64);
const NOW = new Date('2026-12-03T12:00:00Z');
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCX = Buffer.from('UEsDBBQAAAAIAFSEg13GEnoHrAAAAPEAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbF2Puw7CMAxFf6XKihoXBgaUlIEdGPgBK3HbiOahJBT4exKQOjBax/dcWxxfdm4Wisl4J9mWd+zYi9s7UGoKcUmyKedwAEhqIouJ+0CukMFHi7mMcYSA6o4jwa7r9qC8y+Rym6uD9eJS5NFoaq4Y8xktSQZPHzVorx62bPJiY83pF6vNkmEIs1GYy02wOP3X2fphMIrWfLWF6BWlZNxoZ74Si8Ztqh56Ad+n+g9QSwMEFAAAAAgAVISDXdpH6YmEAAAAsQAAABEAAAB3b3JkL2RvY3VtZW50LnhtbEXOwQ2DMAwF0FVQBsBpDz0gCEt0ASAGIpE4skPTbt+EHnp51teXLffj2x/NC1kchUHdWq1G0+fO0nJ6DKkpdZAuD2pPKXYAsuzoJ2kpYijdSuynVCJvkIltZFpQxIXNH3DX+gF+ckHVkzPZT52xwpVkniipmdnh2kPNVb6Ml78d+P9jvlBLAQIUAxQAAAAIAFSEg13GEnoHrAAAAPEAAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgAVISDXdpH6YmEAAAAsQAAABEAAAAAAAAAAAAAAIAB3QAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAACAAIAgAAAAJABAAAAAA==', 'base64');

function makeForm(fields) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) data.set(key, value);
  return data;
}
const common = { requestId: REQUEST_ID, name: 'Test Visitor', email: 'visitor@example.test', company: '', website: '' };
const meeting = (overrides = {}) => makeForm({ ...common, kind: 'meeting', brief: 'A discovery conversation.', meetingDate: '2026-12-04', meetingTime: '09:00', timezone: 'Asia/Manila', ...overrides });
const proposal = (overrides = {}) => makeForm({ ...common, kind: 'rfq', scope: 'Web Platforms', budget: "Let's discuss", brief: 'A synthetic project brief for testing only.', consent: 'on', ...overrides });
const pdf = () => new File(['%PDF-1.7\nSynthetic test brief\n%%EOF'], 'brief.pdf', { type: 'application/pdf' });

function request(body = meeting(), { origin = ORIGIN, key = PUBLIC_KEY, method = 'POST', headers = {} } = {}) {
  const allHeaders = new Headers(headers);
  if (origin !== null) allHeaders.set('origin', origin);
  if (key !== null) allHeaders.set('apikey', key);
  return new Request('https://example.test/functions/v1/submit-inquiry', { method, headers: allHeaders, ...(['POST', 'PUT'].includes(method) ? { body } : {}) });
}

function harness(overrides = {}, options = {}) {
  const calls = [], logs = [], hashedEmails = [];
  const defaults = {
    prepare: async () => ({ result: 'reserved', reference: REFERENCE, lease_token: LEASE }),
    complete: async () => ({ result: 'completed', reference: REFERENCE }),
    upload: async () => ({}), remove: async () => ({}), release: async () => ({})
  };
  const repository = Object.fromEntries(Object.entries(defaults).map(([name, fallback]) => [name, async (...args) => {
    calls.push({ name, args });
    return (overrides[name] || fallback)(...args);
  }]));
  const handle = createHandler({ repository, publishableKeys: [PUBLIC_KEY], now: () => NOW,
    hashEmail: async email => { hashedEmails.push(email); return EMAIL_HASH; }, log: value => logs.push(value), ...options });
  return { handle, calls, logs, hashedEmails };
}

test('real multipart meeting request persists normalized private data and returns only a reference/status', async () => {
  const h = harness();
  const response = await h.handle(request(meeting({ name: '  Test Visitor  ', email: 'VISITOR@EXAMPLE.TEST' })));
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { reference: REFERENCE, status: 'received' });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  assert.deepEqual(h.hashedEmails, ['visitor@example.test']);
  assert.deepEqual(h.calls.map(c => c.name), ['prepare', 'complete']);
  assert.equal(h.calls[0].args[0], REQUEST_ID);
  assert.match(h.calls[0].args[1], /^[a-f0-9]{64}$/);
  assert.equal(h.calls[0].args[2], EMAIL_HASH);
  const payload = h.calls[1].args[2];
  assert.equal(payload.name, 'Test Visitor');
  assert.equal(payload.email, 'visitor@example.test');
  assert.equal(payload.timezone, 'Asia/Manila');
  assert.equal(payload.status, undefined);
  assert.equal(h.calls[1].args[3], null);
  assert.deepEqual(h.logs, []);
});

test('preflight admits only configured origins without querying private storage', async () => {
  const h = harness();
  const response = await h.handle(request(null, { method: 'OPTIONS', key: null }));
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  assert.match(response.headers.get('access-control-allow-headers'), /apikey/);
  assert.equal(response.headers.get('vary'), 'Origin');
  assert.deepEqual(h.calls, []);
});

test('missing/foreign origins and missing/wrong API keys cannot reach persistence', async () => {
  for (const options of [{ origin: null }, { origin: 'https://foreign.example' }, { key: null }, { key: 'sb_publishable_wrong' }]) {
    const h = harness();
    const response = await h.handle(request(meeting(), options));
    assert.equal(response.status, 403);
    const text = await response.text();
    assert.doesNotMatch(text, /visitor@example|sb_publishable|lease_token|secret/i);
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.hashedEmails, []);
    if (options.origin !== undefined) assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
});

test('methods and absent server public-key configuration fail closed', async () => {
  const h = harness();
  const unsupported = await h.handle(request(null, { method: 'GET' }));
  assert.equal(unsupported.status, 405);
  assert.equal(unsupported.headers.get('allow'), 'POST, OPTIONS');
  assert.deepEqual(h.calls, []);
  const missingKeys = harness({}, { publishableKeys: [] });
  assert.equal((await missingKeys.handle(request())).status, 503);
  assert.deepEqual(missingKeys.calls, []);
});

test('JSON, malformed multipart and duplicate or privileged fields are rejected before database access', async () => {
  const repeated = meeting(); repeated.append('name', 'Second name');
  for (const body of [repeated, meeting({ status: 'confirmed' }), meeting({ reference: 'SAP-FFFFFFFFFF' }), meeting({ requestId: 'not-a-uuid' }), meeting({ website: 'https://bot.example' })]) {
    const h = harness();
    assert.equal((await h.handle(request(body))).status, 400);
    assert.deepEqual(h.calls, []);
  }
  const h = harness();
  assert.equal((await h.handle(request('{}', { headers: { 'content-type': 'application/json' } }))).status, 415);
  assert.equal((await h.handle(request('broken', { headers: { 'content-type': 'multipart/form-data; boundary=boundary' } }))).status, 400);
  assert.deepEqual(h.calls, []);
});

test('streaming body cap applies with missing or inaccurate Content-Length', async () => {
  for (const declared of [null, '1']) {
    const h = harness();
    let cancelled = false;
    const body = new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(MAX_BODY_BYTES));
      controller.enqueue(new Uint8Array(1));
    }, cancel() { cancelled = true; } });
    const headers = { origin: ORIGIN, apikey: PUBLIC_KEY, 'content-type': 'multipart/form-data; boundary=boundary' };
    if (declared) headers['content-length'] = declared;
    const req = new Request('https://example.test/inquiries', { method: 'POST', body, headers, duplex: 'half' });
    const response = await h.handle(req);
    assert.equal(response.status, 413);
    assert.equal(cancelled, true);
    assert.deepEqual(h.calls, []);
  }
});

test('meeting date validation uses real weekdays, fixed slots and Asia/Manila', async () => {
  for (const overrides of [
    { meetingDate: '2026-12-05' }, { meetingDate: '2026-12-06' }, { meetingDate: '2026-02-30' },
    { meetingTime: '10:00' }, { timezone: 'Asia/Riyadh' }, { scope: 'Web Platforms' }, { brief: 'x'.repeat(2001) }
  ]) {
    const h = harness();
    assert.equal((await h.handle(request(meeting(overrides)))).status, 400, JSON.stringify(overrides).slice(0, 100));
    assert.deepEqual(h.calls, []);
  }
  const valid = harness();
  assert.equal((await valid.handle(request(meeting({ meetingDate: '2027-03-03', meetingTime: '16:00' })))).status, 201);
  const tooFar = harness();
  assert.equal((await tooFar.handle(request(meeting({ meetingDate: '2027-03-04' })))).status, 400);
  assert.equal(tooFar.calls.some(c => c.name === 'complete'), false);
});

test('Manila midnight changes new-request eligibility and releases a rejected reservation', async () => {
  const before = harness({}, { now: () => new Date('2026-12-03T15:59:59.999Z') });
  assert.equal((await before.handle(request(meeting()))).status, 201);
  const after = harness({}, { now: () => new Date('2026-12-03T16:00:00Z') });
  assert.equal((await after.handle(request(meeting()))).status, 400);
  assert.deepEqual(after.calls.map(c => c.name), ['prepare', 'release']);
  assert.deepEqual(after.calls[1].args, [REQUEST_ID, LEASE]);
});

test('an already-saved request still replays its receipt after Manila midnight', async () => {
  const h = harness({ prepare: async () => ({ result: 'replay', reference: REFERENCE }) }, { now: () => new Date('2026-12-03T16:00:00Z') });
  const response = await h.handle(request(meeting()));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reference: REFERENCE, status: 'received' });
  assert.deepEqual(h.calls.map(c => c.name), ['prepare']);
});

test('proposal requests work with no file and the empty browser file field', async () => {
  for (const fields of [{}, { attachment: new File([], '', { type: 'application/octet-stream' }) }]) {
    const h = harness();
    const response = await h.handle(request(proposal(fields)));
    assert.equal(response.status, 201);
    assert.deepEqual(h.calls.map(c => c.name), ['prepare', 'complete']);
    assert.equal(h.calls[1].args[3], null);
    assert.equal(h.calls[1].args[2].consent, 'on');
  }
});

test('proposal consent, project options and text bounds remain authoritative', async () => {
  for (const overrides of [{ consent: '' }, { brief: 'Too short' }, { brief: 'x'.repeat(5001) }, { scope: 'Unlisted option' }, { budget: 'Free' }, { timezone: 'Asia/Manila' }, { attachment: 'not a file' }]) {
    const h = harness();
    assert.equal((await h.handle(request(proposal(overrides)))).status, 400);
    assert.deepEqual(h.calls, []);
  }
});

test('valid PDF upload is private, namespaced by request and lease, and attached only after storage succeeds', async () => {
  const h = harness();
  const response = await h.handle(request(proposal({ attachment: pdf() })));
  assert.equal(response.status, 201);
  assert.deepEqual(h.calls.map(c => c.name), ['prepare', 'upload', 'complete']);
  const path = `${REQUEST_ID}/${LEASE}/brief.pdf`;
  assert.equal(h.calls[1].args[0], path);
  assert.equal(h.calls[1].args[2], 'application/pdf');
  const attachment = h.calls[2].args[3];
  assert.equal(attachment.storagePath, path);
  assert.equal(attachment.originalFilename, 'brief.pdf');
  assert.match(attachment.sha256, /^[a-f0-9]{64}$/);
  const responseText = await response.text();
  assert.doesNotMatch(responseText, /storagePath|originalFilename|visitor@example|brief.pdf/);
});

test('forged file signatures, MIME mismatches, empty files and meeting attachments are rejected', async () => {
  for (const file of [
    new File(['plain text'], 'brief.pdf', { type: 'application/pdf' }),
    new File(['%PDF-1.7'], 'brief.png', { type: 'image/png' }),
    new File(['%PDF-1.7'], 'brief.pdf', { type: 'image/png' }),
    new File([], 'brief.pdf', { type: 'application/pdf' }),
    new File(['<script>bad()</script>'], 'brief.html', { type: 'text/html' })
  ]) {
    const h = harness();
    assert.equal((await h.handle(request(proposal({ attachment: file })))).status, 400);
    assert.deepEqual(h.calls, []);
  }
  const h = harness();
  assert.equal((await h.handle(request(meeting({ attachment: pdf() })))).status, 400);
  assert.deepEqual(h.calls, []);
});

test('attachment limit is enforced independently of the multipart body limit', async () => {
  const file = new File([new Uint8Array(MAX_FILE_BYTES + 1)], 'brief.pdf', { type: 'application/pdf' });
  const h = harness();
  assert.equal((await h.handle(request(proposal({ attachment: file })))).status, 413);
  assert.deepEqual(h.calls, []);
});

test('DOCX validation accepts a Word ZIP and rejects an incomplete ZIP header', async () => {
  const valid = harness();
  assert.equal((await valid.handle(request(proposal({ attachment: new File([DOCX], 'brief.docx', { type: DOCX_MIME }) })))).status, 201);
  const invalid = harness();
  const shortZip = new Uint8Array(28); shortZip.set([0x50, 0x4b, 0x03, 0x04]);
  assert.equal((await invalid.handle(request(proposal({ attachment: new File([shortZip], 'brief.docx', { type: DOCX_MIME }) })))).status, 400);
  assert.deepEqual(invalid.calls, []);
});

test('idempotent replay returns the original reference without storing another file or row', async () => {
  const h = harness({ prepare: async () => ({ result: 'replay', reference: REFERENCE }) });
  const response = await h.handle(request(proposal({ attachment: pdf() })));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reference: REFERENCE, status: 'received' });
  assert.deepEqual(h.calls.map(c => c.name), ['prepare']);
});

test('busy, rate-limited and conflicting reservations expose safe retry responses without writes', async () => {
  for (const [result, status, retry] of [['busy', 409, '10'], ['limited', 429, '3600'], ['conflict', 409, null]]) {
    const h = harness({ prepare: async () => ({ result }) });
    const response = await h.handle(request());
    assert.equal(response.status, status);
    assert.equal(response.headers.get('retry-after'), retry);
    assert.deepEqual(h.calls.map(c => c.name), ['prepare']);
    assert.doesNotMatch(await response.text(), /visitor@example|lease_token|payload_hash/);
  }
});

test('invalid backend replies and raw persistence failures disclose neither credentials nor form data', async () => {
  for (const prepare of [
    async () => { throw new Error('postgres password=private; visitor@example.test; rejected secret SQL'); },
    async () => ({ result: 'replay', reference: 'PRIVATE_BACKEND_DATA' }),
    async () => ({ result: 'reserved', reference: REFERENCE, lease_token: 'not-a-lease' })
  ]) {
    const h = harness({ prepare });
    const response = await h.handle(request());
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /postgres|password|visitor@example|PRIVATE_BACKEND|secret SQL/);
    assert.deepEqual(h.logs, ['INQUIRY_UNAVAILABLE']);
    assert.deepEqual(h.calls.map(c => c.name), ['prepare']);
  }
});

test('upload failures clean only the owned upload and release its reservation, even if cleanup fails', async () => {
  const h = harness({ upload: async () => { throw new Error('storage timeout'); }, remove: async () => { throw new Error('cleanup timeout'); } });
  const response = await h.handle(request(proposal({ attachment: pdf() })));
  assert.equal(response.status, 503);
  assert.deepEqual(h.calls.map(c => c.name), ['prepare', 'upload', 'remove', 'release']);
  assert.deepEqual(h.calls[2].args, [`${REQUEST_ID}/${LEASE}/brief.pdf`]);
  assert.deepEqual(h.calls[3].args, [REQUEST_ID, LEASE]);
});

test('an uncertain or invalid finalization never deletes an attachment or releases the lease', async () => {
  for (const complete of [
    async () => { throw new Error('Connection closed after database commit'); },
    async () => ({ result: 'unknown', reference: REFERENCE }),
    async () => ({ result: 'completed', reference: 'SAP-FFFFFFFFFF' })
  ]) {
    const h = harness({ complete });
    const response = await h.handle(request(proposal({ attachment: pdf() })));
    assert.equal(response.status, 503);
    assert.deepEqual(h.calls.map(c => c.name), ['prepare', 'upload', 'complete']);
    assert.deepEqual(h.logs, ['INQUIRY_UNAVAILABLE']);
  }
});

test('a confirmed replay during finalization returns the original receipt', async () => {
  const h = harness({ complete: async () => ({ result: 'replay', reference: REFERENCE }) });
  const response = await h.handle(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reference: REFERENCE, status: 'received' });
});

test('server repository uses private key headers and a private, non-upsert storage path', async () => {
  const calls = [];
  const repository = createRepository({ url: 'https://project.example.test', secretKey: 'sb_secret_test', fetchImpl: async (url, options) => {
    calls.push({ url: String(url), ...options });
    return Response.json({});
  } });
  await repository.prepare(REQUEST_ID, 'b'.repeat(64), EMAIL_HASH);
  await repository.upload(`${REQUEST_ID}/${LEASE}/brief.pdf`, new Uint8Array([1, 2, 3]), 'application/pdf');
  await repository.complete(REQUEST_ID, LEASE, { kind: 'rfq' }, null);
  await repository.remove(`${REQUEST_ID}/${LEASE}/brief.pdf`);
  await repository.release(REQUEST_ID, LEASE);
  for (const call of calls) {
    assert.equal(call.headers.apikey, 'sb_secret_test');
    assert.equal(call.headers.Authorization, undefined);
    assert.ok(call.signal instanceof AbortSignal);
  }
  assert.equal(calls[0].url, 'https://project.example.test/rest/v1/rpc/starapple_prepare_inquiry');
  assert.deepEqual(JSON.parse(calls[0].body), { p_request_id: REQUEST_ID, p_payload_hash: 'b'.repeat(64), p_email_hash: EMAIL_HASH });
  assert.match(calls[1].url, /\/storage\/v1\/object\/starapple-inquiry-files\//);
  assert.doesNotMatch(calls[1].url, /\/object\/public\//);
  assert.equal(calls[1].headers['x-upsert'], 'false');
  assert.equal(calls[1].headers['Cache-Control'], 'private, no-store');
  assert.deepEqual(JSON.parse(calls[3].body), { prefixes: [`${REQUEST_ID}/${LEASE}/brief.pdf`] });
});

test('repository supports legacy server keys and suppresses raw upstream failures', async () => {
  const repository = createRepository({ url: 'https://project.example.test', secretKey: 'legacy-test-key', fetchImpl: async (_, options) => {
    assert.equal(options.headers.Authorization, 'Bearer legacy-test-key');
    return new Response('private SQL and account information', { status: 500 });
  } });
  await assert.rejects(repository.prepare(REQUEST_ID, 'b'.repeat(64), EMAIL_HASH), error => error.message === 'BACKEND_REQUEST_FAILED');
  assert.throws(() => createRepository({ url: 'http://remote.example.test', secretKey: 'key' }), /INVALID_BACKEND_URL/);
  assert.throws(() => createRepository({ url: 'https://project.example.test' }), /BACKEND_NOT_CONFIGURED/);
});

test('email admission buckets are keyed hashes, not plaintext or an unkeyed digest', async () => {
  const first = await emailBucket('visitor@example.test', 'test-key-one');
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, await emailBucket('visitor@example.test', 'test-key-one'));
  assert.notEqual(first, await emailBucket('visitor@example.test', 'test-key-two'));
  assert.notEqual(first, await emailBucket('other@example.test', 'test-key-one'));
});
