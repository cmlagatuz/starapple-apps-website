const referencePattern = /^SAP-[A-Z0-9]{10}$/;
const unavailableMessage = 'Our contact service is temporarily unavailable. Please try again later.';

function normalizeFormData(formData) {
  const normalized = new FormData();
  for (const [name, value] of formData.entries()) {
    if (name === 'requestId') continue;
    if (name === 'attachment' && typeof value !== 'string' && value.size === 0 && !value.name) continue;
    normalized.append(name, value);
  }
  return normalized;
}

async function payloadFingerprint(formData, cryptoImpl) {
  const digest = async bytes => Array.from(new Uint8Array(await cryptoImpl.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
  const entries = [];
  for (const [name, value] of formData.entries()) {
    entries.push(typeof value === 'string'
      ? [name, 'text', value]
      : [name, 'file', value.name, value.type, value.size, await digest(await value.arrayBuffer())]);
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return digest(new TextEncoder().encode(JSON.stringify(entries)));
}

// Each form owns one client. Only a fingerprint and a request UUID are retained
// in memory; no form details are written to browser storage.
export function createInquiryClient({
  fetchImpl = (...args) => globalThis.fetch(...args),
  getConfig = () => globalThis.STARAPPLE_CONFIG || {},
  cryptoImpl = globalThis.crypto,
  timeoutMs = 30000
} = {}) {
  let previousFingerprint = '', requestId = '', pending = false;
  return async function submit(formData) {
    if (pending) throw new Error('Your request is already being sent. Please wait.');
    pending = true;
    let timer;
    try {
      const body = normalizeFormData(formData);
      const fingerprint = await payloadFingerprint(body, cryptoImpl);
      if (fingerprint !== previousFingerprint || !requestId) {
        requestId = cryptoImpl.randomUUID();
        previousFingerprint = fingerprint;
      }
      body.set('requestId', requestId);
      const config = getConfig();
      const headers = {};
      if (config.supabasePublishableKey) headers.apikey = config.supabasePublishableKey;
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), timeoutMs);
      const response = await fetchImpl(config.apiEndpoint || '/api/inquiries', {
        method: 'POST', body, headers, signal: controller.signal
      });
      const isJson = response.headers.get('content-type')?.includes('application/json');
      const payload = isJson ? await response.json().catch(() => null) : null;
      if ([404, 502, 503].includes(response.status) || !isJson) throw new Error(unavailableMessage);
      if (!response.ok) throw new Error(typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error : 'Your request could not be submitted. Please try again later.');
      if (!payload || typeof payload.reference !== 'string' || !referencePattern.test(payload.reference)) {
        throw new Error('We could not confirm your request. Please try again with the same details.');
      }
      previousFingerprint = ''; requestId = '';
      return payload.reference;
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('We could not confirm your request in time. Please try again with the same details.');
      if (err instanceof TypeError) throw new Error('We could not connect. Check your internet connection and try again.');
      throw err;
    } finally {
      clearTimeout(timer);
      pending = false;
    }
  };
}
