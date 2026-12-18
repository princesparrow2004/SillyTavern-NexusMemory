import test from 'node:test';
import assert from 'node:assert/strict';
import {
    GenerationProviderRegistry,
    StructuredMemoryExtractor,
} from '../src/application/extraction/structured-memory-extractor.js';
import { MemoryTypeRegistry } from '../src/domain/memory-document.js';

function registryFor(response, calls = []) {
    const registry = new GenerationProviderRegistry();
    registry.register('active-platform', {
        async generateRaw(args) {
            calls.push(args);
            return typeof response === 'function' ? response(args) : response;
        },
        getCapabilities: () => ({ rawGeneration: true }),
    });
    return registry;
}

function settings(overrides = {}) {
    return {
        extraction: {
            enabled: true,
            providerId: 'active-platform',
            maxInputTokens: 12000,
            maxInputMessages: 50,
            maxOutputTokens: 500,
            maxRecordsPerRun: 20,
            maxRetries: 0,
            temperature: 0.2,
            categories: {
                entities: true, facts: true, events: true, relationships: true,
                characterStates: true, secrets: true, rules: true, chapters: true, recaps: true,
            },
            ...overrides,
        },
        prompts: { extraction: '' },
    };
}

function validFact(messageId = 'm1') {
    return {
        type: 'fact',
        title: 'The eastern gate is sealed',
        content: 'The eastern gate is sealed.',
        confidence: 0.95,
        sourceEvidence: [{ kind: 'direct_statement', messageId }],
        knowledge: { visibility: 'public', knownBy: [] },
    };
}

test('provider registry rejects invalid adapters and lists capabilities', () => {
    const providers = new GenerationProviderRegistry();
    assert.throws(() => providers.register('broken', {}), /generateRaw/);
    providers.register('active-platform', { generateRaw: async () => 'ok', getCapabilities: () => ({ json: false }) });
    assert.deepEqual(providers.list(), [{ id: 'active-platform', capabilities: { json: false } }]);
    assert.throws(() => providers.get('missing'), /No generation provider/);
});

test('extractor validates evidence and character knowledge before creating records', async () => {
    const response = JSON.stringify({
        records: [
            validFact('m1'),
            {
                type: 'knowledge_claim',
                title: 'Ari knows the route',
                content: 'Ari knows the hidden route.',
                confidence: 0.8,
                sourceEvidence: [{ kind: 'direct_statement', messageId: 'm2' }],
                knowledge: { visibility: 'character-specific', knownBy: ['ari'] },
            },
            { ...validFact('outside'), title: 'Unsupported evidence' },
            {
                type: 'fact',
                title: 'Invalid knowledge owner',
                content: 'Unknown character knows this.',
                confidence: 0.8,
                sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
                knowledge: { visibility: 'character-specific', knownBy: ['not-in-roster'] },
            },
        ],
    });
    const extractor = new StructuredMemoryExtractor({
        providers: registryFor(response),
        typeRegistry: new MemoryTypeRegistry(),
        getSettings: () => settings(),
        now: () => 100,
    });
    const result = await extractor.extract([
        { id: 'm1', name: 'Ari', text: 'The eastern gate is sealed.', isUser: false },
        { id: 'm2', name: 'Ari', text: 'I know the route.', isUser: false },
    ], { scopeId: 'story-a', characterRoster: [{ id: 'ari', name: 'Ari' }] });
    assert.equal(result.records.length, 2);
    assert.equal(result.records[0].knowledge.visibility, 'public');
    assert.deepEqual(result.records[1].knowledge.knownBy, ['ari']);
    assert.equal(result.warnings.length, 2);
});

test('selected messages are preserved while older non-selected context is trimmed', async () => {
    let promptPayload;
    const providers = registryFor(args => {
        promptPayload = JSON.parse(args.prompt.split('\n\n')[1]);
        return JSON.stringify({ records: [validFact('m2')] });
    });
    const extractor = new StructuredMemoryExtractor({
        providers,
        tokenCounter: async prompt => JSON.parse(prompt).messages.reduce((sum, message) => sum + message.text.length, 0),
        getSettings: () => settings({ maxInputTokens: 256, maxInputMessages: 10 }),
    });
    const result = await extractor.extract([
        { id: 'm1', name: 'Ari', text: 'x'.repeat(1000) },
        { id: 'm2', name: 'Ari', text: 'selected message' },
    ], { scopeId: 'story-a', selectedMessageIds: ['m2'] });
    assert.deepEqual(promptPayload.messages.map(message => message.id), ['m2']);
    assert.equal(result.inputMessages, 1);
    assert.equal(result.records.length, 1);
});

test('selected message missing from bounded input is a hard error', async () => {
    const extractor = new StructuredMemoryExtractor({
        providers: registryFor(JSON.stringify({ records: [] })),
        getSettings: () => settings({ maxInputMessages: 1 }),
    });
    await assert.rejects(
        extractor.extract([
            { id: 'm1', text: 'old' },
            { id: 'm2', text: 'new' },
        ], { scopeId: 'story-a', selectedMessageIds: ['m1'] }),
        error => error.code === 'EXTRACTION_SELECTED_MESSAGE_MISSING',
    );
});

test('disabled extraction and disabled categories do not call the provider', async () => {
    let calls = 0;
    const providers = registryFor(() => { calls += 1; return '{"records":[]}'; });
    const disabled = new StructuredMemoryExtractor({ providers, getSettings: () => settings({ enabled: false }) });
    assert.equal((await disabled.extract([{ id: 'm1', text: 'x' }], { scopeId: 'story-a' })).skipped, 'disabled');
    const noCategories = new StructuredMemoryExtractor({
        providers,
        getSettings: () => settings({ categories: Object.fromEntries(Object.keys(settings().extraction.categories).map(key => [key, false])) }),
    });
    assert.equal((await noCategories.extract([{ id: 'm1', text: 'x' }], { scopeId: 'story-a' })).skipped, 'no-categories-enabled');
    assert.equal(calls, 0);
});

test('provider failures retry only up to the configured limit', async () => {
    let calls = 0;
    const providers = registryFor(() => {
        calls += 1;
        if (calls < 3) throw new Error('temporary provider failure');
        return JSON.stringify({ records: [validFact('m1')] });
    });
    const extractor = new StructuredMemoryExtractor({
        providers,
        getSettings: () => settings({ maxRetries: 2, retryDelayMs: 100 }),
    });
    const result = await extractor.extract([{ id: 'm1', text: 'The gate is sealed.' }], { scopeId: 'story-a' });
    assert.equal(calls, 3);
    assert.equal(result.records.length, 1);
});

test('invalid provider JSON is rejected with a stable error code', async () => {
    const extractor = new StructuredMemoryExtractor({
        providers: registryFor('not json'),
        getSettings: () => settings(),
    });
    await assert.rejects(
        extractor.extract([{ id: 'm1', text: 'hello' }], { scopeId: 'story-a' }),
        error => error.code === 'EXTRACTION_INVALID_JSON',
    );
});


test('provider generation stops waiting after the configured timeout', async () => {
    const extractor = new StructuredMemoryExtractor({
        providers: registryFor(() => new Promise(() => {})),
        getSettings: () => settings({ timeoutMs: 1000 }),
    });
    await assert.rejects(
        extractor.extract([{ id: 'm1', text: 'The gate is sealed.' }], { scopeId: 'story-a' }),
        error => error.code === 'EXTRACTION_TIMEOUT',
    );
});


test('rejects scene and knowledge boundaries that name characters outside or on both sides of the roster', async () => {
    const sceneRecord = { ...validFact('m1'), scene: { activeCharacterIds: ['not-in-roster'] } };
    const contradictoryKnowledge = {
        ...validFact('m1'),
        knowledge: { visibility: 'character-specific', knownBy: ['ari'], notKnownBy: ['ari'], evidenceIds: ['m1'] },
    };
    const extractor = new StructuredMemoryExtractor({
        providers: registryFor(JSON.stringify({ records: [sceneRecord, contradictoryKnowledge] })),
        getSettings: () => settings(),
    });
    const result = await extractor.extract([{ id: 'm1', text: 'Ari enters the archive.' }], {
        scopeId: 'story-a',
        characterRoster: [{ id: 'ari', name: 'Ari' }],
    });
    assert.equal(result.records.length, 0);
    assert.equal(result.warnings.length, 2);
});


test('normalizes SillyTavern content blocks and OpenAI choice response envelopes', async () => {
    for (const response of [
        { content: [{ type: 'text', text: JSON.stringify({ records: [validFact('m1')] }) }] },
        { choices: [{ message: { content: [{ type: 'text', text: JSON.stringify({ records: [validFact('m1')] }) }] } }] },
        { candidates: [{ content: { parts: [{ text: JSON.stringify({ records: [validFact('m1')] }) }] } }] },
    ]) {
        const extractor = new StructuredMemoryExtractor({
            providers: registryFor(response),
            getSettings: () => settings(),
        });
        const result = await extractor.extract([{ id: 'm1', text: 'The gate is sealed.' }], { scopeId: 'story-a' });
        assert.equal(result.records.length, 1);
    }
});

test('empty generation payload reports a specific empty-response failure', async () => {
    const extractor = new StructuredMemoryExtractor({
        providers: registryFor({ content: [] }),
        getSettings: () => settings(),
    });
    await assert.rejects(
        extractor.extract([{ id: 'm1', text: 'hello' }], { scopeId: 'story-a' }),
        error => error.code === 'EXTRACTION_EMPTY_RESPONSE' && /empty response payload/.test(error.message),
    );
});


test('grounds a short extracted entity name in the canonical imported workspace index before saving', async () => {
    let payload;
    const providers = registryFor(args => {
        payload = JSON.parse(args.prompt.split(String.fromCharCode(10).repeat(2))[1]);
        return JSON.stringify({ records: [{
            type: 'entity', title: 'Celeste', content: 'Celeste speaks with the librarian.',
            confidence: 0.9, sourceEvidence: [{ kind: 'direct_statement', messageId: 'm1' }],
            knowledge: { visibility: 'public', knownBy: [] },
        }] });
    });
    const extractor = new StructuredMemoryExtractor({ providers, getSettings: () => settings() });
    const imported = {
        id: 'nif-celeste', type: 'entity', lifecycle: 'active', title: 'Celeste Rothwell',
        content: 'Younger daughter of House Rothwell.',
        metadata: { aliases: [], sourceKeys: ['celeste'], sourceScope: 'Lunmere Magic Academy' },
        extensions: { scenarioImporter: { originalNifRecord: {
            aliases: [], source_key: 'celeste', entity_references: [], participants: [], scope: 'Lunmere Magic Academy',
        } } },
    };
    const result = await extractor.extract([{ id: 'm1', text: 'Celeste speaks with the librarian.' }], {
        scopeId: 'active-chat-workspace', canonicalEntities: [imported],
    });
    assert.equal(payload.canonicalEntities[0].name, 'Celeste Rothwell');
    assert.equal(payload.canonicalEntities[0].source_key, 'celeste');
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].title, 'Celeste Rothwell');
    assert.ok(result.records[0].metadata.aliases.includes('Celeste'));
    assert.equal(result.records[0].metadata.canonicalEntityId, 'nif-celeste');
});
