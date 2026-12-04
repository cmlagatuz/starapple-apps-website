import assert from 'node:assert/strict';
import test from 'node:test';
import { deliverMeetingMail, meetingLink } from '../backend/index.mjs';

test('receipt and confirmation use the exact request reference and a distinct delivery key', async () => {
  process.env.BOOKING_MAIL_FROM = 'noreply@example.invalid';
  process.env.RESEND_API_KEY = 'test-only';
  const common = { id:'test-id', reference:'SAP-0123456789', day:'2026-12-07', time:'09:00', recipient:'visitor@example.invalid' };
  const link = 'https://meet.google.com/abc-defg-hij';
  const jobs = [{ ...common, event:'received' }, { ...common, event:'confirmed', link }];
  const messages = [], finished = [];
  const db = async (sql, params) => {
    if (sql.includes('claim_mail')) return jobs.shift() || {};
    finished.push(params);
  };
  const provider = async (_, request) => {
    messages.push({ ...JSON.parse(request.body), key:request.headers['Idempotency-Key'] });
    return { ok:true };
  };
  await deliverMeetingMail(db, provider);
  assert.deepEqual(finished, [['test-id','received'], ['test-id','confirmed']]);
  for (const message of messages) {
    assert.equal(message.subject, common.reference);
    assert.deepEqual(message.to, [common.recipient]);
    assert.equal(message.from, 'StarApple Apps LLC <noreply@example.invalid>');
  }
  assert.match(messages[0].text, /received your appointment request/);
  assert.ok(messages[1].text.includes(link));
  assert.notEqual(messages[0].key, messages[1].key);
  await assert.rejects(deliverMeetingMail(async sql => {
    assert.ok(sql.includes('claim_mail'));
    return { ...common, event:'received' };
  }, async () => ({ ok:false })), /pending/);
});

test('founder confirmation requires a Zoom or Google Meet joining URL', () => {
  for (const url of ['https://us02web.zoom.us/j/123456789?pwd=sample','https://meet.google.com/abc-defg-hij']) {
    assert.equal(meetingLink(url), url);
  }
  for (const url of ['', 'http://zoom.us/j/123456789','https://meet.google.com.example.org/abc-defg-hij']) {
    assert.throws(() => meetingLink(url));
  }
});
