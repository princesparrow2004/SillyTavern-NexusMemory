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

test('WKW credits a character who introduces herself even under a narrator speaker', () => {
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
    'Inés Valdivieso introduced herself as the Crescent prefect.',
    'Narrator',
    ['Julian Cross', 'Inés Valdivieso', 'Seraphine Rothwell', 'Viktor Zarubin']
  );
  assert.deepEqual(Array.from(result), ['Inés Valdivieso']);
});

test('WKW credits the recipient of an explicit self-introduction', () => {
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
    'Inés Valdivieso introduced herself to Julian Cross as the Crescent prefect.',
    'Narrator',
    ['Julian Cross', 'Inés Valdivieso', 'Seraphine Rothwell']
  );
  assert.deepEqual(Array.from(result), ['Inés Valdivieso', 'Julian Cross']);
});

test('WKW roster excludes unrelated cards from the global character library', () => {
  const getRoster = loadFunction('getKnownChatCharacters', 'scanScenePresence', {
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: names => [...new Set(names)],
    isPlainObj: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    getActiveContext: () => ({
      name1: 'User',
      name2: 'Lunmere Magic Academy',
      character: { name: 'Lunmere Magic Academy' },
      characters: [{ name: 'Unrelated Saved Character' }, { name: 'Another Story NPC' }],
      groups: [],
    }),
    getActiveGroup: () => null,
    getChatMemory: () => ({ tiers: { wiki: [
      { name: 'Kaito Ogasawara', category: 'Entity', entityType: 'character' },
      { name: 'Lunmere Magic Academy', category: 'Location', entityType: 'location' },
      { name: 'The Silver Council', category: 'Faction', entityType: 'organization' },
    ] } }),
    getActiveChat: () => [
      { name: 'Lunmere Magic Academy', mes: 'The scene begins.' },
      { name: 'Inés', mes: 'Inés challenged Julian. Kaito Ogasawara watched.' },
    ],
    textContainsTerm: (text, term) => text.includes(term),
    Map,
    String,
  });
  assert.deepEqual(Array.from(getRoster()), ['Kaito Ogasawara', 'Inés']);
  const start = source.indexOf('function getKnownChatCharacters(');
  const end = source.indexOf('\n// Tight active-scene window', start);
  const roster = source.slice(start, end);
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


test('WKW strips non-person and card-title labels from legacy Known By records', () => {
  const start = source.indexOf('function getWkwChatData()');
  const end = source.indexOf('\nasync function saveWkwChatData', start);
  const block = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(block, /const characterRoster = getKnownChatCharacters\(\)/);
  assert.match(block, /const cleanKnownBy = dedupeNames\(kb\)\.filter\(validName\)/);
  assert.match(block, /unknownTo: characterRoster\.filter/);
});

test('WKW incremental extraction validates every assessment against the story roster and source batch', () => {
  const start = source.indexOf('async function runWkwExtraction');
  const end = source.indexOf('async function commitWkwItemsIncrementally', start);
  const block = source.slice(start, end);
  assert.match(block, /validateWkwV2Extraction\(it, batch, activeChat, allChars\)/);
  assert.match(block, /const epistemic = validated\.epistemic/);
  assert.doesNotMatch(block, /inferWkwDirectKnowledge\(sourceMessage/);
});


test('WKW full-chat roster only includes explicitly person-classified wiki names mentioned in this chat', () => {
  const start = source.indexOf('function getKnownChatCharacters(');
  const end = source.indexOf('\n// Tight active-scene window', start);
  const block = source.slice(start, end);
  assert.match(block, /const chatText = messages\.map/);
  assert.match(block, /mentionedInChat\(entry\.name\)/);
  assert.match(block, /personTypes\.has\(type\)/);
  assert.doesNotMatch(block, /category === 'relationship'/);
  assert.match(block, /normalizeName\(speaker\) !== activeCardName/);
});

test('WKW full-chat scan filters model names and deterministically credits speaker and addressee', () => {
  const normalizeName = value => String(value || '').trim().toLowerCase();
  const canonicalizeWkwCharacterNames = names => [...new Set(names)];
  const inferWkwDirectKnowledge = (text, speaker, roster) => {
    const found = [];
    if (roster.includes('Inés')) found.push('Inés');
    if (/warned Julian/i.test(text) && roster.includes('Julian Cross')) found.push('Julian Cross');
    return found;
  };
  const normalize = loadFunction('normalizeWkwKnowledgeForRoster', 'getWkwChatData', {
    normalizeName,
    canonicalizeWkwCharacterNames,
    inferWkwDirectKnowledge,
    Map,
    Set,
    Number,
    String,
    Array,
  });
  const activeChat = [{ name: 'Narrator', mes: 'Inés warned Julian that calling the Stone useless costs more than he knows.' }];
  const batch = [{ idx: 0 }];
  const result = normalize({
    knownBy: ['Julian Cross', 'Lunmere Magic Academy', 'Seraphine Rothwell Relationships'],
    unknownTo: ['Inés'],
    sourceMsgIdx: [1],
  }, batch, activeChat, ['Inés', 'Julian Cross', 'Seraphine Rothwell']);
  assert.deepEqual(Array.from(result.knownBy), ['Julian Cross', 'Inés']);
  assert.deepEqual(Array.from(result.unknownTo), ['Seraphine Rothwell']);
});

test('WKW full scan uses evidence-validated v2 assessments instead of model knownBy/unknownTo', () => {
  const start = source.indexOf('async function runWkwFullChatScan');
  const end = source.indexOf('\n// Incrementally merge newly staged WKW items', start);
  const block = source.slice(start, end);
  assert.match(block, /validateWkwV2Extraction\(it, currentBatch, activeChat, allChars\)/);
  assert.match(block, /epistemic: validated\.epistemic/);
  assert.doesNotMatch(block, /normalizeWkwKnowledgeForRoster\(it, currentBatch/);
});


test('WKW v2 marks legacy records unverified instead of fabricating evidence', () => {
  const start = source.indexOf('const WKW_EPISTEMIC_V2');
  const end = source.indexOf('\nfunction normalizeWkwItem(', start);
  assert.ok(start >= 0 && end > start);
  const code = source.slice(start, end);
  const helpers = vm.runInNewContext(code + '\n({ createWkwEpistemicState, normalizeWkwEpistemicState });', {
    isPlainObj: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    dedupeNames: values => [...new Set((values || []).map(String))],
    Set, Map, String, Number, Array,
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.normalizeWkwEpistemicState({ knownBy: ['Inés'] }))),
    { version: 2, migrationStatus: 'legacy_unverified', assessments: [], events: [] }
  );
  assert.equal(helpers.createWkwEpistemicState().migrationStatus, 'pending_v2_extraction');
});

test('WKW v2 distinguishes confirmed knowledge from insufficient evidence and proven ignorance', () => {
  const start = source.indexOf('const WKW_EPISTEMIC_V2');
  const end = source.indexOf('\nfunction normalizeWkwItem(', start);
  const helpers = vm.runInNewContext(source.slice(start, end) + '\nprojectWkwEpistemicAssessments;', {
    isPlainObj: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    dedupeNames: values => [...new Set((values || []).map(String))],
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: values => [...new Set(values || [])],
    Set, Map, String, Number, Array,
  });
  const result = helpers(
    { assessments: [
      { character: 'Inés Valdivieso', status: 'confirmed', confidence: 'high' },
      { character: 'Julian Cross', status: 'unknown', confidence: 'low' },
      { character: 'Hana Kumagai', status: 'confirmed_not_known', confidence: 'high' },
    ] },
    ['Inés Valdivieso', 'Julian Cross', 'Hana Kumagai', 'Seraphine Rothwell']
  );
  assert.deepEqual(Array.from(result.knownBy), ['Inés Valdivieso']);
  assert.deepEqual(Array.from(result.confirmedNotKnown), ['Hana Kumagai']);
  assert.deepEqual(Array.from(result.notEstablishedToKnow), [
    'Julian Cross', 'Hana Kumagai', 'Seraphine Rothwell'
  ]);
});

test('WKW v2 preserves conflicting assessments as disputed', () => {
  const start = source.indexOf('const WKW_EPISTEMIC_V2');
  const end = source.indexOf('\nfunction normalizeWkwItem(', start);
  const project = vm.runInNewContext(source.slice(start, end) + '\nprojectWkwEpistemicAssessments;', {
    isPlainObj: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    dedupeNames: values => [...new Set((values || []).map(String))],
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: values => [...new Set(values || [])],
    Set, Map, String, Number, Array,
  });
  const result = project({ assessments: [
    { character: 'Julian Cross', status: 'confirmed', confidence: 'high' },
    { character: 'Julian Cross', status: 'confirmed_not_known', confidence: 'high' },
  ] }, ['Julian Cross']);
  assert.deepEqual(Array.from(result.knownBy), []);
  assert.deepEqual(Array.from(result.confirmedNotKnown), []);
  assert.equal(result.assessments.get('julian cross').status, 'disputed');
});


test('WKW v2 merges independent evidence and keeps conflicting assessments disputed', () => {
  const start = source.indexOf('const WKW_EPISTEMIC_V2');
  const end = source.indexOf('\nfunction normalizeWkwItem(', start);
  const helpers = vm.runInNewContext(source.slice(start, end) + '\nmergeWkwEpistemicStates;', {
    isPlainObj: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    dedupeNames: values => [...new Set((values || []).map(String))],
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: values => [...new Set(values || [])],
    deepClone: value => JSON.parse(JSON.stringify(value)),
    Set, Map, String, Number, Array,
  });
  const merged = helpers(
    { version: 2, migrationStatus: 'active', events: [
      { id: 'event-a', type: 'disclosure', sourceMsgRefs: ['ref-a'], recipients: ['Julian Cross'] }
    ], assessments: [
      { character: 'Julian Cross', status: 'confirmed', confidence: 'high', evidence: [{ eventId: 'event-a', sourceMsgRefs: ['ref-a'], mode: 'direct_disclosure' }] }
    ] },
    { version: 2, migrationStatus: 'active', events: [
      { id: 'event-b', type: 'reading', sourceMsgRefs: ['ref-b'], recipients: ['Julian Cross'] }
    ], assessments: [
      { character: 'Julian Cross', status: 'confirmed_not_known', confidence: 'high', evidence: [{ eventId: 'event-b', sourceMsgRefs: ['ref-b'], mode: 'read' }] }
    ] }
  );
  assert.deepEqual(Array.from(merged.events, event => event.id), ['event-a', 'event-b']);
  assert.equal(merged.assessments[0].status, 'disputed');
  assert.equal(merged.assessments[0].evidence.length, 2);
});


test('WKW v2 extraction prompt requests event evidence instead of legacy knownBy complements', () => {
  const start = source.indexOf('function buildWkwV2ExtractionPrompt(');
  const end = source.indexOf('\nfunction validateWkwV2Extraction(', start);
  assert.ok(start >= 0 && end > start);
  const promptCode = source.slice(start, end);
  assert.match(promptCode, /Do not output knownBy\/unknownTo lists/);
  assert.match(promptCode, /speaker identity/);
  assert.match(promptCode, /sourceMsgIdx/);
  assert.match(promptCode, /confirmed_not_known/);
});

test('WKW v2 validator rejects assessments without in-batch source evidence', () => {
  const start = source.indexOf('function validateWkwV2Extraction(');
  const end = source.indexOf('\nfunction normalizeWkwKnowledgeForRoster(', start);
  assert.ok(start >= 0 && end > start);
  const validator = source.slice(start, end);
  assert.match(validator, /batch\.some\(m => m\.idx \+ 1 === n\)/);
  assert.match(validator, /status === 'confirmed' && !evidence\.length \? 'unknown'/);
  assert.match(validator, /events\.some\(event => event\.id === eventId\)/);
});

test('both WKW scan paths use the evidence-led v2 extraction contract', () => {
  const incrementalStart = source.indexOf('async function runWkwExtraction');
  const fullStart = source.indexOf('async function runWkwFullChatScan');
  const incremental = source.slice(incrementalStart, fullStart);
  const full = source.slice(fullStart, source.indexOf('\n// Incrementally merge newly staged WKW items', fullStart));
  assert.match(incremental, /buildWkwV2ExtractionPrompt\(/);
  assert.match(incremental, /validateWkwV2Extraction\(/);
  assert.match(full, /buildWkwV2ExtractionPrompt\(/);
  assert.match(full, /validateWkwV2Extraction\(/);
  assert.doesNotMatch(incremental, /inferWkwDirectKnowledge\(sourceMessage/);
});
