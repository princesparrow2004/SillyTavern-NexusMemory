import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createSillyTavernGenerationAdapter,
    createSillyTavernPlatformAdapter,
    createSillyTavernSettingsAdapter,
} from '../src/platform/sillytavern/context-adapter.js';

function makeContext(overrides = {}) {
    const handlers = new Map();
    const context = {
        chat: [{ name: 'Ari', mes: 'Hello', send_date: '2026-12-17T10:00:00Z' }],
        characters: [{ avatar: 'ari.png', name: 'Ari' }, { avatar: 'mira.png', name: 'Mira' }],
        groups: [],
        groupId: null,
        characterId: 0,
        chatId: 'ari-chat',
        getCurrentChatId: () => context.chatId,
        getThumbnailUrl: (_type, avatar) => '/thumbnail?type=avatar&file=' + avatar,
        eventSource: {
            on: (name, handler) => handlers.set(name, handler),
            off: name => handlers.delete(name),
        },
        eventTypes: {
            MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
            MESSAGE_SENT: 'MESSAGE_SENT',
            MESSAGE_EDITED: 'MESSAGE_EDITED',
            MESSAGE_DELETED: 'MESSAGE_DELETED',
            MESSAGE_SWIPED: 'MESSAGE_SWIPED',
            CHAT_CHANGED: 'CHAT_CHANGED',
            USER_MESSAGE_RENDERED: 'USER_MESSAGE_RENDERED',
            CHARACTER_MESSAGE_RENDERED: 'CHARACTER_MESSAGE_RENDERED',
        },
        extensionSettings: {},
        saveSettingsDebounced() { context.settingsSaved = (context.settingsSaved || 0) + 1; },
        saveChat() { context.chatSaved = (context.chatSaved || 0) + 1; },
        generateRaw: async args => JSON.stringify({ promptLength: String(args.prompt || '').length }),
        getTokenCountAsync: async text => String(text).length,
        ...overrides,
    };
    return { context, handlers };
}

test('solo context resolves the active character and read-only chat ID', () => {
    const { context } = makeContext();
    const adapter = createSillyTavernPlatformAdapter({ sillyTavern: { getContext: () => context } });
    assert.equal(adapter.getActiveScope().id, 'ari-chat');
    assert.deepEqual(adapter.getCharacterRoster(), [{
        id: 'ari.png',
        name: 'Ari',
        avatar: '/thumbnail?type=avatar&file=ari.png',
        avatarId: 'ari.png',
        nativeAvatarUrl: '/thumbnail?type=avatar&file=ari.png',
    }]);
    assert.equal(adapter.getTranscriptSnapshot().messages[0].text, 'Hello');
});

test('group context resolves only the active group members by avatar ID', () => {
    const { context } = makeContext({
        groupId: 'group-1',
        chatId: 'group-chat',
        characterId: undefined,
        groups: [{ id: 'group-1', chat_id: 'group-chat', members: ['mira.png'] }],
    });
    const adapter = createSillyTavernPlatformAdapter({ sillyTavern: { getContext: () => context } });
    assert.equal(adapter.getActiveScope().id, 'group-chat');
    assert.deepEqual(adapter.getCharacterRoster().map(character => character.name), ['Mira']);
});

test('extension settings persistence never invokes chat-save APIs', async () => {
    const { context } = makeContext();
    const adapter = createSillyTavernSettingsAdapter({ sillyTavern: { getContext: () => context } });
    assert.deepEqual(await adapter.read(), {});
    await adapter.write({ enabled: true, limit: 10 });
    assert.deepEqual(context.extensionSettings.nexus_memory_next, { enabled: true, limit: 10 });
    assert.equal(context.settingsSaved, 1);
    assert.equal(context.chatSaved || 0, 0);
});

test('generation adapter detects and blocks mutation of SillyTavern generation configuration', async () => {
    const { context } = makeContext();
    context.generation_settings = { temperature: 0.7, max_tokens: 2048 };
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    context.generateRaw = async args => {
        context.generation_settings.temperature = 0.1;
        return JSON.stringify({ ok: true, promptLength: String(args.prompt || '').length });
    };
    await assert.rejects(adapter.generateRaw({ prompt: 'test' }), error => {
        assert.equal(error.code, 'GENERATION_CONFIG_CHANGED');
        assert.ok(error.changedKeys.includes('context.generation_settings.temperature'));
        return true;
    });
    assert.equal(context.generation_settings.temperature, 0.1, 'guard detects rather than silently rewriting host settings');
});

test('generation adapter permits generation when host generation configuration remains unchanged', async () => {
    const { context } = makeContext();
    context.extensionSettings.connectionProfiles = { active: 'default' };
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    assert.equal(JSON.parse(await adapter.generateRaw({ prompt: 'safe' })).promptLength, 4);
    assert.deepEqual(context.extensionSettings.connectionProfiles, { active: 'default' });
});

test('generation adapter uses SillyTavern current API and token counter without provider hardcoding', async () => {
    const { context } = makeContext();
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    assert.deepEqual(adapter.getCapabilities(), { rawGeneration: true, directApiGeneration: true, connectionManager: false, connectionProfiles: 0, tokenCounting: true, structuredOutput: true });
    const result = await adapter.generateRaw({ prompt: 'test' });
    assert.equal(JSON.parse(result).promptLength, 4);
    assert.equal(await adapter.countTokens('hello'), 5);
});


test('generation adapter supports legacy positional generateRaw signature with explicit quiet flags', async () => {
    const { context } = makeContext();
    let received;
    context.generateRaw = async function(prompt, api, instruct, quietToLoud, systemPrompt, responseLength) {
        received = { prompt, api, instruct, quietToLoud, systemPrompt, responseLength };
        return 'positional-result';
    };
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    const result = await adapter.generateRaw({ prompt: 'user prompt', systemPrompt: 'system prompt', responseLength: 777, temperature: 0.4 });
    assert.equal(result, 'positional-result');
    assert.deepEqual(received, {
        prompt: 'user prompt', api: null, instruct: false, quietToLoud: false,
        systemPrompt: 'system prompt', responseLength: 777,
    });
});

test('generation adapter supports object-style generateRaw signature and sets quietToLoud false', async () => {
    const { context } = makeContext();
    let received;
    context.generateRaw = async args => { received = args; return 'object-result'; };
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    const result = await adapter.generateRaw({ prompt: 'user prompt', systemPrompt: 'system prompt', responseLength: 555, temperature: 0.6 });
    assert.equal(result, 'object-result');
    assert.equal(received.prompt, 'user prompt');
    assert.equal(received.systemPrompt, 'system prompt');
    assert.equal(received.responseLength, 555);
    assert.equal(received.temperature, 0.6);
    assert.equal(received.quietToLoud, false);
});


test('generation adapter discovers and calls a selected SillyTavern Connection Manager profile', async () => {
    const calls = [];
    const { context } = makeContext({
        extensionSettings: {
            connectionManager: {
                profiles: [{ id: 'profile-1', name: 'Story API', api: 'openai', model: 'story-model' }],
            },
        },
        ConnectionManagerRequestService: {
            async sendRequest(profileId, messages, maxTokens, options, overrides) {
                calls.push({ profileId, messages, maxTokens, options, overrides });
                return { choices: [{ message: { content: '{"records":[]}' } }] };
            },
        },
    });
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    assert.deepEqual(adapter.getConnectionProfiles(), [{
        id: 'profile-1', name: 'Story API', api: 'openai', model: 'story-model',
    }]);
    const result = await adapter.generateWithConnectionProfile('profile-1', {
        systemPrompt: 'Return JSON only.',
        prompt: 'Extract records.',
        responseLength: 900,
        temperature: 0.3,
    });
    assert.equal(result.choices[0].message.content, '{"records":[]}');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].profileId, 'profile-1');
    assert.deepEqual(calls[0].messages, [
        { role: 'system', content: 'Return JSON only.' },
        { role: 'user', content: 'Extract records.' },
    ]);
    assert.equal(calls[0].maxTokens, 900);
    assert.equal(calls[0].overrides.model, 'story-model');
    assert.equal(calls[0].options.stream, false);
});

test('generation adapter reports missing and empty Connection Manager profile responses explicitly', async () => {
    const { context } = makeContext({
        extensionSettings: { connectionManager: { profiles: [{ id: 'profile-1', name: 'Story API' }] } },
        ConnectionManagerRequestService: { sendRequest: async () => ({ choices: [] }) },
    });
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    await assert.rejects(
        () => adapter.generateWithConnectionProfile('missing', { prompt: 'test' }),
        /profile was not found/,
    );
    await assert.rejects(
        () => adapter.generateWithConnectionProfile('profile-1', { prompt: 'test' }),
        /returned an empty response/,
    );
});

test('generation adapter can test the selected Connection Manager profile', async () => {
    const { context } = makeContext({
        extensionSettings: { connectionManager: { profiles: [{ id: 'profile-1', name: 'Story API', model: 'story-model' }] } },
        ConnectionManagerRequestService: {
            sendRequest: async () => '{"ok":true}',
        },
    });
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    assert.deepEqual(await adapter.testConnection('profile-1'), {
        ok: true, profile: 'Story API', model: 'story-model',
    });
});


test('Connection Manager profile retries once when JSON response-format overrides are unsupported', async () => {
    const calls = [];
    const { context } = makeContext({
        extensionSettings: { connectionManager: { profiles: [{ id: 'profile-1', name: 'Story API' }] } },
        ConnectionManagerRequestService: {
            async sendRequest(profileId, messages, maxTokens, options, overrides) {
                calls.push({ profileId, overrides: structuredClone(overrides) });
                if (overrides.response_format) throw new Error('response_format is unsupported');
                return '{"records":[]}';
            },
        },
    });
    const adapter = createSillyTavernGenerationAdapter({ sillyTavern: { getContext: () => context } });
    const result = await adapter.generateWithConnectionProfile('profile-1', { prompt: 'Return records.' });
    assert.equal(result, '{"records":[]}');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].overrides.response_format, { type: 'json_object' });
    assert.equal(Object.hasOwn(calls[1].overrides, 'response_format'), false);
});


test('OpenAI-compatible direct backend sends model, messages, limits and authorization', async () => {
    const requests = [];
    const { context } = makeContext();
    const adapter = createSillyTavernGenerationAdapter({
        sillyTavern: { getContext: () => context },
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            return {
                ok: true, status: 200,
                text: async () => JSON.stringify({ choices: [{ message: { content: '{"records":[]}' } }] }),
            };
        },
    });
    const result = await adapter.generateWithDirectBackend({
        connectionMode: 'openai-compatible',
        endpointUrl: 'https://api.example.test/v1',
        model: 'example-model',
        apiKey: 'test-secret',
        temperature: 0.35,
        maxOutputTokens: 900,
    }, { systemPrompt: 'JSON only.', prompt: 'Extract.', jsonMode: true });
    assert.equal(result, '{"records":[]}');
    assert.equal(requests[0].url, 'https://api.example.test/v1/chat/completions');
    assert.equal(requests[0].options.headers.Authorization, 'Bearer test-secret');
    const body = JSON.parse(requests[0].options.body);
    assert.equal(body.model, 'example-model');
    assert.equal(body.max_tokens, 900);
    assert.equal(body.temperature, 0.35);
    assert.deepEqual(body.messages, [
        { role: 'system', content: 'JSON only.' },
        { role: 'user', content: 'Extract.' },
    ]);
    assert.deepEqual(body.response_format, { type: 'json_object' });
});

test('OpenAI-compatible direct backend retries without unsupported JSON response format', async () => {
    const bodies = [];
    const { context } = makeContext();
    const adapter = createSillyTavernGenerationAdapter({
        sillyTavern: { getContext: () => context },
        fetchImpl: async (_url, options) => {
            bodies.push(JSON.parse(options.body));
            if (bodies.length === 1) return { ok: false, status: 400, text: async () => 'response_format unsupported' };
            return { ok: true, status: 200, text: async () => '{"choices":[{"message":{"content":"ok"}}]}' };
        },
    });
    assert.equal(await adapter.generateWithDirectBackend({
        connectionMode: 'openai-compatible', endpointUrl: 'https://api.example.test/v1/chat/completions',
        model: 'model-a', apiKey: '', maxOutputTokens: 128,
    }, { prompt: 'PING' }), 'ok');
    assert.deepEqual(bodies[0].response_format, { type: 'json_object' });
    assert.equal(Object.hasOwn(bodies[1], 'response_format'), false);
});

test('Gemini REST direct backend builds system instruction and JSON generation payload', async () => {
    const requests = [];
    const { context } = makeContext();
    const adapter = createSillyTavernGenerationAdapter({
        sillyTavern: { getContext: () => context },
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            return {
                ok: true, status: 200,
                text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"records":[]}' }] } }] }),
            };
        },
    });
    const result = await adapter.generateWithDirectBackend({
        connectionMode: 'gemini-rest',
        endpointUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-test',
        apiKey: 'gemini-secret',
        temperature: 0.1,
        maxOutputTokens: 512,
    }, { systemPrompt: 'Use JSON.', prompt: 'Extract.', jsonMode: true });
    assert.equal(result, '{"records":[]}');
    assert.match(requests[0].url, /models\/gemini-test:generateContent\?key=gemini-secret/);
    const body = JSON.parse(requests[0].options.body);
    assert.deepEqual(body.systemInstruction.parts, [{ text: 'Use JSON.' }]);
    assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'Extract.' }] }]);
    assert.equal(body.generationConfig.maxOutputTokens, 512);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
});

test('configured direct connection test sends a plain-text ping and returns provider details', async () => {
    const { context } = makeContext();
    const adapter = createSillyTavernGenerationAdapter({
        sillyTavern: { getContext: () => context },
        fetchImpl: async (_url, options) => {
            const body = JSON.parse(options.body);
            assert.equal(body.response_format, undefined, 'connection test should not require JSON mode');
            return { ok: true, status: 200, text: async () => '{"choices":[{"message":{"content":"PONG"}}]}' };
        },
    });
    const result = await adapter.testConfiguredConnection({
        connectionMode: 'openai-compatible',
        endpointUrl: 'https://api.example.test/v1',
        model: 'test-model',
        apiKey: 'secret',
    });
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'openai-compatible');
    assert.equal(result.model, 'test-model');
    assert.equal(result.response, 'PONG');
});


test('Connection Manager connection test reports the selected profile model, never the direct API default', async () => {
    const { context } = makeContext({
        connectionProfiles: [{ id: 'managed-profile', name: 'Managed Profile', api: 'openai', model: 'profile-owned-model' }],
        ConnectionManagerRequestService: {
            async sendRequest(profileId, messages, responseLength, options, overrides) {
                assert.equal(profileId, 'managed-profile');
                assert.equal(overrides.model, 'profile-owned-model');
                assert.equal(options.stream, false);
                return { content: 'PONG' };
            },
        },
    });
    const adapter = createSillyTavernGenerationAdapter({
        sillyTavern: { getContext: () => context },
        fetchImpl: async () => { throw new Error('Direct fetch must not be used for Connection Manager mode'); },
    });
    const result = await adapter.testConfiguredConnection({
        connectionMode: 'connection-manager',
        connectionProfileId: 'managed-profile',
        model: 'gpt-4o-mini',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
    });
    assert.equal(result.profile, 'Managed Profile');
    assert.equal(result.model, 'profile-owned-model');
    assert.equal(result.response, 'PONG');
});
