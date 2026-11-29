const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Compiles into dist.tmp/ and swaps it in for dist/ only once tsc has succeeded.
//
// A fresh directory, because tsc never deletes the output of a source file that was moved or
// removed, and a stale dist/foo.js wins over a new dist/foo/index.js when something requires
// './foo'. A swap rather than emptying dist/ first, so a build that fails or is killed leaves
// the previous build in place for the running service to restart from.
const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const tmp = path.join(root, 'dist.tmp');
// Windows briefly refuses to delete or rename files that a scanner or editor has open
const remove = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

remove(tmp);
const tsc = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--outDir', tmp], {
  cwd: root,
  stdio: 'inherit',
});
if (tsc.status !== 0) {
  remove(tmp);
  console.error(tsc.error ?? `tsc ${tsc.signal ? `was killed by ${tsc.signal}` : `exited with ${tsc.status}`}; dist/ is unchanged`);
  process.exit(1);
}
remove(dist);
fs.renameSync(tmp, dist);
