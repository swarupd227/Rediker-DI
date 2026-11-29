// Packs what Azure needs into one file to upload to Cloud Shell: the committed source (git archive of
// HEAD, so uncommitted edits never ship) plus .snapshot/ (the Rediker extract). Usage: npm run deploy:bundle
// The file holds student names: keep it out of e-mail and chat, upload it only to Cloud Shell, and
// delete it (and the Cloud Shell copy) after the seed has run.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const snapshot = join(root, '.snapshot');
if (!existsSync(join(snapshot, 'manifest.json'))) {
  console.error('No snapshot. Run npm run db:extract first (needs the VPN).');
  process.exit(1);
}
const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).trim();
if (dirty) console.warn('Note: uncommitted changes are NOT in the bundle; it is built from the last commit.\n');
const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const out = join(root, 'deploy', 'out');
mkdirSync(out, { recursive: true });
const staging = join(out, `rediker-di-${sha}`);
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
// The committed tree, then the snapshot beside it.
execFileSync('git', ['archive', '--format=tar', '-o', join(out, 'src.tar'), 'HEAD'], { cwd: root });
execFileSync('tar', ['-xf', join(out, 'src.tar'), '-C', staging]);
rmSync(join(out, 'src.tar'));
execFileSync('tar', ['-cf', join(out, 'snap.tar'), '.snapshot'], { cwd: root });
execFileSync('tar', ['-xf', join(out, 'snap.tar'), '-C', staging]);
rmSync(join(out, 'snap.tar'));
const file = join(out, `rediker-di-${sha}.tgz`);
execFileSync('tar', ['-czf', file, '-C', staging, '.'], { cwd: root });
rmSync(staging, { recursive: true, force: true });
console.log(`${file}  (${Math.round(statSync(file).size / 1024)} KB, commit ${sha})`);
console.log('Upload it to Cloud Shell (Manage files > Upload), then follow deploy/azure/README.md step 2.');
