const BUCKET = 'starapple-inquiry-files';

export function createRepository({url, secretKey, fetchImpl = fetch}) {
  if (!url || !secretKey) throw new Error('BACKEND_NOT_CONFIGURED');
  const base = new URL(url);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', 'kong'].includes(base.hostname))) throw new Error('INVALID_BACKEND_URL');
  const auth = {apikey: secretKey};
  if (!secretKey.startsWith('sb_secret_')) auth.Authorization = `Bearer ${secretKey}`;
  const call = async (path, options = {}) => {
    const response = await fetchImpl(new URL(path, base), {
      ...options, headers: {...auth, ...options.headers}, signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error('BACKEND_REQUEST_FAILED');
    if (response.status === 204) return null;
    return await response.json();
  };
  const rpc = (name, body) => call(`/rest/v1/rpc/${name}`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  });
  const pathFor = objectPath => `/storage/v1/object/${BUCKET}/${objectPath.split('/').map(encodeURIComponent).join('/')}`;
  return {
    prepare: (requestId, payloadHash, emailHash) => rpc('starapple_prepare_inquiry', {p_request_id: requestId, p_payload_hash: payloadHash, p_email_hash: emailHash}),
    complete: (requestId, leaseToken, payload, attachment) => rpc('starapple_complete_inquiry', {p_request_id: requestId, p_lease_token: leaseToken, p_payload: payload, p_attachment: attachment}),
    release: (requestId, leaseToken) => rpc('starapple_release_inquiry', {p_request_id: requestId, p_lease_token: leaseToken}),
    upload: (path, bytes, contentType) => call(pathFor(path), {method: 'POST', headers: {'Content-Type': contentType, 'Cache-Control': 'private, no-store', 'x-upsert': 'false'}, body: bytes}),
    remove: path => call(`/storage/v1/object/${BUCKET}`, {method: 'DELETE', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({prefixes: [path]})})
  };
}
