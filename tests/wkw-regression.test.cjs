const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');

function loadFunction(name, nextName, globals = {}) {
  const start = source.indexOf('function ' + name + '(');
  const boundaries = [
    source.indexOf('\nfunction ' + nextName + '(', start),
    source.indexOf('\nasync function ' + nextName + '(', start),
  ].filter(index => index >= 0);
  const end = boundaries.length ? Math.min(...boundaries) : -1;
  assert.ok(start >= 0 && end > start, name + ' function boundaries exist');
  const code = source.slice(start, end);
  return vm.runInNewContext(code + '\n' + name + ';', globals);
}


function runWkwPresence(messages, roster, options = {}) {
  const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
    getActiveContext: () => ({}),
    getActiveChat: () => messages,
    getKnownChatCharacters: () => roster,
    getWkwChatData: () => ({ manualPresentNow: options.manualPresentNow || [] }),
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    resolveWkwRosterName: (value, names) => {
      const key = String(value || '').trim().toLowerCase();
      const exact = names.find(name => name.toLowerCase() === key);
      if (exact) return exact;
      const partial = names.filter(name => name.toLowerCase().startsWith(key + ' '));
      return partial.length === 1 ? partial[0] : null;
    },
    escapeRegex: value => String(value),
    String, Math, RegExp, Set, Array,
  });
  return Array.from(getPresent(8, null, Boolean(options.useManualOverride)).presentChars);
}

test('WKW presence excludes hypothetical, reported, modal, possessive and object-only mentions', () => {
  const scene = [{
    name: 'Narrator',
    mes: "Alice thought what Bob would do about this. And told Carol. 'Don't worry, Bob won't get scared.'",
  }];
  assert.deepEqual(runWkwPresence(scene, ['Alice', 'Bob', 'Carol']), ['Alice', 'Carol']);

  const reportedAndObjectOnly = [{
    name: 'Narrator',
    mes: 'Alice told Carol that Bob had left. Alice asked Dave to fetch Eve. Frank\'s father owns a ship.',
  }];
  assert.deepEqual(runWkwPresence(reportedAndObjectOnly, ['Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank']), ['Alice', 'Carol', 'Dave']);

  const modalCases = [{
    name: 'Narrator',
    mes: 'Alice wondered whether Bob would attend. Carol might arrive. Dave could help. Eve will return.',
  }];
  assert.deepEqual(runWkwPresence(modalCases, ['Alice', 'Bob', 'Carol', 'Dave', 'Eve']), ['Alice']);
});

test('WKW manual Present now overrides automatic presence only when enabled and non-empty', () => {
  const messages = [{ name: 'Narrator', mes: 'Alice is here.' }];
  const roster = ['Alice', 'Bob', 'Carol'];
  assert.deepEqual(runWkwPresence(messages, roster), ['Alice']);
  assert.deepEqual(runWkwPresence(messages, roster, { useManualOverride: true, manualPresentNow: ['Bob'] }), ['Bob']);
  assert.deepEqual(runWkwPresence(messages, roster, { useManualOverride: true, manualPresentNow: [] }), ['Alice']);
  assert.deepEqual(runWkwPresence(messages, roster, { useManualOverride: false, manualPresentNow: ['Bob'] }), ['Alice']);
});

test('WKW manual Present now persists separately in each chat and is exposed in settings', async () => {
  const defaultData = loadFunction('getDefaultWkwChatData', 'normalizeWkwSourceText', { Array, String })();
  assert.deepEqual(Array.from(defaultData.manualPresentNow), []);

  let activeMetadata = {
    nexus_memory_wkw: { lastProcessedMsgIdx: -1, lastProcessedMsgHash: 'empty', items: [], manualPresentNow: [' Alice ', 'Bob', 'Alice'] },
  };
  const getData = loadFunction('getWkwChatData', 'buildWkwExtractionPrompt', {
    WKW_MODULE_NAME: 'nexus_memory_wkw',
    getActiveChatMetadata: () => activeMetadata,
    getKnownChatCharacters: () => [],
    getDefaultWkwChatData: () => ({ lastProcessedMsgIdx: -1, lastProcessedMsgHash: 'empty', items: [], manualPresentNow: [] }),
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    dedupeNames: values => Array.from(new Set((values || []).map(value => String(value || '').trim()).filter(Boolean))),
    String, Array, Object, Set, Boolean,
  });
  const chatA = getData();
  assert.deepEqual(Array.from(chatA.manualPresentNow), ['Alice', 'Bob']);

  activeMetadata = {
    nexus_memory_wkw: { lastProcessedMsgIdx: -1, lastProcessedMsgHash: 'empty', items: [], manualPresentNow: ['Carol'] },
  };
  assert.deepEqual(Array.from(getData().manualPresentNow), ['Carol']);

  let persisted = null;
  const saveData = loadFunction('saveWkwChatData', 'buildWkwExtractionPrompt', {
    scopedStorageReady: Promise.resolve(),
    getWkwChatData: () => chatA,
    persistScopedMemoryPatch: async patch => { persisted = patch; },
    Promise,
  });
  await saveData();
  assert.deepEqual(JSON.parse(JSON.stringify(persisted)), { wkw: { ...chatA, manualPresentNow: ['Alice', 'Bob'] } });

  const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'settings.html'), 'utf8');
  assert.match(html, /id="wkw-present-now-input"/);
  assert.match(html, /id="wkw-btn-save-present-now"/);
  assert.match(html, /id="wkw-btn-clear-present-now"/);
  assert.ok(source.includes('getWkwPresentChars(s.lookbackWindow, null, true)'));
  assert.ok(source.includes('persistScopedMemoryPatch({ wkw: data })'));
});

test('WKW existing-fact updates stay staged until commit and preserve concurrent edits', () => {
  const applyUpdates = loadFunction('applyWkwStagedExistingUpdates', 'runWkwExtraction', {
    deepClone: value => JSON.parse(JSON.stringify(value)),
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    JSON, String, Array,
  });
  const original = { id: 'fact-1', fact: 'A is a mage.', knownBy: [], manualEdited: false };
  const staged = { ...original, knownBy: ['Hana'] };
  const applied = applyUpdates([original], [staged], [{ ...original }]);
  assert.deepEqual(Array.from(applied.items[0].knownBy), ['Hana']);
  assert.equal(applied.updated, 1);

  const concurrentEdit = { ...original, fact: 'A is not a mage.', manualEdited: true };
  const preserved = applyUpdates([original], [staged], [concurrentEdit]);
  assert.equal(preserved.items[0].fact, 'A is not a mage.');
  assert.equal(preserved.items[0].manualEdited, true);
  assert.equal(preserved.updated, 0);

  const deletedDuringScan = applyUpdates([original], [staged], []);
  assert.equal(deletedDuringScan.items.length, 0);
  assert.equal(deletedDuringScan.updated, 0);
});

test('WKW extraction prompt requires atomic facts and separates rumours from underlying claims', () => {
  const prefixStart = source.indexOf('const EPISTEMIC_PREFIX = ');
  const prefixEnd = source.indexOf('\n\nfunction buildWkwExtractionPrompt', prefixStart);
  assert.ok(prefixStart >= 0 && prefixEnd > prefixStart);
  const epistemicPrefix = vm.runInNewContext(
    source.slice(prefixStart, prefixEnd) + '\nEPISTEMIC_PREFIX;',
    { String },
  );
  const buildPrompt = loadFunction('buildWkwExtractionPrompt', 'estimateWkwTokens', {
    String, JSON, EPISTEMIC_PREFIX: epistemicPrefix,
  });
  const prompt = buildPrompt(
    'The transcript reveals one detail.',
    ['Hana Kumagai'],
    ['Hana Kumagai', 'Julian Cross'],
    [],
    '',
  );
  assert.match(prompt, /each item\.fact one independently knowable proposition/i);
  assert.match(prompt, /Never mark a compound fact as known because the evidence supports only one clause/i);
  assert.match(prompt, /Separate a rumour or belief from the underlying proposition/i);
  assert.match(prompt, /Do not mark the underlying claim as true or known unless the transcript independently establishes it/i);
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
    wkwRuntime: { lorebookPeople: [] },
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

test('unambiguous Lorebook aliases resolve to one canonical story character', () => {
  const getRoster = loadFunction('getKnownChatCharacters', 'scanScenePresence', {
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: names => [...new Set(names)],
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    getActiveContext: () => ({
      name1: 'User', name2: 'Narrator Card', characterName: 'Narrator Card',
      characters: [], groups: [],
    }),
    getActiveGroup: () => null,
    getChatMemory: () => ({ tiers: { wiki: [] } }),
    getActiveChat: () => [{ name: 'Kaito', mes: 'Kaito entered the room.' }],
    textContainsTerm: (text, term) => text.includes(term),
    wkwRuntime: { lorebookPeople: [{ name: 'Kaito Ogasawara', aliases: ['Kaito'] }] },
    Map, String,
  });
  assert.deepEqual(Array.from(getRoster()), ['Kaito Ogasawara']);
});

test('active group members are included in the story roster even before they speak', () => {
  const getRoster = loadFunction('getKnownChatCharacters', 'scanScenePresence', {
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: names => [...new Set(names)],
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    getActiveContext: () => ({
      name1: 'User',
      name2: 'Narrator Card',
      characterId: 0,
      characters: [
        { name: 'Hana Kumagai', avatar: 'hana.png' },
        { name: 'Oskar Wennerholm', avatar: 'oskar.png' },
      ],
      groups: [],
      groupId: 'group-1',
    }),
    getActiveGroup: () => ({ members: ['hana.png', 'oskar.png'] }),
    getChatMemory: () => ({ tiers: { wiki: [] } }),
    getActiveChat: () => [{ name: 'Narrator Card', mes: 'The room is quiet.' }],
    textContainsTerm: (text, term) => text.includes(term),
    wkwRuntime: { lorebookPeople: [] },
    Map, String,
  });
  assert.deepEqual(Array.from(getRoster()), ['Hana Kumagai', 'Oskar Wennerholm']);
});

test('active lorebook roster includes only explicitly person-classified entries', async () => {
  const start = source.indexOf('async function refreshWkwLorebookPeople(');
  const end = source.indexOf('\nfunction getKnownChatCharacters(', start);
  assert.ok(start >= 0 && end > start);
  const refresh = vm.runInNewContext(source.slice(start, end) + '\nrefreshWkwLorebookPeople;', {
    getActiveContext: () => ({}),
    getActiveWkwLorebookNames: () => ['Active Story Book'],
    loadWorldInfo: async () => ({
      entries: {
        1: { uid: 1, comment: 'Kaito Ogasawara', extensions: { entityType: 'character' }, content: 'A dueling champion.' },
        2: { uid: 2, comment: 'Lunmere Magic Academy', extensions: { entityType: 'organization' }, content: 'A school.' },
        3: { uid: 3, comment: 'Seraphine Rothwell', content: 'Category: person\nCouncil leader.' },
        4: { uid: 4, comment: '[NPC] Inés Valdivieso', content: 'Prefect.' },
      },
    }),
    wkwRuntime: { lorebookPeople: [], lorebookScopeSig: '' },
    normalizeName: value => String(value || '').trim().toLowerCase(),
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    world_names: ['Active Story Book'],
    debugLog: () => {},
    Map, Set, String, Array, Promise,
  });
  const runtime = { lorebookPeople: [], lorebookScopeSig: '' };
  // The VM function closes over its own runtime object; inspect the returned roster.
  const people = await refresh();
  assert.deepEqual(Array.from(people.map(person => person.name)), [
    'Kaito Ogasawara', 'Seraphine Rothwell', 'Inés Valdivieso',
  ]);
});

test('WKW scene context preserves original message indices when blank messages are skipped', () => {
  assert.match(source, /\.map\(\(message, offset\) => \(\{ \.\.\.message, idx: sceneStart \+ offset \}\)\)/);
  assert.match(source, /\.filter\(message => !message\.is_system && String\(message\?\.mes \|\| ''\)\.trim\(\)\)/);
  assert.match(source, /message\.idx \+ 1/);
});

test('Unknown To contains only characters with affirmative evidence of not knowing', () => {
  const getUnknown = loadFunction('getWkwUnknownTo', 'buildWkwInjectionText', {
    normalizeName: value => String(value || '').trim().toLowerCase(),
    canonicalizeWkwCharacterNames: names => [...new Set(names)],
    resolveWkwRosterName: (value, roster) => roster.find(name => name.toLowerCase() === String(value).toLowerCase()) || null,
    normalizeWkwKnowledgeLedger: () => [],
    Set,
    Map,
  });
  const result = getUnknown({
    knownBy: ['Inés'],
    unknownTo: ['Lunmere Magic Academy'],
    knowledgeLedger: [
      { character: 'Julian Cross', state: 'unknown' },
      { character: 'Hana Kumagai', state: 'uncertain' },
    ],
  }, ['Inés', 'Julian Cross', 'Hana Kumagai']);
  assert.deepEqual(Array.from(result), ['Julian Cross']);
});

test('WKW strips non-person and card-title labels from legacy Known By records', () => {
  const start = source.indexOf('function getWkwChatData()');
  const end = source.indexOf('\nasync function saveWkwChatData', start);
  const block = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(block, /const characterRoster = getKnownChatCharacters\(\)/);
  assert.match(block, /const reconciledLedger = reconcileWkwLedgerWithRoster\(e, characterRoster\)/);
  assert.match(block, /unknownTo = knowledgeLedger\.filter\(entry => entry\.state === 'unknown'\)/);
});

test('WKW extraction rejects model-supplied names outside the person roster', () => {
  const start = source.indexOf('async function runWkwExtraction');
  const end = source.indexOf('async function commitWkwItemsIncrementally', start);
  const block = source.slice(start, end);
  assert.match(block, /normalizeWkwKnowledgeForRoster\(it, evidenceWindow, activeChat, allChars\)/);
  assert.doesNotMatch(block, /inferWkwDirectKnowledge\(/);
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

test('WKW knowledge events reject non-roster names and preserve unassessed characters', () => {
  const normalizeName = value => String(value || '').trim().toLowerCase();
  const canonicalizeWkwCharacterNames = names => [...new Set(names)];
  const resolveWkwRosterName = (value, roster) => roster.find(name => normalizeName(name) === normalizeName(value)) || null;
  const normalizeWkwKnowledgeLedger = (item, roster) => roster.map(character => ({
    character,
    state: item.knowledgeLedger?.find(entry => normalizeName(entry.character) === normalizeName(character))?.state || 'uncertain',
    history: item.knowledgeLedger?.find(entry => normalizeName(entry.character) === normalizeName(character))?.history || [],
    evidence: [],
  }));
  const validateWkwKnowledgeEvent = (event, roster, allowed) => {
    const character = resolveWkwRosterName(event.character, roster);
    const validIndexes = evidenceWindow.map(message => Number(message.idx) + 1);
    const quote = String(event.evidenceQuote || '').toLowerCase();
    const quoteSupported = evidenceWindow.some(message => String(message.mes ?? message.text ?? '').toLowerCase().includes(quote));
    if (!character || !validIndexes.includes(Number(event.sourceMsgIdx?.[0])) || !quote || !quoteSupported) return { valid: false, reason: 'invalid evidence' };
    return { valid: true, event: { ...event, character, atMessageIdx: Math.max(...event.sourceMsgIdx) } };
  };
  const applyWkwKnowledgeEvents = (ledger, events, roster, allowed) => {
    const next = normalizeWkwKnowledgeLedger({ knowledgeLedger: ledger }, roster);
    const rejected = [];
    for (const event of events) {
      const checked = validateWkwKnowledgeEvent(event, roster, allowed);
      if (!checked.valid) { rejected.push({ event, reason: checked.reason }); continue; }
      const entry = next.find(item => item.character === checked.event.character);
      entry.state = checked.event.state;
      entry.history = [checked.event];
    }
    return { ledger: next, rejected };
  };
  const normalize = loadFunction('normalizeWkwKnowledgeForRoster', 'getWkwChatData', {
    normalizeName, canonicalizeWkwCharacterNames, resolveWkwRosterName,
    normalizeWkwKnowledgeLedger, applyWkwKnowledgeEvents,
    getWkwSourceRefsForItem: () => [],
    isPlainObj: value => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    deepClone: value => JSON.parse(JSON.stringify(value)),
    WKW_KNOWLEDGE_STATES: new Set(['known', 'suspected', 'unknown', 'uncertain']),
    Map, Set, Number, String, Array, Math, JSON,
  });
  const activeChat = [{ name: 'Narrator', mes: 'Julian was directly told a private fact.' }];
  const batch = [{ idx: 0, text: activeChat[0].mes }];
  const result = normalize({
    fact: 'A private fact',
    knowledgeEvents: [
      { character: 'Julian Cross', state: 'known', method: 'direct', confidence: 0.9, rationale: 'Explicitly addressed.', evidenceQuote: 'Julian was directly told a private fact.', sourceMsgIdx: [1] },
      { character: 'Lunmere Magic Academy', state: 'known', method: 'direct', confidence: 1, rationale: 'Not a person.', evidenceQuote: 'Julian was directly told a private fact.', sourceMsgIdx: [1] },
    ],
  }, batch, activeChat, ['Inés', 'Julian Cross', 'Seraphine Rothwell']);
  assert.deepEqual(Array.from(result.knownBy), ['Julian Cross']);
  assert.deepEqual(Array.from(result.unknownTo), []);
  assert.deepEqual(Array.from(result.uncertain), ['Inés', 'Seraphine Rothwell']);
  assert.equal(result.rejectedKnowledgeEvents.length, 1);
});

test('WKW full scan uses roster-normalized knowledge instead of trusting model unknownTo', () => {
  const start = source.indexOf('async function runWkwFullChatScan');
  const end = source.indexOf('async function', start + 20);
  const block = source.slice(start, end);
  assert.match(block, /normalizeWkwKnowledgeForRoster\(it, evidenceWindow, activeChat, allChars\)/);
  assert.doesNotMatch(block, /separateKnownUnknown\(knownBy, unknownTo\)/);
});

test('WKW full-chat retry maps transcript message indices to filtered candidate offsets', () => {
  const getOffset = loadFunction('getWkwCandidateOffset', 'waitForWkwScanVisibility', {
    Number,
  });
  const candidates = [
    { idx: 0, text: 'first' },
    { idx: 3, text: 'second' },
    { idx: 6, text: 'third' },
    { idx: 9, text: 'fourth' },
  ];
  assert.equal(getOffset(candidates, 0), 0);
  assert.equal(getOffset(candidates, 6), 2);
  assert.equal(getOffset(candidates, 9), 3);
  assert.equal(getOffset(candidates, 7), -1);

  // The retry must slice from the candidate offset, not the original chat index.
  const retryStart = getOffset(candidates, 6);
  assert.deepEqual(
    Array.from(candidates.slice(retryStart), item => item.idx),
    [6, 9],
  );
});

test('WKW background visibility wait exits when the chat changes', async () => {
  const runtime = {
    _visibilityHidden: true,
    chatEpoch: 4,
    scanRunId: 12,
    activeAbortController: null,
  };
  const wait = loadFunction('waitForWkwScanVisibility', 'runWkwFullChatScan', {
    wkwRuntime: runtime,
    setTimeout: callback => {
      runtime.chatEpoch++;
      callback();
      return 1;
    },
    Promise,
  });
  assert.equal(await wait(4, 12), false);
});

test('WKW background visibility wait exits when its scan is aborted', async () => {
  const controller = { signal: { aborted: false } };
  const runtime = {
    _visibilityHidden: true,
    chatEpoch: 4,
    scanRunId: 12,
    activeAbortController: controller,
  };
  const wait = loadFunction('waitForWkwScanVisibility', 'runWkwFullChatScan', {
    wkwRuntime: runtime,
    setTimeout: callback => {
      controller.signal.aborted = true;
      callback();
      return 1;
    },
    Promise,
  });
  assert.equal(await wait(4, 12), false);
});

test('WKW background visibility wait resumes normally when the page becomes visible', async () => {
  const runtime = {
    _visibilityHidden: true,
    chatEpoch: 4,
    scanRunId: 12,
    activeAbortController: null,
  };
  const wait = loadFunction('waitForWkwScanVisibility', 'runWkwFullChatScan', {
    wkwRuntime: runtime,
    setTimeout: callback => {
      runtime._visibilityHidden = false;
      callback();
      return 1;
    },
    Promise,
  });
  assert.equal(await wait(4, 12), true);
});


test('WKW scene presence ignores unrelated nearby actions and clears explicit departures', () => {
  const roster = ['Inés Valdivieso', 'Julian Cross'];
  let messages = [{ name: 'Narrator', mes: 'Inés Valdivieso entered the room. Julian Cross was across town.' }];
  const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
    getActiveContext: () => ({}),
    getActiveChat: () => messages,
    getKnownChatCharacters: () => roster,
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    resolveWkwRosterName: (value, roster) => {
      const key = String(value || '').trim().toLowerCase();
      const exact = roster.find(name => name.toLowerCase() === key);
      if (exact) return exact;
      const partial = roster.filter(name => name.toLowerCase().startsWith(key + ' '));
      return partial.length === 1 ? partial[0] : null;
    },
    escapeRegex: value => String(value),
    String, Math, RegExp,
  });
  assert.deepEqual(Array.from(getPresent(8).presentChars), ['Inés Valdivieso']);

  messages = [{ name: 'Narrator', mes: 'Julian Cross entered the room.' }];
  assert.deepEqual(Array.from(getPresent(8).presentChars), ['Julian Cross']);

  messages = [{ name: 'Narrator', mes: 'Julian Cross left the room.' }];
  assert.deepEqual(Array.from(getPresent(8).presentChars), []);
});


test('WKW recent scene mentions count as presence without requiring an action verb', () => {
  const roster = ['Seraphine Rothwell', 'Julian Cross'];
  const messages = [{
    name: 'Narrator',
    mes: 'Seraphine Rothwell turned toward Julian Cross and asked him a question.',
  }];
  const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
    getActiveContext: () => ({}),
    getActiveChat: () => messages,
    getKnownChatCharacters: () => roster,
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    resolveWkwRosterName: (value, names) => {
      const key = String(value || '').trim().toLowerCase();
      const exact = names.find(name => name.toLowerCase() === key);
      if (exact) return exact;
      const partial = names.filter(name => name.toLowerCase().startsWith(key + ' '));
      return partial.length === 1 ? partial[0] : null;
    },
    escapeRegex: value => String(value),
    String, Math, RegExp, Set,
  });
  assert.deepEqual(Array.from(getPresent(8).presentChars), roster);
});

test('WKW presence does not treat an unrelated use of “left” as a departure', () => {
  const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
    getActiveContext: () => ({}),
    getActiveChat: () => [{ name: 'Narrator', mes: 'Julian Cross left his coat by the door.' }],
    getKnownChatCharacters: () => ['Julian Cross'],
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    resolveWkwRosterName: (value, names) => names.find(name => name.toLowerCase() === String(value || '').toLowerCase()) || null,
    escapeRegex: value => String(value),
    String, Math, RegExp, Set,
  });
  assert.deepEqual(Array.from(getPresent(8).presentChars), ['Julian Cross']);
});

test('WKW presence excludes remembered and hypothetical mentions', () => {
  const roster = ['Julian Cross'];
  const messages = [{
    name: 'Narrator',
    mes: 'Seraphine remembered Julian Cross from school. If Julian were here, she would ask him.',
  }];
  const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
    getActiveContext: () => ({}),
    getActiveChat: () => messages,
    getKnownChatCharacters: () => roster,
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    resolveWkwRosterName: (value, names) => names.find(name => name.toLowerCase() === String(value || '').toLowerCase()) || null,
    escapeRegex: value => String(value),
    String, Math, RegExp, Set,
  });
  assert.deepEqual(Array.from(getPresent(8).presentChars), []);
});

test('WKW departure remains effective through later references until explicit re-entry', () => {
  const roster = ['Julian Cross'];
  const run = messages => {
    const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
      getActiveContext: () => ({}),
      getActiveChat: () => messages,
      getKnownChatCharacters: () => roster,
      toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
      normalizeName: value => String(value || '').trim().toLowerCase(),
      resolveWkwRosterName: (value, names) => names.find(name => name.toLowerCase() === String(value || '').toLowerCase()) || null,
    escapeRegex: value => String(value),
      String, Math, RegExp, Set,
    });
    return Array.from(getPresent(8).presentChars);
  };
  assert.deepEqual(run([
    { name: 'Narrator', mes: 'Julian Cross left the room.' },
    { name: 'Narrator', mes: 'Seraphine wondered where Julian Cross went.' },
  ]), []);
  assert.deepEqual(run([
    { name: 'Narrator', mes: 'Julian Cross left the room.' },
    { name: 'Narrator', mes: 'Julian Cross returned to the room.' },
  ]), roster);
});

test('WKW speaker self-departure removes that speaker from scene presence', () => {
  const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
    getActiveContext: () => ({}),
    getActiveChat: () => [{ name: 'Julian Cross', mes: 'I left the room.' }],
    getKnownChatCharacters: () => ['Julian Cross'],
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    resolveWkwRosterName: (value, names) => names.find(name => name.toLowerCase() === String(value || '').toLowerCase()) || null,
    escapeRegex: value => String(value),
    String, Math, RegExp, Set,
  });
  assert.deepEqual(Array.from(getPresent(8).presentChars), []);
});

test('WKW injection still hides a confirmed knower after explicit departure', () => {
  const roster = ['Julian Cross'];
  const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
    getActiveContext: () => ({}),
    getActiveChat: () => [{ name: 'Narrator', mes: 'Julian Cross left the room.' }],
    getKnownChatCharacters: () => roster,
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    resolveWkwRosterName: (value, names) => names.find(name => name.toLowerCase() === String(value || '').toLowerCase()) || null,
    escapeRegex: value => String(value),
    String, Math, RegExp, Set,
  });
  const present = getPresent(8).presentChars;
  const build = loadFunction('buildWkwInjectionText', 'normalizeWkwItem', {
    isPlainObj: value => Boolean(value) && typeof value === 'object' && !Array.isArray(value),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    estimateWkwTokens: value => Math.ceil(String(value || '').length / 3.5),
    EPISTEMIC_PREFIX: '[epistemic boundary]',
    Array, Set, String, Math,
  });
  const prompt = build([{
    fact: 'The vault contains the hidden archive.',
    knowledgeLedger: [{ character: 'Julian Cross', state: 'known' }],
  }], present, roster, {
    filterByPresentChars: true, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(prompt.includes('The vault contains the hidden archive.'), false);
});

test('WKW presence resolves unique first-name aliases but rejects ambiguous ones', () => {
  const resolveWkwRosterName = (value, roster) => {
    const key = String(value || '').trim().toLowerCase();
    if (!key) return null;
    const exact = roster.find(name => name.toLowerCase() === key);
    if (exact) return exact;
    const partial = roster.filter(name => name.toLowerCase().startsWith(key + ' '));
    return partial.length === 1 ? partial[0] : null;
  };
  const run = (roster, messages) => {
    const getPresent = loadFunction('getWkwPresentChars', 'canonicalizeWkwCharacterNames', {
      getActiveContext: () => ({}),
      getActiveChat: () => messages,
      getKnownChatCharacters: () => roster,
      resolveWkwRosterName,
      toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
      normalizeName: value => String(value || '').trim().toLowerCase(),
      escapeRegex: value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      String, Math, RegExp, Set,
    });
    return Array.from(getPresent(8).presentChars);
  };
  assert.deepEqual(run(
    ['Julian Cross'],
    [{ name: 'Narrator', mes: 'Julian entered the room.' }],
  ), ['Julian Cross']);
  assert.deepEqual(run(
    ['Julian Cross'],
    [{ name: 'Julian', mes: 'I am here.' }],
  ), ['Julian Cross']);
  assert.deepEqual(run(
    ['Julian Cross', 'Julian Smith'],
    [{ name: 'Narrator', mes: 'Julian entered the room.' }],
  ), []);
});


test('WKW existing-entry updates retain source refs from knowledge events in prior scene context', () => {
  const normalize = loadFunction('normalizeWkwKnowledgeForRoster', 'normalizeWkwKnowledgeLedger', {
    canonicalizeWkwCharacterNames: names => [...names],
    applyWkwKnowledgeEvents: () => ({
      ledger: [{ character: 'Julian Cross', state: 'known' }],
      rejected: [],
    }),
    getWkwSourceRefsForItem: (item, evidenceWindow) => {
      const raw = Array.isArray(item.sourceMsgIdx) ? item.sourceMsgIdx : [];
      const indexes = [...new Set([
        ...raw,
        ...(item.knowledgeEvents || []).flatMap(event => event.sourceMsgIdx || []),
      ])].map(value => Number(value) - 1);
      return indexes.filter(index => evidenceWindow.some(message => message.idx === index))
        .map(index => ({ key: 'message-' + index, sourceMsgIdx: index }));
    },
    WKW_KNOWLEDGE_STATES: new Set(['known', 'suspected', 'unknown', 'uncertain']),
    Array, Set, Number, String,
  });
  const evidenceWindow = [{ idx: 3, mes: 'Julian was told the private fact.' }];
  const activeChat = [null, null, null, evidenceWindow[0]];
  const result = normalize({
    fact: 'A private fact',
    knowledgeEvents: [{
      character: 'Julian Cross',
      state: 'known',
      sourceMsgIdx: [4],
      evidenceQuote: 'Julian was told the private fact.',
    }],
  }, evidenceWindow, activeChat, ['Julian Cross']);
  assert.deepEqual(Array.from(result.sourceMsgRefs, ref => ref.sourceMsgIdx), [3]);

  const runStart = source.indexOf('async function runWkwExtraction');
  const existingStart = source.indexOf('if (existingMatch) {', runStart);
  const existingEnd = source.indexOf('newItems.push({', existingStart);
  assert.ok(runStart >= 0 && existingStart > runStart && existingEnd > existingStart);
  const existingUpdate = source.slice(existingStart, existingEnd);
  assert.match(existingUpdate, /sourceMsgRefs:\s*normalizedKnowledge\.sourceMsgRefs/);
  assert.doesNotMatch(existingUpdate, /getWkwSourceRefsForItem\(it,\s*batch,\s*activeChat\)/);
});


test('WKW source normalization ignores whitespace, heading and formatting-only edits', () => {
  const normalize = loadFunction('normalizeWkwSourceText', 'buildWkwSourceRef', { String });
  const build = loadFunction('buildWkwSourceRef', 'getWkwSourceRefsForItem', {
    normalizeWkwSourceText: normalize,
    hashString: value => String(value),
    String, Boolean, JSON, Array,
  });
  const first = {
    name: 'Narrator', is_user: false, send_date: '2026-12-20',
    mes: '## Scene Header\n**Julian**   told her the secret.',
  };
  const formatted = {
    name: 'Narrator', is_user: false, send_date: '2026-12-21',
    mes: '<h2>Scene Header</h2><p><strong>Julian</strong> told her the secret.</p>',
  };
  const firstRef = build(first, 0, [first]);
  const formattedRef = build(formatted, 0, [formatted]);
  assert.equal(normalize(first.mes), normalize(formatted.mes));
  assert.equal(firstRef.key, formattedRef.key);
  assert.equal(firstRef.textHash, formattedRef.textHash);

  const semanticEdit = { ...formatted, mes: '<h2>Scene Header</h2><p>Julian did not tell her the secret.</p>' };
  assert.notEqual(firstRef.key, build(semanticEdit, 0, [semanticEdit]).key);
});

test('WKW source identity keeps identical repeated messages distinct', () => {
  const normalize = loadFunction('normalizeWkwSourceText', 'buildWkwSourceRef', { String });
  const build = loadFunction('buildWkwSourceRef', 'getWkwSourceRefsForItem', {
    normalizeWkwSourceText: normalize,
    hashString: value => String(value),
    String, Boolean, JSON, Array,
  });
  const first = { name: 'Narrator', mes: 'Julian told her the secret.' };
  const second = { ...first, send_date: 'later' };
  const chat = [first, second];
  const firstRef = build(first, 0, chat);
  const secondRef = build(second, 1, chat);
  assert.notEqual(firstRef.key, secondRef.key);

  const afterDeletingFirst = [{ ...second }];
  const shiftedSecondRef = build(afterDeletingFirst[0], 0, afterDeletingFirst);
  assert.notEqual(secondRef.key, shiftedSecondRef.key);
});

test('WKW source-history reconciliation tolerates formatting-only evidence edits', () => {
  const normalize = loadFunction('normalizeWkwSourceText', 'buildWkwSourceRef', { String });
  const build = loadFunction('buildWkwSourceRef', 'getWkwSourceRefsForItem', {
    normalizeWkwSourceText: normalize,
    hashString: value => String(value),
    String, Boolean, JSON, Array,
  });
  const hydrate = loadFunction('hydrateWkwHistorySourceRefs', 'reconcileWkwSourceRefs', {
    buildWkwSourceRef: build,
    normalizeWkwSourceText: normalize,
    Array, Map, Set, Number, String, Math,
  });
  const originalChat = [{
    name: 'Narrator', send_date: 'old',
    mes: '## Disclosure\n**Julian** told her the secret.',
  }];
  const editedChat = [{
    name: 'Narrator', send_date: 'new',
    mes: '<h2>Disclosure</h2><p><strong>Julian</strong> told her the secret.</p>',
  }];
  const originalRef = build(originalChat[0], 0, originalChat);
  const currentRef = build(editedChat[0], 0, editedChat);
  assert.equal(originalRef.key, currentRef.key);

  const item = {
    evidence: { sourceMsgRefs: [originalRef] },
    knowledgeLedger: [{
      character: 'Julian Cross',
      history: [{
        state: 'known',
        sourceMsgIdx: [1],
        atMessageIdx: 1,
        evidenceQuote: '**Julian** told her the secret.',
      }],
    }],
  };
  const hydrated = hydrate(item, editedChat, new Map([[currentRef.key, currentRef]]));
  assert.equal(hydrated.invalidated, false);
});

test('WKW source reconciliation invalidates an entry when any supporting message changes', () => {
  const reconcile = loadFunction('reconcileWkwSourceRefs', 'reconcileWkwOnMessageChange', {
    Number, Array, Math,
  });
  const refs = [
    { key: 'fact-origin', sourceMsgIdx: 1 },
    { key: 'later-disclosure', sourceMsgIdx: 6 },
  ];
  const currentByKey = new Map([
    ['fact-origin', { key: 'fact-origin', sourceMsgIdx: 1 }],
  ]);
  const result = reconcile(refs, currentByKey);
  assert.equal(result.invalidated, true);
  assert.deepEqual(Array.from(result.stale, ref => ref.key), ['later-disclosure']);
  assert.deepEqual(Array.from(result.kept, ref => ref.key), ['fact-origin']);
  assert.equal(result.rewindTo, 1);

  const unchanged = reconcile(refs, new Map(refs.map(ref => [ref.key, ref])));
  assert.equal(unchanged.invalidated, false);
  assert.equal(unchanged.kept.length, 2);

  const start = source.indexOf('async function reconcileWkwOnMessageChange');
  const end = source.indexOf('\nasync function reconcileWkwOnSwipe', start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /if \(reconciled\.invalidated\)[\s\S]*?continue;/);
  assert.match(block, /earliestStaleIdx = Math\.min\(earliestStaleIdx, hydrated\.rewindTo\)/);
});


test('WKW reconciliation backfills missing legacy event refs from exact evidence quotes', () => {
  const hydrate = loadFunction('hydrateWkwHistorySourceRefs', 'reconcileWkwSourceRefs', {
    buildWkwSourceRef: (message, index) => message
      ? { key: 'message-' + index, sourceMsgIdx: index }
      : null,
    Array, Map, Set, Number, String, Math,
  });
  const originRef = { key: 'message-0', sourceMsgIdx: 0 };
  const activeChat = [
    { name: 'Narrator', mes: 'The private fact was established.' },
    { name: 'Narrator', mes: 'A transition.' },
    { name: 'Narrator', mes: 'Another transition.' },
    { name: 'Narrator', mes: 'More scene text.' },
    { name: 'Narrator', mes: 'Still more scene text.' },
    { name: 'Narrator', mes: 'Julian told her the secret.' },
  ];
  const item = {
    evidence: { sourceMsgRefs: [originRef] },
    knowledgeLedger: [{
      character: 'Julian Cross',
      history: [{
        state: 'known',
        sourceMsgIdx: [6],
        atMessageIdx: 6,
        evidenceQuote: 'Julian told her the secret.',
      }],
    }],
  };
  const currentByKey = new Map([
    [originRef.key, originRef],
  ]);
  const hydrated = hydrate(item, activeChat, currentByKey);
  assert.equal(hydrated.invalidated, false);
  assert.equal(hydrated.changed, true);
  assert.deepEqual(Array.from(hydrated.sourceMsgRefs, ref => ref.sourceMsgIdx), [0, 5]);
  assert.deepEqual(Array.from(item.knowledgeLedger[0].history[0].sourceMsgIdx), [6]);

  const afterDeletion = hydrate(item, activeChat.slice(0, 5), currentByKey);
  assert.equal(afterDeletion.invalidated, true);
  assert.equal(afterDeletion.rewindTo, 0);
});

test('WKW reconciliation does not re-anchor a previously tracked deleted disclosure to a repeated quote', () => {
  const hydrate = loadFunction('hydrateWkwHistorySourceRefs', 'reconcileWkwSourceRefs', {
    buildWkwSourceRef: (message, index) => message
      ? { key: 'message-' + index, sourceMsgIdx: index }
      : null,
    Array, Map, Set, Number, String, Math,
  });
  const originRef = { key: 'message-0', sourceMsgIdx: 0 };
  const deletedDisclosureRef = { key: 'old-disclosure-key', sourceMsgIdx: 5 };
  const item = {
    evidence: { sourceMsgRefs: [originRef, deletedDisclosureRef] },
    knowledgeLedger: [{
      history: [{
        state: 'known',
        sourceMsgIdx: [6],
        atMessageIdx: 6,
        evidenceQuote: 'Julian told her the secret.',
      }],
    }],
  };
  const activeChat = [
    { name: 'Narrator', mes: 'The private fact was established.' },
    { name: 'Narrator', mes: 'Julian told her the secret.' },
  ];
  const currentByKey = new Map([
    [originRef.key, originRef],
    ['message-1', { key: 'message-1', sourceMsgIdx: 1 }],
  ]);
  const hydrated = hydrate(item, activeChat, currentByKey);
  assert.equal(hydrated.invalidated, true);
});


test('WKW legacy source backfill rejects duplicate evidence quotes', () => {
  const hydrate = loadFunction('hydrateWkwHistorySourceRefs', 'reconcileWkwSourceRefs', {
    buildWkwSourceRef: (message, index) => message
      ? { key: 'message-' + index, sourceMsgIdx: index }
      : null,
    Array, Map, Set, Number, String, Math,
  });
  const originRef = { key: 'message-0', sourceMsgIdx: 0 };
  const repeatedQuote = 'Julian told her the secret.';
  const activeChat = [
    { name: 'Narrator', mes: 'The private fact was established.' },
    { name: 'Narrator', mes: repeatedQuote },
    { name: 'Narrator', mes: repeatedQuote },
  ];
  const item = {
    evidence: { sourceMsgRefs: [originRef] },
    knowledgeLedger: [{
      history: [{
        state: 'known',
        sourceMsgIdx: [6],
        atMessageIdx: 6,
        evidenceQuote: repeatedQuote,
      }],
    }],
  };
  const hydrated = hydrate(item, activeChat, new Map([[originRef.key, originRef]]));
  assert.equal(hydrated.invalidated, true);
});


test('WKW reconciliation persists source-ref backfills and re-indexed history', () => {
  const hydrate = loadFunction('hydrateWkwHistorySourceRefs', 'reconcileWkwSourceRefs', {
    buildWkwSourceRef: (message, index) => message
      ? { key: 'message-' + index, sourceMsgIdx: index }
      : null,
    Array, Map, Set, Number, String, Math,
  });
  const originRef = { key: 'message-0', sourceMsgIdx: 0 };
  const disclosureRef = { key: 'message-5', sourceMsgIdx: 5 };
  const activeChat = [
    { name: 'Narrator', mes: 'Origin.' },
    { name: 'Narrator', mes: 'Julian told her the secret.' },
  ];
  const item = {
    evidence: { sourceMsgRefs: [originRef, disclosureRef] },
    knowledgeLedger: [{
      history: [{
        state: 'known',
        sourceMsgIdx: [6],
        atMessageIdx: 6,
        evidenceQuote: 'Julian told her the secret.',
      }],
    }],
  };
  const currentByKey = new Map([
    [originRef.key, originRef],
    [disclosureRef.key, { key: 'message-1', sourceMsgIdx: 1 }],
  ]);
  const hydrated = hydrate(item, activeChat, currentByKey);
  assert.equal(hydrated.invalidated, false);
  assert.equal(hydrated.changed, true);
  assert.deepEqual(Array.from(item.knowledgeLedger[0].history[0].sourceMsgIdx), [2]);
  assert.equal(item.knowledgeLedger[0].history[0].atMessageIdx, 2);

  const start = source.indexOf('async function reconcileWkwOnMessageChange');
  const end = source.indexOf('\nasync function reconcileWkwOnSwipe', start);
  const block = source.slice(start, end);
  assert.match(block, /if \(hydrated\.changed\)\s*\{\s*changed = true;/);
});


test('WKW mutation reconciliation clears injected knowledge when reconciliation fails', () => {
  const start = source.indexOf('async function reconcileWkwOnMessageChange');
  const end = source.indexOf('\nasync function reconcileWkwOnSwipe', start);
  assert.ok(start >= 0 && end > start);
  const reconcile = source.slice(start, end);
  assert.match(reconcile, /catch \(err\) \{ Object\.assign\(mem, previous\); try \{ clearWkwInjectedPrompt\(\); \}/);

  const handlersStart = source.indexOf('if (evTypes.MESSAGE_DELETED)');
  const handlersEnd = source.indexOf('for (const [evName, fn] of wkwHandlers)', handlersStart);
  assert.ok(handlersStart >= 0 && handlersEnd > handlersStart);
  const handlers = source.slice(handlersStart, handlersEnd);
  assert.equal((handlers.match(/recordWkwDebugEditFailure\(/g) || []).length, 4);
  for (const trigger of ['message-deleted', 'message-swiped', 'message-swipe-deleted', 'message-updated']) {
    assert.ok(handlers.includes(`recordWkwDebugEditFailure('${trigger}'`), 'debug records ' + trigger + ' failures');
  }
});


test('WKW extraction rejects facts without verifiable source references', () => {
  const hasEvidence = loadFunction('hasWkwSourceEvidence', 'runWkwExtraction', {
    Array, String,
  });
  assert.equal(hasEvidence({ sourceMsgRefs: [] }), false);
  assert.equal(hasEvidence({ sourceMsgRefs: [{ sourceMsgIdx: 2 }] }), false);
  assert.equal(hasEvidence({ sourceMsgRefs: [{ key: '' }] }), false);
  assert.equal(hasEvidence({ sourceMsgRefs: [{ key: 'message-key', sourceMsgIdx: 2 }] }), true);

  const runStart = source.indexOf('async function runWkwExtraction');
  const guardAt = source.indexOf('if (!hasWkwSourceEvidence(normalizedKnowledge)) {', runStart);
  const matchAt = source.indexOf('const existingMatch =', runStart);
  assert.ok(runStart >= 0 && guardAt > runStart && matchAt > guardAt);
});


test('WKW prompt injection respects present-knower filtering and explicit visibility settings', () => {
  const build = loadFunction('buildWkwInjectionText', 'normalizeWkwItem', {
    isPlainObj: value => Boolean(value) && typeof value === 'object' && !Array.isArray(value),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    estimateWkwTokens: value => Math.ceil(String(value || '').length / 3.5),
    EPISTEMIC_PREFIX: '[epistemic boundary]',
    Array, Set, String, Math,
  });
  const items = [{
    fact: 'The vault contains the hidden archive.',
    knowledgeLedger: [
      { character: 'Julian Cross', state: 'known' },
      { character: 'Inés Valdivieso', state: 'unknown' },
      { character: 'Mara Chen', state: 'uncertain' },
    ],
  }];
  const roster = ['Julian Cross', 'Inés Valdivieso', 'Mara Chen'];

  const hidden = build(items, ['Inés Valdivieso'], roster, {
    filterByPresentChars: true, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(hidden.includes('The vault contains the hidden archive.'), false);

  const visibleToKnower = build(items, ['Julian Cross', 'Inés Valdivieso'], roster, {
    filterByPresentChars: true, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(visibleToKnower.includes('The vault contains the hidden archive.'), true);
  assert.equal(visibleToKnower.includes('Confirmed Known By: Julian Cross'), true);
  assert.equal(visibleToKnower.includes('Explicitly Unknown: Inés Valdivieso'), true);
  assert.equal(visibleToKnower.includes('Do not transfer this knowledge'), true);

  const unfiltered = build(items, ['Inés Valdivieso'], roster, {
    filterByPresentChars: false, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(unfiltered.includes('The vault contains the hidden archive.'), true);
});


test('WKW prompt cache signature changes for every rendered knowledge-state field', () => {
  const signature = loadFunction('buildWkwPromptItemsSignature', 'injectWkwPrompt', {
    hashString: value => value,
    JSON, Array, String, Boolean,
  });
  const base = [{
    id: 'fact-1',
    fact: 'A secret fact',
    manualEdited: false,
    knowledgeLedger: [{
      character: 'Julian Cross',
      state: 'uncertain',
      legacyClaim: 'known',
    }],
  }];
  const changedLegacyClaim = [{
    ...base[0],
    knowledgeLedger: [{ ...base[0].knowledgeLedger[0], legacyClaim: 'unknown' }],
  }];
  const changedState = [{
    ...base[0],
    knowledgeLedger: [{ ...base[0].knowledgeLedger[0], state: 'known' }],
  }];
  const changedFact = [{ ...base[0], fact: 'A corrected secret fact' }];
  assert.notEqual(signature(base), signature(changedLegacyClaim));
  assert.notEqual(signature(base), signature(changedState));
  assert.notEqual(signature(base), signature(changedFact));
  assert.equal(signature(base), signature([{ ...base[0] }]));
});


test('WKW injection represents suspicion separately and never labels it as confirmed knowledge', () => {
  const build = loadFunction('buildWkwInjectionText', 'normalizeWkwItem', {
    isPlainObj: value => Boolean(value) && typeof value === 'object' && !Array.isArray(value),
    normalizeName: value => String(value || '').trim().toLowerCase(),
    toSafeInt: (value, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : fallback)),
    estimateWkwTokens: value => Math.ceil(String(value || '').length / 3.5),
    EPISTEMIC_PREFIX: '[strict boundary]',
    Array, Set, String, Math,
  });
  const items = [{
    fact: 'The seal is false.',
    knowledgeLedger: [
      { character: 'Julian Cross', state: 'suspected' },
      { character: 'Seraphine Rothwell', state: 'uncertain' },
    ],
  }];
  const roster = ['Julian Cross', 'Seraphine Rothwell'];
  const suspectedPresent = build(items, ['Julian Cross'], roster, {
    filterByPresentChars: true, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(suspectedPresent.includes('### Suspected Knowledge (not confirmed)'), true);
  assert.equal(suspectedPresent.includes('Suspected By (not confirmed): Julian Cross'), true);
  assert.equal(suspectedPresent.includes('Confirmed Known By: Julian Cross'), false);
  assert.equal(suspectedPresent.includes('The seal is false.'), true);

  const suspectedAbsent = build(items, ['Seraphine Rothwell'], roster, {
    filterByPresentChars: true, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(suspectedAbsent.includes('The seal is false.'), false);

  const suspectedUnfiltered = build(items, [], roster, {
    filterByPresentChars: false, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(suspectedUnfiltered.includes('### Suspected Knowledge (not confirmed)'), true);
  assert.equal(suspectedUnfiltered.includes('### Confirmed Knowledge'), false);

  const unknownOnly = [{
    fact: 'An unshared secret.',
    knowledgeLedger: [{ character: 'Seraphine Rothwell', state: 'uncertain' }],
  }];
  const hiddenEvenWhenUnfiltered = build(unknownOnly, [], ['Seraphine Rothwell'], {
    filterByPresentChars: false, hideUnknownFacts: true, maxTokenBudget: 0,
  });
  assert.equal(hiddenEvenWhenUnfiltered.includes('An unshared secret.'), false);
});

test('WKW manual editor exposes and persists a separate suspected-by field', () => {
  const settings = fs.readFileSync(require('node:path').join(__dirname, '..', 'settings.html'), 'utf8');
  assert.match(settings, /id="wkw-edit-suspectedby"/);
  assert.match(source, /getElementById\('wkw-edit-suspectedby'\)/);
  assert.match(source, /suspectedByInput/);
  assert.match(source, /state: known \? 'known' : \(suspected \? 'suspected'/);
});


test('WKW manual knowledge states remain mutually exclusive', () => {
  const separate = loadFunction('separateWkwKnowledgeStates', 'getDefaultWkwChatData', {
    dedupeNames: values => [...new Set((values || []).map(value => String(value).trim()).filter(Boolean))],
    normalizeName: value => String(value || '').trim().toLowerCase(),
    Set, Array, String,
  });
  const result = separate(
    ['Julian Cross'],
    ['Julian Cross', 'Mara Chen'],
    ['Mara Chen', 'Inés Valdivieso'],
  );
  assert.deepEqual(Array.from(result.knownBy), ['Julian Cross']);
  assert.deepEqual(Array.from(result.suspectedBy), []);
  assert.deepEqual(Array.from(result.unknownTo), ['Mara Chen', 'Inés Valdivieso']);
});


test('WKW prompt cache presence signature changes with roster and present-character changes', () => {
  const signature = loadFunction('buildWkwPromptPresenceSignature', 'injectWkwPrompt', {
    hashString: value => value,
    Array,
  });
  const roster = ['Julian Cross', 'Seraphine Rothwell'];
  const base = signature(['Julian Cross'], roster);
  assert.notEqual(base, signature(['Seraphine Rothwell'], roster));
  assert.notEqual(base, signature(['Julian Cross'], [...roster, 'Mara Chen']));
  assert.equal(base, signature(['Julian Cross'], [...roster].reverse()));
  assert.equal(base, signature(['Julian Cross'], roster.slice()));
});
