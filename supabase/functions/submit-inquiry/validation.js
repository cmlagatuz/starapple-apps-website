export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_BODY_BYTES = MAX_FILE_BYTES + 128 * 1024;
export const SCOPES = new Set(['Custom App Development', 'Web Platforms', 'IT Consulting', 'Cloud Infrastructure', 'Something else / Not sure yet']);
export const BUDGETS = new Set(['Under $5,000', '$5,000–$15,000', '$15,000–$50,000', '$50,000+', "Let's discuss"]);
const TIMES = new Set(['09:00', '11:00', '14:00', '16:00']);
const FIELDS = new Set(['requestId', 'kind', 'name', 'email', 'company', 'brief', 'website', 'scope', 'budget', 'consent', 'meetingDate', 'meetingTime', 'timezone', 'attachment']);
const MIME_BY_EXT = Object.freeze({pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png'});
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export class RequestError extends Error {
  constructor(message, status = 400, code = 'INVALID_REQUEST') {
    super(message); this.name = 'RequestError'; this.status = status; this.code = code;
  }
}

export async function sha256(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
}

export async function emailBucket(email, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`starapple-inquiry-email/v1/${email}`));
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
}

// A hard streaming cap also applies when Content-Length is absent or inaccurate.
export async function readForm(request) {
  if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') || '')) {
    throw new RequestError('Please submit the form using this website.', 415, 'CONTENT_TYPE');
  }
  const declared = Number(request.headers.get('content-length'));
  if (declared > MAX_BODY_BYTES) throw new RequestError('The attachment must be 5 MB or less.', 413, 'BODY_TOO_LARGE');
  if (!request.body) throw new RequestError('The form is empty.');
  const reader = request.body.getReader(), chunks = [];
  let length = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new RequestError('The attachment must be 5 MB or less.', 413, 'BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return await new Response(bytes, {headers: {'Content-Type': request.headers.get('content-type')}}).formData();
  } catch { throw new RequestError('The form could not be read. Please reload and try again.'); }
}

function starts(bytes, signature) {
  return signature.every((value, index) => bytes[index] === value);
}

function isDocx(bytes) {
  if (!starts(bytes, [0x50, 0x4b, 0x03, 0x04])) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Read central-directory names, never decompress or execute uploaded content.
  let end = bytes.length - 22;
  const lower = Math.max(0, end - 65535);
  while (end >= lower && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < lower || view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0) return false;
  const entries = view.getUint16(end + 10, true), centralSize = view.getUint32(end + 12, true);
  let position = view.getUint32(end + 16, true);
  if (!entries || entries > 10000 || position + centralSize > end) return false;
  const centralEnd = position + centralSize, names = new Set(), decoder = new TextDecoder();
  for (let index = 0; index < entries; index++) {
    if (position + 46 > centralEnd || view.getUint32(position, true) !== 0x02014b50) return false;
    if (view.getUint16(position + 8, true) & 1) return false; // Encrypted archives cannot be inspected.
    const nameLength = view.getUint16(position + 28, true), extraLength = view.getUint16(position + 30, true), commentLength = view.getUint16(position + 32, true);
    const next = position + 46 + nameLength + extraLength + commentLength;
    if (next > centralEnd) return false;
    names.add(decoder.decode(bytes.subarray(position + 46, position + 46 + nameLength)));
    position = next;
  }
  return names.has('[Content_Types].xml') && names.has('word/document.xml');
}

async function validateAttachment(file, kind) {
  if (!file || (!file.name && file.size === 0)) return null;
  if (kind !== 'rfq') throw new RequestError('Attachments can only accompany proposal requests.');
  if (!file.name || file.name.length > 180 || /[\u0000-\u001f\u007f/\\]/.test(file.name)) throw new RequestError('Choose a file with a shorter, valid filename.');
  if (!file.size) throw new RequestError('The selected file is empty. Please choose another file.');
  if (file.size > MAX_FILE_BYTES) throw new RequestError('The attachment must be 5 MB or less.', 413, 'FILE_TOO_LARGE');
  const extension = file.name.split('.').at(-1).toLowerCase(), contentType = MIME_BY_EXT[extension];
  if (!contentType || (file.type && file.type !== 'application/octet-stream' && file.type !== contentType)) {
    throw new RequestError('Choose a PDF, DOC, DOCX, JPG, or PNG attachment.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const valid = extension === 'pdf' ? starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])
    : extension === 'png' ? starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10])
    : ['jpg', 'jpeg'].includes(extension) ? starts(bytes, [255, 216, 255])
    : extension === 'doc' ? starts(bytes, [208, 207, 17, 224, 161, 177, 26, 225])
    : bytes.length >= 22 && isDocx(bytes);
  if (!valid) throw new RequestError('The attachment does not match its file type. Please export it again.');
  return {bytes, extension, metadata: {originalFilename: file.name, contentType, size: bytes.length, sha256: await sha256(bytes)}};
}

export function assertDateWindow(payload, now = new Date()) {
  if (payload.kind !== 'meeting') return;
  const parts = new Intl.DateTimeFormat('en-US', {timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(now);
  const part = type => parts.find(value => value.type === type).value;
  const today = `${part('year')}-${part('month')}-${part('day')}`;
  const candidate = new Date(`${payload.meetingDate}T00:00:00Z`);
  if (payload.meetingDate <= today || candidate.getTime() > new Date(`${today}T00:00:00Z`).getTime() + 90 * 86400000) {
    throw new RequestError('Choose a future weekday within the next 90 days.');
  }
}

export async function validateSubmission(form, now = new Date(), {checkDateWindow = true} = {}) {
  const fields = Object.create(null);
  let file = null, count = 0;
  for (const [key, value] of form.entries()) {
    if (++count > FIELDS.size || !FIELDS.has(key) || Object.hasOwn(fields, key)) throw new RequestError('The form contains an unexpected or repeated field.');
    if (key === 'attachment') {
      // Multipart parsers may represent an untouched browser upload as an empty string.
      if (value === '') { fields[key] = true; continue; }
      if (typeof value === 'string') throw new RequestError('Choose a valid attachment.');
      file = value; fields[key] = true; continue;
    }
    if (typeof value !== 'string' || value.length > 10000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new RequestError('One or more form fields are invalid.');
    fields[key] = value.trim();
  }
  const get = key => fields[key] || '';
  if (get('website')) throw new RequestError('Your request could not be accepted. Please reload the form.', 400, 'BOT_FIELD');
  const requestId = get('requestId').toLowerCase(), kind = get('kind');
  if (!UUID.test(requestId)) throw new RequestError('Please reload the page before submitting your request.');
  if (!['meeting', 'rfq'].includes(kind)) throw new RequestError('Choose a meeting or proposal request.');
  const name = get('name'), email = get('email').toLowerCase(), company = get('company'), brief = get('brief');
  if (name.length < 2 || name.length > 100 || /[\r\n\t]/.test(name)) throw new RequestError('Enter a name between 2 and 100 characters.');
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RequestError('Enter a valid email address.');
  if (company.length > 120 || /[\r\n\t]/.test(company) || brief.length > (kind === 'meeting' ? 2000 : 5000)) throw new RequestError('One or more form fields are too long.');
  const payload = {kind, name, email, company, brief};
  if (kind === 'rfq') {
    if (!SCOPES.has(get('scope')) || !BUDGETS.has(get('budget')) || brief.length < 20) throw new RequestError('Complete the project type, budget, and a brief of at least 20 characters.');
    if (get('consent') !== 'on') throw new RequestError('Please agree to be contacted about your proposal request.');
    if (get('meetingDate') || get('meetingTime') || get('timezone')) throw new RequestError('Unexpected meeting details in the proposal request.');
    Object.assign(payload, {scope: get('scope'), budget: get('budget'), consent: 'on'});
  } else {
    const date = get('meetingDate'), time = get('meetingTime'), timezone = get('timezone');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !TIMES.has(time) || timezone !== 'Asia/Manila') throw new RequestError('Select a preferred date and time in Philippine Time.');
    const candidate = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(candidate.getTime()) || candidate.toISOString().slice(0, 10) !== date || [0, 6].includes(candidate.getUTCDay())) throw new RequestError('Choose a valid weekday for your meeting request.');
    if (get('scope') || get('budget') || get('consent')) throw new RequestError('Unexpected proposal details in the meeting request.');
    Object.assign(payload, {meetingDate: date, meetingTime: time, timezone});
  }
  if (checkDateWindow) assertDateWindow(payload, now);
  const attachment = await validateAttachment(file, kind);
  const payloadHash = await sha256(JSON.stringify({payload, attachment: attachment?.metadata || null}));
  return {requestId, payload, payloadHash, attachment};
}
