const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');

function loadFunction(name, nextName, globals = {}) {
    const start = source.indexOf('function ' + name + '(');
    let end = source.indexOf('\nfunction ' + nextName + '(', start);
    if (end < 0) end = source.indexOf('\nasync function ' + nextName + '(', start);
    assert.ok(start >= 0 && end > start, name + ' function boundaries exist');
    return vm.runInNewContext(source.slice(start, end) + '\n' + name + ';', globals);
}

const normalizeName = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
const canonicalizeWkwCharacterNames = names => [...new Set((names || []).map(String))];
const common = {
    normalizeName,
    canonicalizeWkwCharacterNames,
    resolveWkwRosterName: (value, roster) => {
        const key = normalizeName(value);
        const exact = roster.find(name => normalizeName(name) === key);
        if (exact) return exact;
        const partial = roster.filter(name => normalizeName(name).startsWith(key + ' '));
        return partial.length === 1 ? partial[0] : null;
    },
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    deepClone: value => JSON.parse(JSON.stringify(value)),
    Map, Set, Number, String, Array, Math, JSON,
    WKW_KNOWLEDGE_STATES: new Set(['known', 'suspected', 'unknown', 'uncertain']),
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
test('WKW import validates ledger shape and keeps negated facts distinct', () => {
    const normalizeFact = loadFunction('normalizeWkwFactKey', 'findWkwFactMatch', common);
    const start = source.indexOf('function validateWkwImport(');
    const end = source.indexOf('\nasync function importWkwJson(', start);
    assert.ok(start >= 0 && end > start);
    const validateImport = vm.runInNewContext(source.slice(start, end) + '\nvalidateWkwImport;', {
        isPlainObj: common.isPlainObj,
        Array, String, Set, Error,
        dedupeNames: names => [...new Set((names || []).map(String))],
        normalizeName,
        normalizeWkwFactKey: normalizeFact,
        WKW_KNOWLEDGE_STATES: common.WKW_KNOWLEDGE_STATES,
        uid: () => 'generated-id',
    });
    assert.equal(validateImport({ items: [
        { id: 'a', fact: 'Julian is a Novice.', knownBy: [], unknownTo: [], knowledgeLedger: [{ character: 'Julian', state: 'known' }] },
        { id: 'b', fact: 'Julian is not a Novice.', knownBy: [], unknownTo: [] },
    ] }), true);
    assert.throws(() => validateImport({ items: [
        { id: 'a', fact: 'Julian is a Novice.', knownBy: [], unknownTo: [], knowledgeLedger: {} },
    ] }), /knowledgeLedger must be an array/);
    assert.throws(() => validateImport({ items: [
        { id: 'a', fact: 'Julian is a Novice.', knownBy: [], unknownTo: [] },
        { id: 'b', fact: 'JULIAN IS A NOVICE!', knownBy: [], unknownTo: [] },
    ] }), /duplicate fact/);
});

test('WKW JSON import preserves ledger fields and merges duplicate fact histories', () => {
    const start = source.indexOf('async function importWkwJson(file)');
    const end = source.indexOf('\nasync function importWkwFromExporter(data)', start);
    const block = source.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(block, /\.\.\.deepClone\(it\)/);
    assert.match(block, /normalizeWkwKnowledgeLedger\(importedRecord, importRoster\)/);
    assert.match(block, /mergeWkwKnowledgeLedgers\(/);
    assert.match(block, /normalizeWkwFactKey\(entry\.fact\)/);
    assert.match(source, /version: 2,\s*exportType: 'wkw-knowledge'/);
});

test('first-name ledger aliases resolve only when the roster match is unambiguous', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common);
    const unique = normalize({
        knowledgeLedger: [{ character: 'Inés', state: 'known', method: 'witnessed', evidence: [], history: [] }],
    }, ['Inés Valdivieso']);
    assert.equal(unique[0].character, 'Inés Valdivieso');
    assert.equal(unique[0].state, 'known');

    const ambiguous = normalize({
        knowledgeLedger: [{ character: 'Julian', state: 'known', method: 'witnessed', evidence: [], history: [] }],
    }, ['Julian Cross', 'Julian Smith']);
    assert.equal(ambiguous.some(entry => entry.character === 'Julian Cross' && entry.state === 'known'), false);
    assert.equal(ambiguous.some(entry => entry.character === 'Julian Smith' && entry.state === 'known'), false);
});

test('legacy roster complements migrate to uncertain, not confirmed ignorance', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common);
    const ledger = normalize({
        knownBy: ['Inés'],
        unknownTo: ['Julian Cross', 'Hana Kumagai'],
        manualEdited: false,
    }, ['Inés', 'Julian Cross', 'Hana Kumagai']);
    assert.deepEqual(Array.from(ledger, item => [item.character, item.state]), [
        ['Inés', 'uncertain'],
        ['Julian Cross', 'uncertain'],
        ['Hana Kumagai', 'uncertain'],
    ]);
    assert.equal(ledger[0].legacyClaim, 'known');
    assert.equal(ledger[0].provenance, 'legacy-unverified');
    assert.equal(ledger[1].provenance, 'legacy-complement');
});

test('ledger entries absent from the current roster are preserved and restored when the roster grows', () => {
    const reconcile = loadFunction('reconcileWkwLedgerWithRoster', 'getWkwChatData', common);
    const first = reconcile({
        knowledgeLedger: [{ character: 'Hana Kumagai', state: 'known', method: 'witnessed', confidence: 0.9, evidence: [], history: [], provenance: 'ledger' }],
    }, ['Julian Cross']);
    assert.deepEqual(Array.from(first.knowledgeLedger.map(entry => entry.character)), ['Julian Cross']);
    assert.equal(first.orphanedKnowledgeLedger[0].character, 'Hana Kumagai');
    assert.equal(first.orphanedKnowledgeLedger[0].state, 'known');

    const restored = reconcile({
        knowledgeLedger: first.knowledgeLedger,
        orphanedKnowledgeLedger: first.orphanedKnowledgeLedger,
    }, ['Hana Kumagai', 'Julian Cross']);
    assert.deepEqual(Array.from(restored.knowledgeLedger.map(entry => entry.character)), ['Hana Kumagai', 'Julian Cross']);
    assert.equal(restored.knowledgeLedger[0].state, 'known');
    assert.equal(restored.orphanedKnowledgeLedger.length, 0);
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
    const evidence = [{ idx: 0, mes: 'Inés told Julian the secret.' }];
    assert.equal(validate({ character: 'Unknown Person', state: 'known', sourceMsgIdx: [1], evidenceQuote: 'told Julian the secret' }, roster, evidence).valid, false);
    assert.equal(validate({ character: 'Inés', state: 'known', sourceMsgIdx: [], evidenceQuote: 'told Julian the secret' }, roster, evidence).valid, false);
    assert.equal(validate({ character: 'Inés', state: 'unknown', sourceMsgIdx: [9], evidenceQuote: 'told Julian the secret' }, roster, evidence).valid, false);
    assert.equal(validate({ character: 'Inés', state: 'known', sourceMsgIdx: [1], evidenceQuote: 'told Julian the secret' }, roster, evidence).valid, true);
    assert.equal(validate({ character: 'Inés', state: 'known', sourceMsgIdx: [1], evidenceQuote: 'Inés told Julian nothing' }, roster, evidence).valid, false);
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
    const evidence = [
        { idx: 0, mes: 'Inés directly stated the fact.' },
        { idx: 1, mes: 'Julian was told the fact by Hana.' },
    ];
    const first = apply([], [
        { character: 'Inés', state: 'known', method: 'direct', sourceMsgIdx: [1], evidenceQuote: 'Inés directly stated the fact.', confidence: 0.9 },
    ], roster, evidence);
    const second = apply(first.ledger, [
        { character: 'Julian', state: 'known', method: 'told', sourceMsgIdx: [2], evidenceQuote: 'Julian was told the fact by Hana.', confidence: 0.95 },
    ], roster, evidence);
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
        { character: 'Julian', state: 'known', method: 'witnessed', sourceMsgIdx: [3], evidenceQuote: 'Julian knows the secret', confidence: 0.8 },
        { character: 'Julian', state: 'unknown', method: 'explicit-denial', sourceMsgIdx: [3], evidenceQuote: 'Julian does not know the secret', confidence: 0.8 },
    ], ['Julian'], [{ idx: 2, mes: 'Julian knows the secret, but Julian does not know the secret.' }]);
    assert.equal(result.ledger[0].state, 'uncertain');
    assert.equal(result.ledger[0].method, 'conflicting-evidence');
});


test('WKW suspected knowledge stays distinct from confirmation and can later become known', () => {
    const apply = loadFunction('applyWkwKnowledgeEvents', 'reconcileWkwLedgerWithRoster', {
        ...common,
        normalizeWkwKnowledgeLedger: loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common),
        validateWkwKnowledgeEvent: loadFunction('validateWkwKnowledgeEvent', 'applyWkwKnowledgeEvents', common),
    });
    const first = apply([], [{
        character: 'Julian Cross',
        state: 'suspected',
        method: 'inference',
        confidence: 0.8,
        rationale: 'The scene establishes suspicion but no confirmation.',
        evidenceQuote: 'Julian suspects the seal is false.',
        sourceMsgIdx: [1],
    }], ['Julian Cross'], [{ idx: 0, mes: 'Julian suspects the seal is false.' }]);
    assert.equal(first.ledger[0].state, 'suspected');
    assert.equal(first.rejected.length, 0);

    const later = apply(first.ledger, [{
        character: 'Julian Cross',
        state: 'known',
        method: 'direct-communication',
        confidence: 0.95,
        rationale: 'A later disclosure confirms the fact.',
        evidenceQuote: 'The seal is false; I checked it myself.',
        sourceMsgIdx: [2],
    }], ['Julian Cross'], [{ idx: 1, mes: 'The seal is false; I checked it myself.' }]);
    assert.equal(later.ledger[0].state, 'known');
    assert.equal(later.ledger[0].history.length, 2);
});

test('legacy suspectedBy is preserved for manual entries but remains unverified for automatic entries', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeLedger', 'validateWkwKnowledgeEvent', common);
    const manual = normalize({ suspectedBy: ['Julian'], manualEdited: true }, ['Julian Cross']);
    assert.equal(manual[0].state, 'suspected');
    assert.equal(manual[0].provenance, 'manual-legacy');

    const automatic = normalize({ suspectedBy: ['Julian'], manualEdited: false }, ['Julian Cross']);
    assert.equal(automatic[0].state, 'uncertain');
    assert.equal(automatic[0].legacyClaim, 'suspected');
});

test('WKW extraction prompt explicitly separates suspicion from confirmed knowledge', () => {
    const build = loadFunction('buildWkwExtractionPrompt', 'estimateWkwTokens', {
        Array, String, JSON, Set, Math,
        EPISTEMIC_PREFIX: '[strict boundary]',
    });
    const prompt = build('Julian suspects the seal is false.', ['Julian Cross'], ['Julian Cross'], []);
    assert.match(prompt, /Use state "suspected"/);
    assert.match(prompt, /Suspicion is not confirmed knowledge/);
    assert.match(prompt, /Use state \"uncertain\" when evidence is ambiguous.*knowledge, suspicion, or explicit ignorance/);
});


test('WKW JSON import accepts suspected state and rejects overlapping manual states', () => {
    const validate = loadFunction('validateWkwImport', 'importWkwJson', {
        isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
        normalizeWkwFactKey: value => String(value || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim(),
        dedupeNames: values => [...new Set((values || []).map(value => String(value).trim()).filter(Boolean))],
        normalizeName,
        WKW_KNOWLEDGE_STATES: new Set(['known', 'suspected', 'unknown', 'uncertain']),
        Set, String, Array,
    });
    const valid = {
        items: [{
            id: 'fact-1',
            fact: 'The seal is false.',
            knownBy: [],
            suspectedBy: ['Julian Cross'],
            unknownTo: ['Seraphine Rothwell'],
            knowledgeLedger: [{ character: 'Julian Cross', state: 'suspected' }],
        }],
    };
    assert.equal(validate(valid), true);
    assert.throws(() => validate({
        items: [{
            ...valid.items[0],
            knownBy: ['Julian Cross'],
            suspectedBy: ['Julian Cross'],
        }],
    }), /multiple knowledge states/);
});


test('WKW roster normalization exposes suspectedBy separately', () => {
    const normalize = loadFunction('normalizeWkwKnowledgeForRoster', 'resolveWkwRosterName', {
        canonicalizeWkwCharacterNames: names => [...names],
        applyWkwKnowledgeEvents: () => ({
            ledger: [{ character: 'Julian Cross', state: 'suspected' }],
            rejected: [],
        }),
        normalizeWkwKnowledgeLedger: () => [],
        getWkwSourceRefsForItem: () => [],
        Array, Set, Number,
    });
    const result = normalize({ knowledgeEvents: [{}] }, [], [], ['Julian Cross']);
    assert.deepEqual(Array.from(result.knownBy), []);
    assert.deepEqual(Array.from(result.suspectedBy), ['Julian Cross']);
    assert.deepEqual(Array.from(result.unknownTo), []);
    assert.deepEqual(Array.from(result.uncertain), []);
});
