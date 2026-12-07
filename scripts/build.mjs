import { rm, mkdir, cp, readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const out = path.join(root, 'dist');
await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, 'assets'), { recursive: true });
await cp(path.join(root, 'public'), out, { recursive: true });
const files = await readdir(path.join(root, 'src'));
for (const file of files) {
  if (!/\.(js|css)$/.test(file)) throw new Error(`Unexpected source file: ${file}`);
  await cp(path.join(root, 'src', file), path.join(out, 'assets', file));
}
let html = await readFile(path.join(root, 'index.html'), 'utf8');
html = html.replaceAll('/src/', '/assets/');
await writeFile(path.join(out, 'index.html'), html);
await build({
  stdin: { contents: "export { createAuthClient } from '@neondatabase/auth';", resolveDir: root },
  bundle: true, format: 'esm', platform: 'browser', minify: true,
  outfile: path.join(out, 'assets/founder-auth.js')
});
await build({
  entryPoints: ['systems/Workspace.jsx'], bundle: true, format: 'esm', platform: 'browser',
  jsx: 'automatic', minify: true, outfile: path.join(out, 'assets/founder-systems.js')
});
console.log('Built static site to dist/');
