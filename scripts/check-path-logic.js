'use strict';

// Self-check for isInside(), the path-containment test that decides whether the
// active folder sits under a folder being deleted. A bare startsWith() used to
// match C:\abc against C:\ab, which cleared the wrong view state. Run with
// `node scripts/check-path-logic.js` — it pulls the function straight out of
// index.html, so it fails if the real implementation regresses.
//
// ponytail: one assert block, no framework. index.html is a single file with an
// IIFE, so extraction by source is the only way to reach the function.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const match = html.match(/\n(  function isInside\(child, parent\) \{[\s\S]*?\n  \})\n/);
assert.ok(match, 'isInside() not found in index.html — did it get renamed?');

// eslint-disable-next-line no-new-func
const isInside = new Function(match[1] + '\nreturn isInside;')();

// The bug this exists for.
assert.strictEqual(isInside('C:\\abc', 'C:\\ab'), false, 'sibling prefix must not match');
assert.strictEqual(isInside('C:\\ab\\c', 'C:\\ab'), true, 'real child must match');

// Same folder counts as inside — deleting a folder clears a grid loaded from it.
assert.strictEqual(isInside('C:\\ab', 'C:\\ab'), true);

// Trailing separators and mixed separators are the same path.
assert.strictEqual(isInside('C:\\ab\\c', 'C:\\ab\\'), true);
assert.strictEqual(isInside('C:/ab/c', 'C:\\ab'), true);
assert.strictEqual(isInside('C:\\ab\\c\\d.png', 'C:\\ab'), true, 'grandchild file must match');

// Nothing is inside a missing parent (activeFolder is null on the drop zone).
assert.strictEqual(isInside('C:\\ab\\c', null), false);
assert.strictEqual(isInside(null, 'C:\\ab'), false);

// Not a parent at all.
assert.strictEqual(isInside('C:\\x', 'C:\\ab'), false);
assert.strictEqual(isInside('C:\\ab', 'C:\\ab\\c'), false, 'parent is not inside its child');

console.log('path logic ok');
