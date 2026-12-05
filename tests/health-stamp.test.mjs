// build.sh must stamp the release VERSION into the payload (read by health.php).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('build.sh stamps VERSION into the payload only', () => {
  const dist = mkdtempSync(join(tmpdir(), 'vitals-stamp-'));
  try {
    execFileSync('bash', ['build/build.sh', '2099.01.02-stamp'], {
      cwd: ROOT, stdio: 'pipe',
      env: { ...process.env, VITALS_DIST_DIR: dist, VITALS_SKIP_TRACKED_PLG: '1' },
    });
    const txz = readdirSync(dist).find((f) => f.endsWith('.txz'));
    assert.ok(txz, 'txz built');
    const out = execFileSync('tar', ['-xJOf', join(dist, txz), 'usr/local/emhttp/plugins/unraid-vitals/VERSION'], { encoding: 'utf8' });
    assert.equal(out.trim(), '2099.01.02-stamp');
    assert.throws(() => execFileSync('test', ['-e', join(ROOT, 'src/usr/local/emhttp/plugins/unraid-vitals/VERSION')]), 'source tree stays unstamped');
  } finally { rmSync(dist, { recursive: true, force: true }); }
});
