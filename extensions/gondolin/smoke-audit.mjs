// Host-only fresh-image check. No project mount, credentials, or guest network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VM, createHttpHooks } from '@earendil-works/gondolin';

const imagePath = process.argv[2] || 'pi-dev:latest';
const { httpHooks } = createHttpHooks({ allowedHosts: [], isIpAllowed: () => false });
const vm = await VM.create({ sandbox: { imagePath }, httpHooks, allowWebSockets: false });
const signal = AbortSignal.timeout(60000);
try {
  // Disable the link as well as host-side HTTP egress. Failure is a failed test.
  const offline = await vm.exec(['/bin/sh', '-c', 'ip link set eth0 down'], { signal });
  assert.equal(offline.exitCode, 0, 'could not disable guest network');
  const pnpm = await vm.exec(['/bin/sh', '-c', 'pnpm --version'], { signal });
  assert.equal(pnpm.exitCode, 0, `pnpm failed offline: ${pnpm.stdout}${pnpm.stderr}`);
  assert.match(pnpm.stdout.trim(), /^\d+\.\d+\.\d+$/);
  const version = await vm.exec(['/usr/local/bin/lizard', '--version'], { signal });
  assert.equal(version.exitCode, 0);
  assert.match(version.stdout, /1\.17\.31/);
  const worker = readFileSync(new URL('../audit/runner.py', import.meta.url), 'utf8');
  const fixture = await vm.exec(['/usr/bin/python3', '-I', '-c', `
from pathlib import Path
root = Path('/tmp/audit-smoke')
root.mkdir()
(root/'sample.ts').write_text('function many(a,b,c,d,e,f) { return a; }')
(root/'sample.py').write_text('def many(a,b,c,d,e,f):\\n    return a\\n')
`], { signal });
  assert.equal(fixture.exitCode, 0);
  const request = Buffer.from(JSON.stringify({ operation: 'scan', scope: 'full', cwd: '/tmp/audit-smoke' })).toString('base64');
  const result = await vm.exec(['/usr/bin/python3', '-I', '-c', worker, request], { signal });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const report = result.json();
  assert.equal(report.status, 'complete');
  assert.equal(report.analyzer.lizard, '1.17.31');
  assert.equal(report.counts.analyzed, 2);
  assert.deepEqual(report.functions.map(f => f.parameters), [6, 6]);
  console.log(`Offline audit smoke passed: ${imagePath} · Python + TypeScript`);
} finally { await vm.close(); }
