// Focused regression tests for pinned-canon fact validation and fact metadata
// preservation across reconcile merge/replacement operations.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const NEXT_TOP_LEVEL = /\n(?=(?:async )?function |const |let |var |\/\/ ={5}|globalThis\.)/;

function grabFunction(name) {
  const match = new RegExp('(^|\\n)(async )?function ' + name + '\\(').exec(source);
  assert.ok(match, 'function exists in index.js: ' + name);
  const start = match.index + (match[1] ? 1 : 0);
  const rest = source.slice(start);
  const end = rest.slice(1).search(NEXT_TOP_LEVEL);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

const FUNCTIONS = [
  'isPlainObj', 'normalizeFactKey', 'normalizeFactValue', 'dedupeFactPairs',
  'extractFactPairs', 'factValuesConflict', 'validateAgainstPinnedCanon',
  'applyReconcileOperation',
];
const constants = `
const FACT_KEY_ALIASES = {
  home: 'residence', dwelling: 'residence', placeofresidence: 'residence',
  job: 'occupation', profession: 'occupation', birthdate: 'dateofbirth',
  placeofbirth: 'birthplace', haircolour: 'haircolor', eyecolour: 'eyecolor',
  givenname: 'firstname', firstgivenname: 'firstname', surname: 'lastname', familyname: 'lastname',
};
const RECONCILE_OPS = {
  CREATE: 'create', UPDATE: 'update', MERGE: 'merge', SUPERSEDE: 'supersede',
  DISPROVE: 'disprove', ARCHIVE: 'archive', KNOWLEDGE_UPDATE: 'knowledge_update',
};
const ENTRY_STATUS = {
  ACTIVE: 'active', SUPERSEDED: 'superseded', DISPROVEN: 'disproven', ARCHIVED: 'archived',
};
const CONFIDENCE = { HIGH: 'high', MEDIUM: 'medium', LOW: 'low' };
const STATE_FIELDS = ['location', 'mood', 'status', 'inventory', 'relationships', 'goals'];
`;
const code = [
  constants,
  ...FUNCTIONS.map(grabFunction),
  '({ validateAgainstPinnedCanon, applyReconcileOperation })',
].join('\n');

let settings = { canonFactGuard: true, preserveManualEdits: true, autoUpdatePinnedCanon: true };
const sandbox = {
  Set, Map, Math, JSON, String, Array, Object, RegExp, Boolean, Number, Date,
  getSettings: () => settings,
  getChatMemory: () => ({ tiers: {} }),
  extractActiveCardCanon: () => ({ description: '', personality: '', scenario: '', playerSheet: '' }),
  getPlayerSheetField: () => '',
  getActiveContext: () => ({ name1: '' }),
  getEntryTitle: (_tier, entry) => entry?.title || entry?.name || entry?.character || '',
  normalizeReconcileEntry: entry => {
    if (entry && typeof entry === 'object') {
      if (typeof entry.status !== 'string') entry.status = 'active';
      if (!Array.isArray(entry.revisions)) entry.revisions = [];
      if (!entry.evidence || typeof entry.evidence !== 'object') entry.evidence = {};
    }
    return entry;
  },
  deepClone: value => JSON.parse(JSON.stringify(value)),
  uid: prefix => prefix + '-generated',
  classifyImportedWikiCategory: value => value?.category || 'Lore',
  normalizeImportedSecretTitle: (value, content) => value?.title || value?.name || content,
  separateKnownUnknown: (knownBy, unknownTo) => {
    const known = Array.from(new Set(knownBy || []));
    return { knownBy: known, unknownTo: (unknownTo || []).filter(name => !known.includes(name)) };
  },
  pushRevision: () => {},
  revisionRecord: () => ({}),
};
const core = vm.runInNewContext(code, sandbox);

function canonMemory(content) {
  return { tiers: { pinned: [{ title: 'Global canon', content }], recaps: [], states: [], secrets: [], wiki: [] } };
}

test('pinned-canon validation checks structured candidate facts against pinned facts', () => {
  const result = core.validateAgainstPinnedCanon({
    tier: 'secrets', title: 'Subject', content: '',
    meta: { character: 'Subject', facts: [{ key: 'Category', value: 'Type A' }] },
  }, canonMemory('Category: Type B'));
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(conflict => conflict.key === 'Category'
    && conflict.candidateValue === 'Type A' && conflict.canonValue === 'Type B'));
});

test('pinned-canon validation compares canonical aliases for the same relation', () => {
  const result = core.validateAgainstPinnedCanon({
    tier: 'secrets', title: 'Subject', content: '',
    meta: { character: 'Subject', facts: [{ key: 'Home', value: 'Value C' }] },
  }, canonMemory('Residence: Value B'));
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(conflict => conflict.key === 'Home'));
});

test('pinned-canon validation accepts normalized equivalent facts and complementary keys', () => {
  const equivalent = core.validateAgainstPinnedCanon({
    tier: 'secrets', title: 'Subject', content: '',
    meta: { character: 'Subject', facts: [{ key: 'Category / Year', value: '“Type B   Category”.' }] },
  }, canonMemory('Category-Year: Type B Category'));
  assert.equal(equivalent.ok, true);

  const complementary = core.validateAgainstPinnedCanon({
    tier: 'states', title: 'Subject', content: '',
    meta: { character: 'Subject', facts: [{ key: 'Residence', value: 'Value B' }] },
  }, canonMemory('Category: Type B'));
  assert.equal(complementary.ok, true);
});

test('pinned-canon validation can be explicitly disabled', () => {
  settings = { ...settings, canonFactGuard: false };
  const result = core.validateAgainstPinnedCanon({
    tier: 'secrets', title: 'Subject', content: 'Category: Type A',
  }, canonMemory('Category: Type B'));
  assert.equal(result.ok, true);
  assert.equal(result.disabled, true);
  settings = { ...settings, canonFactGuard: true };
});

for (const tier of ['wiki', 'secrets']) {
  test(`reconcile merge preserves and de-duplicates structured facts for ${tier}`, () => {
    const existing = tier === 'wiki'
      ? { id: 'existing', name: 'Subject', content: 'Category: Type B', facts: [{ key: 'Category', value: 'Type B' }] }
      : { id: 'existing', title: 'Subject secret', secret: 'Category: Type B', facts: [{ key: 'Category', value: 'Type B' }] };
    const candidate = {
      id: 'candidate', title: tier === 'wiki' ? 'Subject' : 'Subject secret',
      content: 'Residence: Value B',
      meta: { facts: [
        { key: 'Residence', value: 'Value B' },
        { key: 'residence', value: 'Value B.' },
      ] },
    };
    const mem = { tiers: { [tier]: [existing] } };
    const result = core.applyReconcileOperation(tier, mem,
      { op: 'merge', reason: 'complementary detail', confidence: 'high' },
      existing, candidate, 12, {});
    assert.equal(result.operation, 'merge');
    assert.deepEqual(Array.from(mem.tiers[tier][0].facts, fact => ({ ...fact })), [
      { key: 'Category', value: 'Type B' },
      { key: 'Residence', value: 'Value B' },
    ]);
  });

  test(`reconcile supersede carries incoming structured facts for ${tier}`, () => {
    const existing = tier === 'wiki'
      ? { id: 'existing', name: 'Subject', content: 'Category: Type B', facts: [{ key: 'Category', value: 'Type B' }] }
      : { id: 'existing', title: 'Subject secret', secret: 'Category: Type B', facts: [{ key: 'Category', value: 'Type B' }] };
    const candidate = {
      id: 'replacement', title: tier === 'wiki' ? 'Subject' : 'Subject secret',
      content: 'Category: Type A',
      meta: { facts: [
        { key: 'Category', value: 'Type A' },
        { key: 'category', value: 'Type A.' },
      ] },
    };
    const mem = { tiers: { [tier]: [existing] } };
    const result = core.applyReconcileOperation(tier, mem,
      { op: 'supersede', reason: 'confirmed contradiction', confidence: 'high' },
      existing, candidate, 18, {});
    assert.equal(result.operation, 'supersede');
    assert.equal(existing.status, 'superseded');
    const replacement = mem.tiers[tier].find(entry => entry.id === 'replacement');
    assert.ok(replacement);
    assert.deepEqual(Array.from(replacement.facts, fact => ({ ...fact })), [
      { key: 'Category', value: 'Type A' },
    ]);
  });
}
