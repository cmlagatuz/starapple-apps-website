import {createHandler} from './handler.js';
import {createRepository} from './repository.js';
import {emailBucket} from './validation.js';

function namedKeys(name: string): Record<string, string> {
  try { return JSON.parse(Deno.env.get(name) || '{}'); }
  catch { return {}; }
}

const publishableKeys = Object.values(namedKeys('SUPABASE_PUBLISHABLE_KEYS'));
for (const name of ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY']) {
  const key = Deno.env.get(name);
  if (key) publishableKeys.push(key);
}
const secretKey = namedKeys('SUPABASE_SECRET_KEYS').default
  || Deno.env.get('SUPABASE_SECRET_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const url = Deno.env.get('SUPABASE_URL');

// Managed Supabase supplies the server credentials; none are bundled into the site.
const handler = url && secretKey ? createHandler({
  repository: createRepository({url, secretKey}),
  publishableKeys,
  hashEmail: (email: string) => emailBucket(email, secretKey),
  log: (code: string) => console.error(code)
}) : () => Response.json({error: 'Our contact service is temporarily unavailable.'}, {status: 503, headers: {'Cache-Control': 'no-store'}});

Deno.serve(handler);
