import {RequestError, readForm, validateSubmission, assertDateWindow} from './validation.js';

const ORIGINS = ['https://starappleapps.web.app', 'https://starappleapps.firebaseapp.com'];
const REFERENCE = /^SAP-[A-F0-9]{10}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function createHandler({repository, publishableKeys, hashEmail, allowedOrigins = ORIGINS, now = () => new Date(), log = (_code) => {}}) {
  const origins = new Set(allowedOrigins), keys = new Set(publishableKeys.filter(Boolean));
  return async request => {
    const origin = request.headers.get('origin');
    const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Vary': 'Origin'};
    if (origin && origins.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
    const reply = (status, body, extra = {}) => new Response(body === null ? null : JSON.stringify(body), {
      status, headers: {...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra}
    });
    if (!origin || !origins.has(origin)) return reply(403, {error: 'Please submit your request from the StarApple website.'});
    if (request.method === 'OPTIONS') return reply(204, null, {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'apikey, content-type, authorization, x-client-info',
      'Access-Control-Max-Age': '600'
    });
    if (request.method !== 'POST') return reply(405, {error: 'Method not allowed.'}, {Allow: 'POST, OPTIONS'});
    // A public project key binds the request to this project, not to a person's identity.
    // Admission quotas are enforced separately, atomically in PostgreSQL.
    if (!keys.size) return reply(503, {error: 'Our contact service is temporarily unavailable. Please try again later.'});
    if (!keys.has(request.headers.get('apikey'))) return reply(403, {error: 'Please reload the page before submitting your request.'});
    let reservation = null, uploadedPath = null, finalizationStarted = false;
    try {
      const submission = await validateSubmission(await readForm(request), now(), {checkDateWindow: false});
      const prepared = await repository.prepare(submission.requestId, submission.payloadHash, await hashEmail(submission.payload.email));
      if (prepared.result === 'conflict') return reply(409, {error: 'This request has changed. Please reload the page and submit it again.'});
      if (prepared.result === 'busy') return reply(409, {error: 'Your request is still being saved. Please wait a moment and try again with the same details.'}, {'Retry-After': '10'});
      if (prepared.result === 'limited') return reply(429, {error: 'We have received too many requests. Please try again later.'}, {'Retry-After': '3600'});
      if (!REFERENCE.test(prepared.reference || '')) throw new Error('INVALID_BACKEND_RESPONSE');
      if (prepared.result === 'replay') return reply(200, {reference: prepared.reference, status: 'received'});
      if (prepared.result !== 'reserved' || !UUID.test(prepared.lease_token || '')) throw new Error('INVALID_BACKEND_RESPONSE');
      reservation = {requestId: submission.requestId, leaseToken: prepared.lease_token};
      // A completed receipt remains replayable after the preferred date has passed.
      assertDateWindow(submission.payload, now());
      let attachment = null;
      if (submission.attachment) {
        uploadedPath = `${reservation.requestId}/${reservation.leaseToken}/brief.${submission.attachment.extension}`;
        await repository.upload(uploadedPath, submission.attachment.bytes, submission.attachment.metadata.contentType);
        attachment = {...submission.attachment.metadata, storagePath: uploadedPath};
      }
      finalizationStarted = true;
      const completed = await repository.complete(reservation.requestId, reservation.leaseToken, submission.payload, attachment);
      if (!['completed', 'replay'].includes(completed.result) || completed.reference !== prepared.reference) throw new Error('FINALIZATION_UNCONFIRMED');
      return reply(completed.result === 'replay' ? 200 : 201, {reference: completed.reference, status: 'received'});
    } catch (error) {
      // Never remove an object after an uncertain commit: the record may already refer to it.
      // Before finalization, this lease owns the upload and can safely release/retry it.
      if (reservation && !finalizationStarted) {
        if (uploadedPath) await repository.remove(uploadedPath).catch(() => {});
        await repository.release(reservation.requestId, reservation.leaseToken).catch(() => {});
      }
      if (error instanceof RequestError) return reply(error.status, {error: error.message});
      log('INQUIRY_UNAVAILABLE'); // No form fields, raw database errors, or credentials in logs.
      return reply(503, {error: 'We could not confirm your request. Please try again with the same details.'});
    }
  };
}
