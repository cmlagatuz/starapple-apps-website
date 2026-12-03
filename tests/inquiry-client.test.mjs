import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInquiryClient } from '../src/inquiry-client.js';

const reference = 'SAP-A123456789';
const json = (body, status = 201) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const form = (overrides = {}) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({ kind: 'meeting', name: 'Test Visitor', email: 'visitor@example.test', website: '', ...overrides })) data.set(name, value);
  return data;
};
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

test('inquiry client sends multipart data, configured endpoint and public API key', async () => {
  let observed;
  const submit = createInquiryClient({
    getConfig: () => ({ apiEndpoint: 'https://example.test/functions/v1/inquiries', supabasePublishableKey: 'sb_publishable_test' }),
    fetchImpl: async (url, options) => { observed = { url, ...options }; return json({ reference }); }
  });
  const original = form();
  assert.equal(await submit(original), reference);
  assert.equal(observed.url, 'https://example.test/functions/v1/inquiries');
  assert.equal(observed.method, 'POST');
  assert.deepEqual(observed.headers, { apikey: 'sb_publishable_test' });
  assert.ok(observed.body instanceof FormData);
  assert.equal(observed.body.get('name'), 'Test Visitor');
  assert.match(observed.body.get('requestId'), uuidPattern);
  assert.equal(original.has('requestId'), false, 'caller form data is not mutated');
});

test('inquiry client supports the existing same-origin endpoint without a key', async () => {
  const submit = createInquiryClient({ getConfig: () => ({}), fetchImpl: async (url, options) => {
    assert.equal(url, '/api/inquiries');
    assert.deepEqual(options.headers, {});
    return json({ reference });
  } });
  assert.equal(await submit(form()), reference);
});

test('uncertain network retries reuse the request ID, and success clears it', async () => {
  const ids = [];
  const submit = createInquiryClient({ fetchImpl: async (_, options) => {
    ids.push(options.body.get('requestId'));
    if (ids.length === 1) throw new TypeError('Failed to fetch');
    return json({ reference });
  } });
  await assert.rejects(submit(form()), /Check your internet connection/);
  const reordered = new FormData();
  for (const [name, value] of [...form()].reverse()) reordered.append(name, value);
  assert.equal(await submit(reordered), reference);
  assert.equal(ids[0], ids[1]);
  await submit(form());
  assert.notEqual(ids[2], ids[1]);
});

test('edited details receive a new ID after an uncertain submission', async () => {
  const ids = [];
  const submit = createInquiryClient({ fetchImpl: async (_, options) => {
    ids.push(options.body.get('requestId'));
    throw new TypeError('Failed to fetch');
  } });
  await assert.rejects(submit(form()), /could not connect/);
  await assert.rejects(submit(form({ name: 'Another Visitor' })), /could not connect/);
  assert.notEqual(ids[0], ids[1]);
});

test('attachment content participates in retry identity, even with identical file metadata', async () => {
  const ids = [];
  const submit = createInquiryClient({ fetchImpl: async (_, options) => {
    ids.push(options.body.get('requestId'));
    throw new TypeError('Failed to fetch');
  } });
  const withFile = content => form({ kind: 'rfq', attachment: new File([content], 'brief.pdf', { type: 'application/pdf', lastModified: 1 }) });
  await assert.rejects(submit(withFile('first')), /could not connect/);
  await assert.rejects(submit(withFile('first')), /could not connect/);
  await assert.rejects(submit(withFile('other')), /could not connect/);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[1], ids[2]);
});

test('an empty unselected upload is omitted, while a named empty file remains for server validation', async () => {
  const files = [];
  const submit = createInquiryClient({ fetchImpl: async (_, options) => {
    files.push(options.body.get('attachment'));
    return json({ reference });
  } });
  await submit(form({ kind: 'rfq', attachment: new File([], '', { type: 'application/octet-stream' }) }));
  assert.equal(files[0], null);
  await submit(form({ kind: 'rfq', attachment: new File([], 'empty.pdf', { type: 'application/pdf' }) }));
  assert.equal(files[1].name, 'empty.pdf');
  assert.equal(files[1].size, 0);
});

test('non-JSON, invalid JSON, null and malformed references never produce success', async () => {
  for (const [response, message] of [
    [new Response('<html>Unavailable</html>', { headers: { 'content-type': 'text/html' } }), /temporarily unavailable/],
    [new Response('{broken', { headers: { 'content-type': 'application/json' } }), /could not confirm/],
    [json(null), /could not confirm/],
    [json({ reference: 'RECEIVED' }), /could not confirm/],
    [json({ reference: 'SAP-A12345678' }), /could not confirm/],
    [json({ reference: 'SAP-a123456789' }), /could not confirm/]
  ]) {
    const submit = createInquiryClient({ fetchImpl: async () => response });
    await assert.rejects(submit(form()), message);
  }
});

test('rejected responses expose the supplied validation error or a friendly fallback', async () => {
  for (const [response, message] of [
    [json({ error: 'Choose a future weekday.' }, 400), /Choose a future weekday/],
    [json({ error: 'Please try again later.' }, 429), /Please try again later/],
    [json({}, 500), /could not be submitted/],
    [json({ error: 'Internal upstream details' }, 503), /temporarily unavailable/]
  ]) {
    const submit = createInquiryClient({ fetchImpl: async () => response });
    await assert.rejects(submit(form()), message);
  }
});

test('a malformed success response preserves the retry ID until a valid acknowledgement', async () => {
  const ids = [];
  const submit = createInquiryClient({ fetchImpl: async (_, options) => {
    ids.push(options.body.get('requestId'));
    return json(ids.length === 1 ? {} : { reference });
  } });
  await assert.rejects(submit(form()), /could not confirm/);
  assert.equal(await submit(form()), reference);
  assert.equal(ids[0], ids[1]);
});

test('timed-out requests retain their ID for a safe retry', async () => {
  const ids = [];
  const submit = createInquiryClient({ timeoutMs: 5, fetchImpl: async (_, options) => {
    ids.push(options.body.get('requestId'));
    if (ids.length > 1) return json({ reference });
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  } });
  await assert.rejects(submit(form()), /could not confirm your request in time/);
  assert.equal(await submit(form()), reference);
  assert.equal(ids[0], ids[1]);
});

test('concurrent submissions send only one request and release the guard afterwards', async () => {
  let complete, started, calls = 0;
  const ready = new Promise(resolve => { started = resolve; });
  const submit = createInquiryClient({ fetchImpl: async () => {
    calls++;
    started();
    return new Promise(resolve => { complete = resolve; });
  } });
  const first = submit(form());
  await ready;
  await assert.rejects(submit(form()), /already being sent/);
  assert.equal(calls, 1);
  complete(json({ reference }));
  assert.equal(await first, reference);
  const second = submit(form());
  while (calls < 2) await new Promise(resolve => setImmediate(resolve));
  complete(json({ reference }));
  assert.equal(await second, reference);
  assert.equal(calls, 2);
});
