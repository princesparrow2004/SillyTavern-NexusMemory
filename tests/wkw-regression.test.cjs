const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');

function loadFunction(name, nextName, globals = {}) {
  const start = source.indexOf('function ' + name + '(');
  const end = source.indexOf('\nfunction ' + nextName + '(', start);
  assert.ok(start >= 0 && end > start, name + ' function boundaries exist');
  const code = source.slice(start, end);
  return vm.runInNewContext(code + '\n' + name + ';', globals);
}

test('WKW credits an explicit speaker and the directly addressed character', () => {
  const normalizeName = value => String(value || '').trim().toLowerCase();
  const canonicalizeWkwCharacterNames = names => [...new Set(names)];
  const infer = loadFunction('inferWkwDirectKnowledge', 'getWkwSourceRefsForItem', {
    normalizeName,
    canonicalizeWkwCharacterNames,
    Map,
    String,
    RegExp,
  });
  const result = infer(
    'Inés challenged Julian to say whether he is a liar and a fool.',
    'Narrator',
    ['Julian Cross', 'Inés', 'Hana Kumagai', 'Oskar Wennerholm']
  );
  assert.deepEqual(Array.from(result), ['Inés', 'Julian Cross']);
});

test('WKW does not promote old Known By/Unknown To labels into its character roster', () => {
  const start = source.indexOf('function getKnownChatCharacters(');
  const end = source.indexOf('\n// Tight active-scene window', start);
  const roster = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(roster, /getWkwChatData|knownBy|unknownTo|tiers\./);
});

test('WKW scene context preserves original message indices when blank messages are skipped', () => {
  assert.match(source, /\.map\(\(message, offset\) => \(\{ message, idx: sceneStart \+ offset \}\)\)/);
  assert.match(source, /\.filter\(\(\{ message \}\) => String\(message\?\.mes \|\| ''\)\.trim\(\)\)/);
  assert.match(source, /\.map\(\(\{ message, idx \}\) => \`\[#\$\{idx \+ 1\}\]/);
});

test('Unknown To is computed from the roster complement, not stale extracted unknownTo values', () => {
  const getUnknown = loadFunction('getWkwUnknownTo', 'buildWkwInjectionText', {
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: names => [...new Set(names)],
    dedupeNames: names => [...new Set((names || []).map(String))],
    Set,
    Map,
  });
  const result = getUnknown(
    { knownBy: ['Inés'], unknownTo: ['Lunmere Magic Academy'] },
    ['Inés', 'Julian Cross', 'Hana Kumagai']
  );
  assert.deepEqual(Array.from(result), ['Julian Cross', 'Hana Kumagai']);
});
