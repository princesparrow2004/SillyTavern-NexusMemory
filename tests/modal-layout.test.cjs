const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');

test('all Nexus Memory modals use one centered, viewport-safe overlay rule', () => {
  const overlayRules = css.match(/\.nm-modal-overlay\s*\{/g) || [];
  assert.equal(overlayRules.length, 1, 'there must be exactly one .nm-modal-overlay rule');

  const overlayStart = css.indexOf('.nm-modal-overlay {');
  const overlayEnd = css.indexOf('\n}', overlayStart) + 2;
  const overlay = css.slice(overlayStart, overlayEnd);
  assert.match(overlay, /align-items:\s*center\s*;/);
  assert.match(overlay, /justify-content:\s*center\s*;/);
  assert.match(overlay, /padding:\s*12px\s+8px\s*;/);
  assert.doesNotMatch(overlay, /flex-start/);

  const modalStart = css.indexOf('.nm-modal-box {');
  const modalEnd = css.indexOf('\n}', modalStart) + 2;
  assert.match(css.slice(modalStart, modalEnd), /max-height:\s*calc\(100dvh\s*-\s*24px\)\s*;/);

  const bodyStart = css.indexOf('.nm-modal-body {');
  const bodyEnd = css.indexOf('\n}', bodyStart) + 2;
  assert.match(css.slice(bodyStart, bodyEnd), /overflow-y:\s*auto\s*;/);
  assert.match(css.slice(bodyStart, bodyEnd), /min-height:\s*0\s*;/);

  for (const selector of ['.nm-modal-header {', '.nm-modal-footer {']) {
    const start = css.indexOf(selector);
    const end = css.indexOf('\n}', start) + 2;
    assert.match(css.slice(start, end), /flex-shrink:\s*0\s*;/, selector + ' must remain visible while the body scrolls');
  }
});
