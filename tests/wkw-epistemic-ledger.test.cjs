const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');

function loadFunction(name, nextName, globals = {}) {
    const start = source.indexOf('function ' + name + '(');
    const end = source.indexOf('\nfunction ' + nextName + '(', start);
    assert.ok(start >= 0 && end > start, name + ' function boundaries exist');
    return vm.runInNewContext(source.slice(start, end) + '\n' + name + ';', globals);
}

const normalizeName = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
const canonicalizeWkwCharacterNames = names => [...new Set((names || []).map(String))];
const common = {
    normalizeName,
    canonicalizeWkwCharacterNames,
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    deepClone: value => JSON.parse(JSON.stringify(value)),
    Map, Set, Number, String, Array, Math, JSON,
    WKW_KNOWLEDGE_STATES: new Set(['known', 'unknown', 'uncertain']),
};

test('fact identity preserves negation, modality and uncertainty qualifiers', () => {
    const normalizeFact = loadFunction('normalizeWkwFactKey', 'findWkwFactMatch', common);
    assert.equal(normalizeFact('Julian is a Novice.'), normalizeFact('  julian IS a novice  '));
    assert.notEqual(normalizeFact('Julian is a Novice.'), normalizeFact('Julian is not a Novice.'));
    assert.notEqual(normalizeFact('Julian is a Novice.'), normalizeFact('Julian may be a Novice.'));
    assert.notEqual(normalizeFact('Julian is a Novice.'), normalizeFact('Rumour: Julian is a Novice.'));
});

test('automatic fact matching does not merge contradictory propositions by word overlap', () => {
    const normalizeFact = loadFunction('normalizeWkwFactKey', 'findWkwFactMatch', common);
    const findMatch = loadFunction('findWkwFactMatch', 'mergeWkwKnowledgeLedgers', {
        ...common,
        normalizeWkwFactKey: normalizeFact,
    });
    const mem = { items: [{ fact: 'Julian is a Novice.', wkwFactKey: normalizeFact('Julian is a Novice.'), manualEdited: false }] };
    assert.equal(findMatch(mem, 'Julian is not a Novice.'), null);
    assert.equal(findMatch(mem, 'JULIAN IS A NOVICE!').fact, 'Julian is a Novice.');
});
test('legacy roster complements migrate to uncertain, not confirmed ignorance', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common);
    const ledger = normalize({
        knownBy: ['Inés'],
        unknownTo: ['Julian Cross', 'Hana Kumagai'],
        manualEdited: false,
    }, ['Inés', 'Julian Cross', 'Hana Kumagai']);
    assert.deepEqual(Array.from(ledger, item => [item.character, item.state]), [
        ['Inés', 'known'],
        ['Julian Cross', 'uncertain'],
        ['Hana Kumagai', 'uncertain'],
    ]);
    assert.equal(ledger[1].provenance, 'legacy-complement');
});

test('manual legacy Known By assertions are preserved distinctly from auto legacy assertions', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common);
    const ledger = normalize({ knownBy: ['Inés'], manualEdited: true }, ['Inés', 'Julian']);
    assert.equal(ledger[0].state, 'known');
    assert.equal(ledger[0].provenance, 'manual-legacy');
    assert.equal(ledger[0].confidence, 1);
});

test('knowledge events require a canonical character, valid state and source evidence', () => {
    const resolve = loadFunction('resolveWkwRosterName', 'normalizeWkwKnowledgeLedger', common);
    const validate = loadFunction('validateWkwKnowledgeEvent', 'applyWkwKnowledgeEvents', {
        ...common,
        resolveWkwRosterName: resolve,
        WKW_KNOWLEDGE_STATES: new Set(['known', 'unknown', 'uncertain']),
    });
    const roster = ['Inés Valdivieso', 'Julian Cross'];
    assert.equal(validate({ character: 'Unknown Person', state: 'known', sourceMsgIdx: [1] }, roster, [1]).valid, false);
    assert.equal(validate({ character: 'Inés', state: 'known', sourceMsgIdx: [] }, roster, [1]).valid, false);
    assert.equal(validate({ character: 'Inés', state: 'unknown', sourceMsgIdx: [9] }, roster, [1]).valid, false);
    assert.equal(validate({ character: 'Inés', state: 'known', sourceMsgIdx: [1] }, roster, [1]).valid, true);
});

test('later learning changes current knowledge without erasing earlier history', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common);
    const resolve = loadFunction('resolveWkwRosterName', 'normalizeWkwKnowledgeLedger', common);
    const validate = loadFunction('validateWkwKnowledgeEvent', 'applyWkwKnowledgeEvents', {
        ...common,
        resolveWkwRosterName: resolve,
        WKW_KNOWLEDGE_STATES: new Set(['known', 'unknown', 'uncertain']),
    });
    const apply = loadFunction('applyWkwKnowledgeEvents', 'getWkwChatData', {
        ...common,
        WKW_KNOWLEDGE_STATES: new Set(['known', 'unknown', 'uncertain']),
        normalizeWkwKnowledgeLedger: normalize,
        validateWkwKnowledgeEvent: validate,
    });
    const roster = ['Inés', 'Julian'];
    const first = apply([], [
        { character: 'Inés', state: 'known', method: 'direct', sourceMsgIdx: [1], confidence: 0.9 },
    ], roster, [1, 2]);
    const second = apply(first.ledger, [
        { character: 'Julian', state: 'known', method: 'told', sourceMsgIdx: [2], confidence: 0.95 },
    ], roster, [1, 2]);
    const julian = second.ledger.find(item => item.character === 'Julian');
    assert.equal(julian.state, 'known');
    assert.equal(julian.history.length, 1);
    assert.equal(second.ledger.find(item => item.character === 'Inés').state, 'known');
});

test('conflicting states at the same transcript point become uncertain', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common);
    const resolve = loadFunction('resolveWkwRosterName', 'normalizeWkwKnowledgeLedger', common);
    const validate = loadFunction('validateWkwKnowledgeEvent', 'applyWkwKnowledgeEvents', {
        ...common,
        resolveWkwRosterName: resolve,
        WKW_KNOWLEDGE_STATES: new Set(['known', 'unknown', 'uncertain']),
    });
    const apply = loadFunction('applyWkwKnowledgeEvents', 'getWkwChatData', {
        ...common,
        WKW_KNOWLEDGE_STATES: new Set(['known', 'unknown', 'uncertain']),
        normalizeWkwKnowledgeLedger: normalize,
        validateWkwKnowledgeEvent: validate,
    });
    const result = apply([], [
        { character: 'Julian', state: 'known', method: 'witnessed', sourceMsgIdx: [3], confidence: 0.8 },
        { character: 'Julian', state: 'unknown', method: 'explicit-denial', sourceMsgIdx: [3], confidence: 0.8 },
    ], ['Julian'], [3]);
    assert.equal(result.ledger[0].state, 'uncertain');
    assert.equal(result.ledger[0].method, 'conflicting-evidence');
});
