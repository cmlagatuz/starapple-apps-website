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
    if (sql.includes('claim_quotation_mail')) return {};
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
    assert.equal(message.reply_to, 'info@starappleapps.com');
    assert.equal(message.subject, common.reference);
    assert.match(message.html, /https:\/\/starappleapps\.com\/founders\/starapple-apps\.png/);
    assert.ok(message.html.includes('Philippine time (UTC+8)'));
    assert.ok(message.html.includes(common.reference));
    assert.deepEqual(message.to, [common.recipient]);
    assert.equal(message.from, 'StarApple Apps LLC <noreply@example.invalid>');
  }
  assert.match(messages[0].text, /received your appointment request/);
  assert.ok(messages[1].text.includes(link));
  assert.ok(messages[1].html.includes('href="'+link+'"'));
  assert.ok(!messages[0].html.includes('Join meeting'));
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

test('a quotation goes to the company inbox and replies go to the requester', async () => {
  process.env.BOOKING_MAIL_FROM = 'noreply@example.invalid';
  process.env.RESEND_API_KEY = 'test-only';
  let finished = false;
  const db = async (sql) => {
    if (sql.includes('claim_mail') || finished) return {};
    if (sql.includes('claim_quotation_mail')) return {
      id: 'quote-id', reference: 'SAP-EXAMPLE', event: 'quotation', recipient: 'client@example.invalid'
    };
    assert.ok(sql.includes('finish_quotation_mail'));
    finished = true;
  };
  await deliverMeetingMail(db, async (_, req) => {
    const message = JSON.parse(req.body);
    assert.deepEqual(message.to, ['info@starappleapps.com']);
    assert.equal(message.reply_to, 'client@example.invalid');
    assert.match(message.text, /SAP-EXAMPLE/);
    assert.ok(message.html.includes('Review quotation request'));
    return {ok:true};
  });
  assert.ok(finished);
});


test('company email layout is shared and safely renders correspondence and event-specific content', async () => {
  const {renderCorrespondence, renderNotification} = await import('../backend/email.mjs');
  const meeting = {day:'2026-12-10',time:'09:00',reference:'SAP-1234567890'};
  const messages = [
    renderCorrespondence('Q&A','<sample>'),
    renderNotification({...meeting,event:'received'}),
    renderNotification({...meeting,event:'confirmed',link:'https://meet.google.com/abc-defg-hij'}),
    renderNotification({...meeting,event:'quotation'})
  ];
  for (const {html,text} of messages) {
    assert.equal(html.match(/founders\/starapple-apps\.png/g).length, 2);
    assert.ok(html.includes('href="mailto:info@starappleapps.com"'));
    for (const value of ['PROUDLY ROOTED IN THE PHILIPPINES','/#privacy','/#terms','CRAFTED WITH PURPOSE']) {
      assert.ok(html.includes(value));
      assert.ok(text.includes(value));
    }
  }
  assert.match(messages[0].html,/Q&amp;A/);
  assert.match(messages[0].html,/&lt;sample&gt;/);
  assert.ok(messages[3].text.includes('Reply to contact the requester.'));
});
