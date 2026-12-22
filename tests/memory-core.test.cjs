// Behavioural tests for NexusMemory's pure core logic: model-output parsing,
// reconcile decisions, evidence confidence, token budgeting and small helpers.
//
// index.js is a browser ES module that imports SillyTavern internals, so it cannot be
// require()d. Like the other tests in this folder, these tests slice the needed
// function source out of index.js and evaluate it in an isolated vm context.
// Only pure functions are loaded; nothing here touches the DOM or SillyTavern.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

// Top-level declarations start at column 0, so the next one marks the end of this one.
const NEXT_TOP_LEVEL = /\n(?=(?:async )?function |const |let |var |\/\/ ={5}|globalThis\.)/;

function grabFunction(name) {
  const match = new RegExp('(^|\\n)(async )?function ' + name + '\\(').exec(source);
  assert.ok(match, 'function exists in index.js: ' + name);
  const start = match.index + (match[1] ? 1 : 0);
  const rest = source.slice(start);
  const end = rest.slice(1).search(NEXT_TOP_LEVEL);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function grabConst(name) {
  const start = source.indexOf('const ' + name + ' = ');
  assert.ok(start >= 0, 'const exists in index.js: ' + name);
  const rest = source.slice(start);
  const end = rest.search(/\};\s*\n/);
  assert.ok(end > 0, 'const block ends: ' + name);
  return rest.slice(0, end + 2);
}

const CONSTS = ['RECONCILE_OPS', 'CONFIDENCE', 'FACT_KEY_ALIASES'];
const FUNCTIONS = [
  'applyLorebookKnowledgeRestriction', 'estimateTokens', 'escapeHtml', 'escapeRegex', 'textContainsTerm', 'tokenizeWords', 'jaccardSim',
  'isPlainObj', 'normalizeName', 'dedupeNames', 'separateKnownUnknown', 'normalizeImportedName', 'inferImportedSecretKnownBy',
  'dedupeFactPairs', 'extractFactPairs', 'normalizeFactKey', 'normalizeFactValue', 'hydrateLegacyFactMetadata', 'factValuesConflict', 'reconcileFactPairsConflict',
  'isWordCharAt', 'findAvatarMatchesInText', 'normalizeStringArray', 'emptyParsedResult', 'salvageJsonBalanced', 'salvageJsonArrayByKey',
  'salvageJsonObjectByKey', 'parseTagFallbackBlocks', 'parseStructuredMemoryOutput',
  'statementTypeScore', 'speakerReliabilityScore', 'computeEvidenceConfidence',
  'normalizeStatementType', 'isGenuineStateProgression', 'classifyReconcileOperation',
  'entryMatchKey', 'getEntryText', 'budgetListToText', 'injectionEntryActivity', 'injectionKeywordHits', 'createInjectionKeywordMatcher', 'sortInjectionEntries', 'budgetListToTextByCategory',
];

const code = [
  ...CONSTS.map(grabConst),
  'const ICA_WORD_CHAR_RE = /[\\p{L}\\p{N}_]/u;',
  ...FUNCTIONS.map(grabFunction),
  '({ ' + [...CONSTS, ...FUNCTIONS].join(', ') + ' })',
].join('\n');

const core = vm.runInNewContext(code, { Set, Map, Math, JSON, String, Array, Object, RegExp, Boolean, Number, Date });
const { RECONCILE_OPS: OPS, CONFIDENCE: CONF } = core;

// ---------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------

test('estimateTokens uses ~3.8 chars per token and handles empty input', () => {
  assert.equal(core.estimateTokens(''), 0);
  assert.equal(core.estimateTokens(null), 0);
  assert.equal(core.estimateTokens('abcd'), 2);
  assert.equal(core.estimateTokens('x'.repeat(38)), 10);
});

test('escapeHtml escapes every HTML-significant character and tolerates null', () => {
  assert.equal(core.escapeHtml('<b>"x" & \'y\'</b>'), '&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;');
  assert.equal(core.escapeHtml(null), '');
  assert.equal(core.escapeHtml(undefined), '');
  assert.equal(core.escapeHtml(42), '42');
});

test('textContainsTerm uses Unicode-aware whole-word boundaries', () => {
  assert.equal(core.textContainsTerm('the hall is open', 'hall'), true);
  assert.equal(core.textContainsTerm('the hallway is open', 'hall'), false);
  assert.equal(core.textContainsTerm('lunar hall', 'lunar hall'), true);
  assert.equal(core.textContainsTerm('', 'hall'), false);
  assert.equal(core.textContainsTerm('the hall', ''), false);
  assert.equal(core.textContainsTerm('Inés spoke first', 'In'), false);
  assert.equal(core.textContainsTerm('Anaïs arrived', 'Ana'), false);
  assert.equal(core.textContainsTerm('Inés spoke first', 'Inés'), true);
  assert.equal(core.textContainsTerm('Ines spoke first', 'Ines'), true);
  assert.equal(core.textContainsTerm('In spoke in the hall', 'In'), true);
});

test('textContainsTerm preserves accents and rejects ASCII fragments', () => {
  assert.equal(core.textContainsTerm('inés spoke first', 'inés'), true);
  assert.equal(core.textContainsTerm('ines spoke first', 'inés'), false);
  assert.equal(core.textContainsTerm('Inés spoke first', 'Ines'), false);
  assert.equal(core.textContainsTerm('Anaïs arrived', 'Anaïs'), true);
});

test('tokenizeWords retains accented letters inside each word', () => {
  assert.deepEqual(Array.from(core.tokenizeWords('Inés Anaïs Ines Ana')), ['inés', 'anaïs', 'ines', 'ana']);
});

test('ICA avatar matcher uses Unicode-aware name boundaries', () => {
  const matchers = [
    { lowerText: 'in', text: 'In', priority: 1 },
    { lowerText: 'ana', text: 'Ana', priority: 1 },
    { lowerText: 'inés', text: 'Inés', priority: 2 },
    { lowerText: 'anaïs', text: 'Anaïs', priority: 2 },
  ];
  assert.deepEqual(Array.from(core.findAvatarMatchesInText('Inés and Anaïs arrived.', matchers), x => x.matcher.text), ['Inés', 'Anaïs']);
  assert.deepEqual(Array.from(core.findAvatarMatchesInText('In and Ana spoke.', matchers), x => x.matcher.text), ['In', 'Ana']);
  assert.equal(core.isWordCharAt('é', 0), true);
});

test('WKW mention matcher uses Unicode letter and number boundaries', () => {
  assert.ok(source.includes(String.raw`new RegExp('(^|[^\\p{L}\\p{N}_])' + escapeRegex(variant) + '(?=$|[^\\p{L}\\p{N}_])', 'giu')`));
});

test('jaccardSim scores identical, disjoint and partially overlapping text', () => {
  assert.equal(core.jaccardSim('the red fox', 'the red fox'), 1);
  assert.equal(core.jaccardSim('', ''), 1);
  assert.equal(core.jaccardSim('the red fox', ''), 0);
  assert.equal(core.jaccardSim('the red fox', 'the red dog'), 0.5);
  assert.equal(core.jaccardSim('alpha beta', 'gamma delta'), 0);
});

test('dedupeNames is case-insensitive, trims, drops blanks and keeps first spelling', () => {
  assert.deepEqual(Array.from(core.dedupeNames(['Hana', ' hana ', 'Ama', '', null])), ['Hana', 'Ama']);
});

test('secret subject and owner are not inferred as people who know the secret', () => {
  const known = core.inferImportedSecretKnownBy({
    ownerCharacter: 'Julian Cross',
    subjectName: 'Julian Cross',
    character: 'Julian Cross',
  }, 'Julian has a hidden past.');
  assert.deepEqual(Array.from(known), []);
});

test('explicit knownBy metadata is retained without adding the secret owner', () => {
  const known = core.inferImportedSecretKnownBy({
    ownerCharacter: 'Julian Cross',
    knownBy: ['Seraphine Rothwell', 'Viktor Zarubin'],
  }, 'A hidden fact about Julian.');
  assert.deepEqual(Array.from(known), ['Seraphine Rothwell', 'Viktor Zarubin']);
});

test('textual disclosure evidence can identify who knows a secret', () => {
  const known = core.inferImportedSecretKnownBy({
    ownerCharacter: 'Julian Cross',
  }, 'This secret is known by Seraphine Rothwell and Viktor Zarubin.');
  assert.deepEqual(Array.from(known), ['Seraphine Rothwell', 'Viktor Zarubin']);
});

test('separateKnownUnknown never lists the same person as both known and unknown', () => {
  const out = core.separateKnownUnknown(['Hana', 'Ama'], ['hana', 'Qiu']);
  assert.deepEqual(Array.from(out.knownBy), ['Hana', 'Ama']);
  assert.deepEqual(Array.from(out.unknownTo), ['Qiu']);
});

test('normalizeStringArray accepts arrays and delimited strings', () => {
  assert.deepEqual(Array.from(core.normalizeStringArray(['a', ' b ', '', null])), ['a', 'b']);
  assert.deepEqual(Array.from(core.normalizeStringArray('a, b; c | d')), ['a', 'b', 'c', 'd']);
  assert.deepEqual(Array.from(core.normalizeStringArray(undefined)), []);
});

// ---------------------------------------------------------------------------------------
// Fact pairs and conflict detection
// ---------------------------------------------------------------------------------------

test('extractFactPairs reads key/value pairs across separators and de-duplicates', () => {
  const pairs = core.extractFactPairs('Money: 46 crowns | Hall: Lunar; Rank = Archmage\nMoney: 46 crowns');
  assert.deepEqual(
    Array.from(pairs, p => [p.key, p.value]),
    [['Money', '46 crowns'], ['Hall', 'Lunar'], ['Rank', 'Archmage']],
  );
  assert.deepEqual(Array.from(core.extractFactPairs('')), []);
});

test('extractFactPairs de-duplicates by normalized key and value, not raw spelling', () => {
  const pairs = core.extractFactPairs('Hall / Year: “Lunar   Hall”.\n hall-year = lunar hall; Hall/Year: Lunar Hall');
  assert.deepEqual(Array.from(pairs, p => [p.key, p.value]), [
    ['Hall / Year', '“Lunar   Hall”.'],
  ]);
});

test('structured fact de-duplication preserves distinct values and invalid metadata', () => {
  const facts = core.dedupeFactPairs([
    { key: 'Hall / Year', value: 'Lunar Hall', source: 'first' },
    { key: 'hall-year', value: '“Lunar   Hall”.', source: 'duplicate' },
    { key: 'Hall', value: 'Eclipse' },
    { note: 'preserve unrelated metadata' },
  ]);
  assert.deepEqual(Array.from(facts, fact => ({ ...fact })), [
    { key: 'Hall / Year', value: 'Lunar Hall', source: 'first' },
    { key: 'Hall', value: 'Eclipse' },
    { note: 'preserve unrelated metadata' },
  ]);
});

test('normalizeFactKey maps only conservative generic relation aliases', () => {
  assert.equal(core.normalizeFactKey('Place of Residence'), 'residence');
  assert.equal(core.normalizeFactKey('Home'), 'residence');
  assert.equal(core.normalizeFactKey('Profession'), 'occupation');
  assert.equal(core.normalizeFactKey('Job'), 'occupation');
  assert.equal(core.normalizeFactKey('Place of Birth'), 'birthplace');
  assert.equal(core.normalizeFactKey('Birthplace'), 'birthplace');
  assert.equal(core.normalizeFactKey('Hair Colour'), 'haircolor');
  assert.equal(core.normalizeFactKey('Hair Color'), 'haircolor');
  assert.notEqual(core.normalizeFactKey('affiliation'), core.normalizeFactKey('occupation'));
  assert.notEqual(core.normalizeFactKey('rank'), core.normalizeFactKey('title'));
});

test('fact-pair de-duplication and reconciliation use canonical key aliases', () => {
  const facts = core.dedupeFactPairs([
    { key: 'Home', value: 'Value A' },
    { key: 'Residence', value: 'Value A' },
  ]);
  assert.deepEqual(Array.from(facts, fact => ({ ...fact })), [
    { key: 'Home', value: 'Value A' },
  ]);
  assert.equal(core.reconcileFactPairsConflict(
    '', '',
    [{ key: 'Home', value: 'Value A' }],
    [{ key: 'Residence', value: 'Value B' }],
  ), true);
});

test('normalizeFactKey and normalizeFactValue ignore case, punctuation and smart quotes', () => {
  assert.equal(core.normalizeFactKey('Hall / Year'), 'hallyear');
  assert.equal(core.normalizeFactValue('  \u201cLunar   Hall\u201d.'), 'lunar hall');
  assert.equal(core.normalizeFactValue('[Lunar Hall]'), 'lunar hall');
});

test('normalizeFactValue strips trailing punctuation even when followed by whitespace', () => {
  assert.equal(core.normalizeFactValue('Lunar Hall. '), 'lunar hall');
});

test('factValuesConflict: equal or contained values do not conflict, different values do', () => {
  assert.equal(core.factValuesConflict('46 units', '46 units'), false);
  assert.equal(core.factValuesConflict('Alpha', 'Alpha Group'), false);
  assert.equal(core.factValuesConflict('40 units', '46 units'), true);
  assert.equal(core.factValuesConflict('', 'anything'), false);
  assert.equal(core.factValuesConflict('never active', 'not active'), true);
});

test('factValuesConflict flags a negated claim against the positive claim', () => {
  assert.equal(core.factValuesConflict('not active', 'active'), true);
});

// ---------------------------------------------------------------------------------------
// Parsing model output
// ---------------------------------------------------------------------------------------

test('parseStructuredMemoryOutput parses clean JSON', () => {
  const raw = JSON.stringify({ recaps: [{ title: 'Gate', content: 'They arrived.' }], wiki: [{ name: 'Hana' }] });
  const res = core.parseStructuredMemoryOutput(raw);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'json');
  assert.equal(res.data.recaps.length, 1);
  assert.equal(res.data.wiki[0].name, 'Hana');
  assert.deepEqual(Array.from(res.data.secrets), []);
});

test('parseStructuredMemoryOutput strips <think> blocks, code fences and trailing commas', () => {
  const raw = '<think>planning {not json}</think>\n```json\n{"recaps":[{"title":"A","content":"b",},],}\n```';
  const res = core.parseStructuredMemoryOutput(raw);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'json');
  assert.equal(res.data.recaps[0].title, 'A');
});

test('parseStructuredMemoryOutput salvages complete arrays from truncated JSON', () => {
  const raw = '{"recaps":[{"title":"A","content":"b"}], "wiki":[{"name":"X"';
  const res = core.parseStructuredMemoryOutput(raw);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'partial-json');
  assert.equal(res.data.recaps.length, 1);
  assert.equal(res.data.wiki.length, 0);
});

test('parseStructuredMemoryOutput falls back to tagged blocks', () => {
  const raw = '[RECAP] Market deal\ncontent: Wick paid twenty-two crowns.\nactors: Julian, Ama\n\n[PINNED] Starting money\ncontent: Outsiders start with 40 crowns.';
  const res = core.parseStructuredMemoryOutput(raw);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'tag-fallback');
  assert.equal(res.data.recaps[0].title, 'Market deal');
  assert.equal(res.data.recaps[0].content, 'Wick paid twenty-two crowns.');
  assert.deepEqual(Array.from(res.data.recaps[0].actors), ['Julian', 'Ama']);
  assert.equal(res.data.pinned[0].title, 'Starting money');
});

test('parseStructuredMemoryOutput reports failure on unusable text', () => {
  for (const raw of ['', 'Sorry, I cannot help with that.', '{ broken', null]) {
    const res = core.parseStructuredMemoryOutput(raw);
    assert.equal(res.ok, false, 'fails for: ' + String(raw));
    assert.equal(res.mode, 'failed');
    assert.deepEqual(Array.from(res.data.recaps), []);
  }
});

test('salvageJsonBalanced ignores braces inside strings and escaped quotes', () => {
  const raw = 'xx {"a":"}{ \\" }","b":[1,2]} trailing';
  const parsed = core.salvageJsonBalanced(raw, '{', '}', raw.indexOf('{'));
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), { a: '}{ " }', b: [1, 2] });
  assert.equal(core.salvageJsonBalanced('{"a":', '{', '}', 0), null);
});

// ---------------------------------------------------------------------------------------
// Evidence confidence
// ---------------------------------------------------------------------------------------

test('normalizeStatementType maps synonyms and passes unknown values through', () => {
  assert.equal(core.normalizeStatementType('lie'), 'deception');
  assert.equal(core.normalizeStatementType('RUMOR'), 'rumour');
  assert.equal(core.normalizeStatementType('narrative'), 'narration');
  assert.equal(core.normalizeStatementType('told'), 'directly_told');
  assert.equal(core.normalizeStatementType('something_else'), 'something_else');
});

test('computeEvidenceConfidence rates reliable narration high and rumour low', () => {
  assert.equal(core.computeEvidenceConfidence({ statementType: 'narration', method: 'narration', speakerReliable: true }), CONF.HIGH);
  assert.equal(core.computeEvidenceConfidence({ statementType: 'rumour', method: 'rumour', speakerReliable: false }), CONF.LOW);
  assert.equal(core.computeEvidenceConfidence({ statementType: 'dialogue', method: 'dialogue', speakerReliable: null }), CONF.MEDIUM);
  assert.equal(core.computeEvidenceConfidence(null), CONF.LOW);
});

test('computeEvidenceConfidence downgrades evidence that contradicts canon', () => {
  const strong = { statementType: 'narration', method: 'narration', speakerReliable: true };
  assert.equal(core.computeEvidenceConfidence(strong), CONF.HIGH);
  assert.equal(core.computeEvidenceConfidence({ ...strong, conflictsWithCanon: true }), CONF.LOW);
  assert.notEqual(core.computeEvidenceConfidence({ ...strong, conflictsWithExisting: true }), CONF.LOW);
});

test('isGenuineStateProgression accepts only high-confidence, reliable, permanent narration or told facts', () => {
  const narration = { evidence: { statementType: 'narration' } };
  assert.equal(core.isGenuineStateProgression(narration, CONF.HIGH), true);
  assert.equal(core.isGenuineStateProgression({ evidence: { statementType: 'told' } }, CONF.HIGH), true);
  assert.equal(core.isGenuineStateProgression(narration, CONF.MEDIUM), false);
  assert.equal(core.isGenuineStateProgression({ evidence: { statementType: 'rumour' } }, CONF.HIGH), false);
  assert.equal(core.isGenuineStateProgression({ evidence: { statementType: 'dialogue' } }, CONF.HIGH), false);
  assert.equal(core.isGenuineStateProgression({ evidence: { statementType: 'narration', speakerReliable: false } }, CONF.HIGH), false);
  assert.equal(core.isGenuineStateProgression({ evidence: { statementType: 'narration', temporaryCondition: true } }, CONF.HIGH), false);
});

// ---------------------------------------------------------------------------------------
// Reconcile decisions
// ---------------------------------------------------------------------------------------

test('classifyReconcileOperation never overwrites a manually edited entry', () => {
  const existing = { title: 'Hana', content: 'Shy first-year.', manualEdited: true };
  const candidate = { title: 'Hana', content: 'Bold first-year.' };
  const res = core.classifyReconcileOperation('wiki', existing, candidate, CONF.HIGH, {});
  assert.equal(res.op, OPS.CREATE);
  assert.equal(res.preserve, true);
});

test('manual-edit protection can be switched off', () => {
  const existing = { title: 'Hana', content: 'Shy first-year.', manualEdited: true };
  const candidate = { title: 'Hana', content: 'Shy first-year from Nagasaki.' };
  const res = core.classifyReconcileOperation('wiki', existing, candidate, CONF.HIGH, { preserveManualEdits: false });
  assert.notEqual(res.preserve, true);
});

test('pinned canon resists weak evidence but accepts a confirmed state progression', () => {
  const existing = { title: 'Subject category', content: 'Category: Type Alpha', pinned: true };
  const weak = { title: 'Subject category', content: 'Category: Type Beta', evidence: { statementType: 'rumour' } };
  const kept = core.classifyReconcileOperation('pinned', existing, weak, CONF.LOW, {});
  assert.equal(kept.op, OPS.CREATE);
  assert.equal(kept.preserve, true);

  const confirmed = { title: 'Subject category', content: 'Category: Type Gamma', evidence: { statementType: 'narration' } };
  const updated = core.classifyReconcileOperation('pinned', existing, confirmed, CONF.HIGH, {});
  assert.equal(updated.op, OPS.UPDATE);

  const disabled = core.classifyReconcileOperation('pinned', existing, confirmed, CONF.HIGH, { autoUpdatePinnedCanon: false });
  assert.equal(disabled.op, OPS.CREATE);
  assert.equal(disabled.preserve, true);
});

test('a new entry with no existing match is created', () => {
  const res = core.classifyReconcileOperation('wiki', null, { title: 'Wick', content: 'Undermarket broker.' }, CONF.MEDIUM, {});
  assert.equal(res.op, OPS.CREATE);
  assert.equal(res.confidence, CONF.MEDIUM);
});

test('a character state with the same key is updated in place', () => {
  const existing = { character: 'Julian', content: 'Money: 40 crowns.' };
  const candidate = { character: 'Julian', content: 'Money: 46 crowns.' };
  const res = core.classifyReconcileOperation('states', existing, candidate, CONF.HIGH, {});
  assert.equal(res.op, OPS.UPDATE);
});

test('an identical restatement is deduplicated, not duplicated', () => {
  const existing = { title: 'Wick', content: 'Undermarket broker.' };
  const res = core.classifyReconcileOperation('wiki', existing, { title: 'Wick', content: 'Undermarket broker.' }, CONF.HIGH, {});
  assert.equal(res.op, OPS.CREATE);
  assert.equal(res.dedup, true);
});

test('a contradiction on the same explicit fact key supersedes only with high confidence', () => {
  const existing = { title: 'Subject', content: 'Category: Type Alpha' };
  const candidate = { title: 'Subject', content: 'Category: Type Beta' };
  assert.equal(core.classifyReconcileOperation('wiki', existing, candidate, CONF.HIGH, {}).op, OPS.SUPERSEDE);
  const weak = core.classifyReconcileOperation('wiki', existing, candidate, CONF.MEDIUM, {});
  assert.equal(weak.op, OPS.CREATE);
  assert.equal(weak.preserve, true);
});

test('a temporary condition updates in place instead of superseding history', () => {
  const existing = { title: 'Subject status', content: 'Status: active' };
  const candidate = { title: 'Subject status', content: 'Status: temporarily unavailable', evidence: { temporaryCondition: true } };
  assert.equal(core.classifyReconcileOperation('wiki', existing, candidate, CONF.HIGH, {}).op, OPS.UPDATE);
});

test('new detail that contains the old text is merged', () => {
  const existing = { title: 'Kaito', content: 'Kaito is a fourth-year' };
  const candidate = { title: 'Kaito', content: 'Kaito is a fourth-year with a cane and a cold temper' };
  assert.equal(core.classifyReconcileOperation('wiki', existing, candidate, CONF.MEDIUM, {}).op, OPS.MERGE);
});

test('entryMatchKey and getEntryText read the right field per tier', () => {
  assert.equal(core.entryMatchKey('wiki', { name: '  Hana  ' }), 'hana');
  assert.equal(core.entryMatchKey('states', { character: 'Ama' }), 'ama');
  assert.equal(core.entryMatchKey('wiki', null), '');
  assert.equal(core.getEntryText('secrets', { secret: 'S', content: 'C' }), 'S');
  assert.equal(core.getEntryText('wiki', { secret: 'S', content: 'C' }), 'C');
});




test('structured fact metadata detects contradictions in natural-language entries', () => {
  const existing = [{ key: 'assignment', value: 'Unit Alpha' }];
  const candidate = [{ key: 'assignment', value: 'Unit Beta' }];
  assert.equal(core.reconcileFactPairsConflict(
    'The subject is assigned to Unit Alpha.',
    'The subject is assigned to Unit Beta.',
    existing,
    candidate,
  ), true);
  const decision = core.classifyReconcileOperation('wiki',
    { title: 'Subject', content: 'The subject is assigned to Unit Alpha.', facts: existing },
    { title: 'Subject', content: 'The subject is assigned to Unit Beta.', meta: { facts: candidate } },
    CONF.HIGH, {});
  assert.equal(decision.op, OPS.SUPERSEDE);
});

test('structured facts with different relation keys remain complementary', () => {
  assert.equal(core.reconcileFactPairsConflict(
    'The subject is assigned to Unit Alpha.',
    'The subject has a dependent named Person B.',
    [{ key: 'assignment', value: 'Unit Alpha' }],
    [{ key: 'dependent', value: 'Person B' }],
  ), false);
});

test('different explicit fact keys on the same entry are complementary and merge', () => {
  const existing = { title: 'Subject', content: 'Category: Type Alpha' };
  const candidate = { title: 'Subject', content: 'Group: Type Beta' };
  assert.equal(core.reconcileFactPairsConflict(existing.content, candidate.content), false);
  assert.equal(core.classifyReconcileOperation('wiki', existing, candidate, CONF.MEDIUM, {}).op, OPS.MERGE);
});

test('legacy Wiki entries hydrate only explicit key-value facts and preserve original prose', () => {
  const entry = { content: 'Julian studies at Eclipse Academy.\nHall: Lunar\nResidence: North Tower.' };
  core.hydrateLegacyFactMetadata('wiki', entry);
  assert.deepEqual(Array.from(entry.facts, fact => ({ ...fact })), [
    { key: 'Hall', value: 'Lunar' },
    { key: 'Residence', value: 'North Tower.' },
  ]);
  assert.equal(entry.content, 'Julian studies at Eclipse Academy.\nHall: Lunar\nResidence: North Tower.');
});

test('legacy Secrets hydration excludes knowledge metadata and is idempotent', () => {
  const entry = { secret: 'Known By: Seraphine\nUnknown To: Viktor\nAffiliation: Lunar Academy' };
  core.hydrateLegacyFactMetadata('secrets', entry);
  core.hydrateLegacyFactMetadata('secrets', entry);
  assert.deepEqual(Array.from(entry.facts, fact => ({ ...fact })), [
    { key: 'Affiliation', value: 'Lunar Academy' },
  ]);
  assert.equal(entry.secret, 'Known By: Seraphine\nUnknown To: Viktor\nAffiliation: Lunar Academy');
});

test('legacy hydration handles bullet and semicolon-delimited explicit facts', () => {
  const entry = { content: '• Hall: Lunar; Residence: North Tower' };
  core.hydrateLegacyFactMetadata('wiki', entry);
  assert.deepEqual(Array.from(entry.facts, fact => ({ ...fact })), [
    { key: 'Hall', value: 'Lunar' },
    { key: 'Residence', value: 'North Tower' },
  ]);
});

test('legacy hydration retains existing structured facts and does not duplicate them', () => {
  const entry = {
    content: 'Hall: Lunar',
    facts: [{ key: 'Hall', value: 'Lunar' }, { key: 'Residence', value: 'North Tower' }],
  };
  core.hydrateLegacyFactMetadata('wiki', entry);
  assert.deepEqual(Array.from(entry.facts, fact => ({ ...fact })), [
    { key: 'Hall', value: 'Lunar' },
    { key: 'Residence', value: 'North Tower' },
  ]);
});

test('legacy fact hydration does not infer facts from ordinary prose or alter other tiers', () => {
  const wiki = { content: 'Julian transferred to Lunar Academy.' };
  core.hydrateLegacyFactMetadata('wiki', wiki);
  assert.equal(wiki.facts, undefined);
  const state = { content: 'Hall: Lunar' };
  core.hydrateLegacyFactMetadata('states', state);
  assert.equal(state.facts, undefined);
});

test('legacy fact hydration de-duplicates canonical aliases and preserves the first display key', () => {
  const entry = { content: 'Home: North Tower\nResidence: North Tower' };
  core.hydrateLegacyFactMetadata('wiki', entry);
  assert.deepEqual(Array.from(entry.facts, fact => ({ ...fact })), [
    { key: 'Home', value: 'North Tower' },
  ]);
  assert.equal(entry.content, 'Home: North Tower\nResidence: North Tower');
});

test('same fact key with equivalent values is not a conflict', () => {
  assert.equal(core.reconcileFactPairsConflict('Category: Type Alpha', 'Category: Type Alpha Group'), false);
});

test('fact reconciliation ignores duplicate structured key/value pairs after normalization', () => {
  assert.equal(core.reconcileFactPairsConflict(
    '',
    '',
    [{ key: 'Group / Level', value: 'Alpha Group' }, { key: 'group-level', value: '“Alpha   Group”.' }],
    [{ key: 'Group/Level', value: 'Alpha Group' }],
  ), false);
});

test('unstructured prose alone is not enough to supersede an existing entry', () => {
  const existing = { title: 'Subject', content: 'The subject is assigned to Unit Alpha.' };
  const candidate = { title: 'Subject', content: 'The subject has a dependent named Person Beta.' };
  assert.equal(core.reconcileFactPairsConflict(existing.content, candidate.content), false);
  assert.equal(core.classifyReconcileOperation('wiki', existing, candidate, CONF.HIGH, {}).op, OPS.MERGE);
});

test('different explicit fact keys do not become a conflict merely because values differ', () => {
  assert.equal(core.reconcileFactPairsConflict('Category: Type Alpha', 'Group: Type Beta'), false);
});

test('restricted Wiki lorebook entries are disabled reversibly without losing user data', () => {
  const original = {
    uid: 7,
    comment: '[WIKI] Secret affiliation',
    content: 'Full restricted Wiki content',
    disable: false,
    extensions: { nexusMemoryId: 'wiki-1', tier: 'wiki', custom: 'preserve-me' },
  };
  const blocked = core.applyLorebookKnowledgeRestriction(original, true);
  assert.equal(blocked.disable, true);
  assert.equal(blocked.content, original.content);
  assert.equal(blocked.extensions.custom, 'preserve-me');
  assert.equal(blocked.extensions.nexusMemoryKnowledgeBlocked, true);
  assert.equal(core.applyLorebookKnowledgeRestriction(blocked, true), blocked);

  const restored = core.applyLorebookKnowledgeRestriction(blocked, false);
  assert.equal(restored.disable, false);
  assert.equal(restored.content, original.content);
  assert.equal(restored.extensions.custom, 'preserve-me');
  assert.equal('nexusMemoryKnowledgeBlocked' in restored.extensions, false);

  const originallyDisabled = core.applyLorebookKnowledgeRestriction({
    ...original, disable: true,
  }, true);
  assert.equal(core.applyLorebookKnowledgeRestriction(originallyDisabled, false).disable, true);
});

// ---------------------------------------------------------------------------------------
// Token budgeting for prompt injection
// ---------------------------------------------------------------------------------------

test('budgetListToText returns nothing for an empty list', () => {
  const res = core.budgetListToText([], x => x, 100);
  assert.equal(res.text, '');
  assert.equal(res.used, 0);
  assert.deepEqual(Array.from(res.dropped), []);
});

test('budgetListToText keeps entries in order until the budget is spent', () => {
  const lines = ['a'.repeat(38), 'b'.repeat(38), 'c'.repeat(38)]; // 10 tokens each
  const res = core.budgetListToText(lines, x => x, 25);
  assert.equal(res.text, lines[0] + '\n' + lines[1]);
  assert.equal(res.used, 20);
  assert.equal(res.trimmed, true);
  assert.equal(res.overflow, false);
});

test('budgetListToText with newestFirst keeps the newest entries but preserves their order', () => {
  const lines = ['a'.repeat(38), 'b'.repeat(38), 'c'.repeat(38)];
  const res = core.budgetListToText(lines, x => x, 25, { newestFirst: true });
  assert.equal(res.text, lines[1] + '\n' + lines[2]);
  assert.equal(res.trimmed, true);
});

test('budgetListToText truncates a single oversized entry instead of dropping everything', () => {
  const big = 'z'.repeat(380); // 100 tokens
  const res = core.budgetListToText([big], x => x, 30);
  assert.equal(res.overflow, true);
  assert.equal(res.trimmed, true);
  assert.equal(res.used, 30);
  assert.ok(res.text.endsWith('...'));
  assert.ok(res.text.length < big.length);
});

test('budgetListToText drops an oversized first entry when the budget is tiny', () => {
  const res = core.budgetListToText(['z'.repeat(380)], x => x, 10);
  assert.equal(res.text, '');
  assert.equal(res.trimmed, true);
});

test('2,000 Wiki entries no longer let alphabetical order decide relevance', () => {
  const entries = Array.from({ length: 2000 }, (_, i) => ({
    id: String(i), name: `Entry ${String(i).padStart(4, '0')}`,
    aliases: i === 1999 ? ['needle'] : [], category: 'Lore',
    content: 'x'.repeat(36), lastEditedAt: 100, lastMentionedAt: 100,
  }));
  const ranked = core.sortInjectionEntries(entries, { zone: 'dynamic', recentText: 'needle' });
  assert.equal(ranked[0].id, '1999');
  const selected = core.budgetListToTextByCategory(ranked, item => `- ${item.name}: ${item.content}`, 25,
    item => item.category, { zone: 'dynamic', recentText: 'needle' });
  assert.match(selected.text, /Entry 1999/);
  assert.equal(selected.dropped.length, 1999);
});

test('static Wiki ordering is byte-stable across different recent messages', () => {
  const entries = [
    { id: 'b', name: 'Bob', pinned: false, lastEditedAt: 10, lastMentionedAt: 90, aliases: ['storm'] },
    { id: 'a', name: 'Alice', pinned: false, lastEditedAt: 10, lastMentionedAt: 5, aliases: ['harbour'] },
    { id: 'c', name: 'Carol', pinned: true, lastEditedAt: 1, aliases: ['garden'] },
  ];
  const first = core.sortInjectionEntries(entries, { zone: 'static', recentText: 'storm' }).map(x => x.id);
  const second = core.sortInjectionEntries(entries, { zone: 'static', recentText: 'harbour garden' }).map(x => x.id);
  assert.deepEqual(Array.from(first), Array.from(second));
  assert.deepEqual(Array.from(first), ['c', 'a', 'b']);
});

test('injection keyword matching keeps accented names whole and rejects fragments', () => {
  const entries = [{ name: 'Inés' }, { name: 'Anaïs' }, { name: 'In' }];
  const match = core.createInjectionKeywordMatcher(entries, 'Inés met Anaïs; In spoke in the hall.');
  assert.equal(match(entries[0]), 1);
  assert.equal(match(entries[1]), 1);
  assert.equal(match(entries[2]), 1);
  assert.equal(core.injectionKeywordHits({ name: 'In' }, 'inés met anaïs'), 0);
});

test('dynamic relevance uses recency, then keyword hits, then stable name order', () => {
  const entries = [
    { id: 'a', name: 'Alice', lastMentionedAt: 20, aliases: ['signal'] },
    { id: 'b', name: 'Bob', lastMentionedAt: 20, aliases: ['signal', 'beacon'] },
    { id: 'c', name: 'Carol', lastMentionedAt: 10, aliases: ['signal', 'beacon', 'flare'] },
  ];
  const ordered = core.sortInjectionEntries(entries, { zone: 'dynamic', recentText: 'signal beacon flare' });
  assert.deepEqual(Array.from(ordered, x => x.id), ['b', 'a', 'c']);
  assert.deepEqual(Array.from(core.sortInjectionEntries(entries, { zone: 'dynamic', recentText: 'signal beacon flare' }), x => x.id), ['b', 'a', 'c']);
});

test('dynamic relevance preserves multiword and punctuated fallback matching', () => {
  const entries = [
    { id: 'a', name: 'Alice', aliases: ['silver bridge'] },
    { id: 'b', name: 'Bob', keywords: ['C++'] },
    { id: 'c', name: 'Carol', aliases: ['unrelated phrase'] },
  ];
  const ordered = core.sortInjectionEntries(entries, { zone: 'dynamic', recentText: 'The silver bridge and C++ were mentioned.' });
  assert.deepEqual(Array.from(ordered, item => item.id), ['a', 'b', 'c']);
});

test('static ranking never reads aliases or keywords to compute recent-message hits', () => {
  const entry = { id: 'static', name: 'Static entry', lastEditedAt: 1 };
  Object.defineProperty(entry, 'aliases', { get() { throw new Error('static zone read aliases'); } });
  Object.defineProperty(entry, 'keywords', { get() { throw new Error('static zone read keywords'); } });
  assert.doesNotThrow(() => core.sortInjectionEntries([entry], { zone: 'static', recentText: 'some recent words' }));
});

test('category caps recycle unused allocation without starving smaller categories', () => {
  const entries = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, name: `A${i}`, category: 'Alpha', content: 'a'.repeat(28) })),
    { id: 'b0', name: 'Beta only', category: 'Beta', content: 'b'.repeat(28) },
  ];
  const before = JSON.stringify(entries);
  const result = core.budgetListToTextByCategory(entries, item => `${item.name} ${item.content}`, 100, item => item.category);
  assert.equal(result.used, 100);
  assert.ok(result.included.some(item => item.category === 'Beta'));
  assert.equal(JSON.stringify(entries), before);
});

test('budget-only omissions never mutate or mark stored entries', () => {
  const entries = [
    { id: '1', name: 'Alice', category: 'People', content: 'x', pinned: true },
    { id: '2', name: 'Bob', category: 'People', content: 'b'.repeat(360), pinned: false },
  ];
  const before = JSON.stringify(entries);
  const result = core.budgetListToTextByCategory(entries, item => `${item.name}: ${item.content}`, 10, item => item.category);
  assert.equal(result.dropped.length, 1);
  assert.equal(JSON.stringify(entries), before);
  assert.equal(entries.length, 2);
});

test('an oversized category entry is dropped while later entries that fit are still injected', () => {
  const entries = [
    { id: 'large', name: 'Too large', category: 'Alpha', content: 'x'.repeat(500), pinned: true },
    { id: 'small', name: 'Fits later', category: 'Beta', content: 'small', pinned: false },
  ];
  const before = JSON.stringify(entries);
  const result = core.budgetListToTextByCategory(entries, item => `${item.name}: ${item.content}`, 30, item => item.category);
  assert.deepEqual(Array.from(result.included, item => item.id), ['small']);
  assert.deepEqual(Array.from(result.dropped, item => item.id), ['large']);
  assert.deepEqual(Array.from(result.droppedByCategory.Alpha), ['Too large']);
  assert.match(result.text, /Fits later/);
  assert.equal(JSON.stringify(entries), before);
});

test('5,000-entry ranking and budget selection stays under the 200 ms message target', t => {
  const entries = Array.from({ length: 5000 }, (_, i) => ({
    id: String(i), name: `Entry ${String(i).padStart(5, '0')}`,
    category: `Category ${i % 8}`, aliases: i % 97 === 0 ? ['target'] : [],
    content: 'x'.repeat(80), pinned: i % 211 === 0,
    lastMentionedAt: i % 300, lastEditedAt: i % 500,
  }));
  const heapBefore = process.memoryUsage().heapUsed;
  let bestElapsed = Infinity;
  let result = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const start = performance.now();
    const candidate = core.budgetListToTextByCategory(entries, item => `${item.name} [${item.category}]: ${item.content}`, 1800, item => item.category,
      { zone: 'dynamic', recentText: 'target' });
    const elapsed = performance.now() - start;
    if (elapsed < bestElapsed) { bestElapsed = elapsed; result = candidate; }
  }
  const heapDelta = process.memoryUsage().heapUsed - heapBefore;
  assert.ok(result.used <= 1800);
  assert.ok(result.included.length > 0);
  assert.ok(bestElapsed < 200, `best of 5 ranking/budget runs took ${bestElapsed.toFixed(1)} ms`);
  t.diagnostic(`5,000-entry dynamic ranking and budget selection: best of 5 runs ${bestElapsed.toFixed(1)} ms`);
  assert.ok(heapDelta < 64 * 1024 * 1024, `heap delta was ${heapDelta} bytes`);
});
