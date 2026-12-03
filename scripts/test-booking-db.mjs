import {readFile, readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

// Explicit opt-in prevents accidental execution of test role/storage shims on a
// connected project. CI uses a disposable PostgreSQL 17 service, never Supabase.
if (process.env.STARAPPLE_DISPOSABLE_DATABASE !== '1') {
  throw new Error('Use only a disposable test database; set STARAPPLE_DISPOSABLE_DATABASE=1.');
}
const files = ['tests/fixtures/supabase-booking-bootstrap.sql'];
for (const file of (await readdir('supabase/migrations')).filter(n => n.endsWith('.sql')).sort()) files.push(path.join('supabase/migrations', file));
for (const file of (await readdir('supabase/tests')).filter(n => n.endsWith('.sql')).sort()) files.push(path.join('supabase/tests', file));

if (process.env.STARAPPLE_PGLITE_MODULE) {
  const {PGlite} = await import(process.env.STARAPPLE_PGLITE_MODULE);
  const db = new PGlite();
  try {
    console.log((await db.query('select version()')).rows[0].version);
    for (const file of files) {
      await db.exec(await readFile(file, 'utf8'));
      console.log(`Passed: ${file}`);
    }
  } finally { await db.close(); }
} else {
  const host = process.env.PGHOST;
  if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error('Test database must run on localhost.');
  if (process.env.PGHOSTADDR && !['127.0.0.1', '::1'].includes(process.env.PGHOSTADDR)) throw new Error('PGHOSTADDR must not redirect tests to a remote database.');
  const connectionEnv = {...process.env};
  delete connectionEnv.PGHOSTADDR;
  delete connectionEnv.PGSERVICE;
  delete connectionEnv.PGSERVICEFILE;
  for (const file of files) {
    execFileSync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-h', host, '-U', 'postgres', '-d', 'postgres', '-f', file], {stdio: 'inherit', env: connectionEnv});
  }
}
console.log('Booking database permissions and request lifecycle passed.');
