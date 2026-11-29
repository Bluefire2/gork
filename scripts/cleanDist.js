const fs = require('fs');
const path = require('path');

// tsc never deletes the output of a source file that was moved or removed, and a stale
// dist/foo.js wins over a new dist/foo/index.js when something requires './foo'. So every
// build starts from an empty dist/.
fs.rmSync(path.join(__dirname, '../dist'), { recursive: true, force: true });
