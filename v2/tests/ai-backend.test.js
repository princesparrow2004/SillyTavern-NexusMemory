import test from 'node:test';
import assert from 'node:assert/strict';
import { AiBackend } from '../extraction/ai-backend.js';
import { extractClaimsWithAi, aiReconcileParams } from '../extraction/ai-extractors.js';

function makeConfig(values = {}) {
    return {
        get(path) {
            return path.split('.').reduce((value, key) => value?.[key], values);
        },
    };
}

test('AI backend lists and resolves SillyTavern Connection Manager profiles', () => {
    const platform = {
        getContext: () => ({}),
        getExtensionSettings: () => ({
            connectionManager: {
                profiles: [{ id: 'profile-1', name: 'Test Provider', api: 'openai', model: 'test-model' }],
            },
        }),
    };
    const backend = new AiBackend({ platform, config: makeConfig({ ai: { connectionProfileId: 'profile-1' } }) });
    assert.equal(backend.getConnectionProfiles().length, 1);
    assert.equal(backend.resolveProfile().name, 'Test Provider');
    assert.equal(backend.getStatus().profile.id, 'profile-1');
});

test('AI backend connection test sends a small JSON request through the selected profile', async () => {
    const calls = [];
    const platform = {
        getContext: () => ({
            ConnectionManagerRequestService: {
                async sendRequest(profileId, messages, maxTokens, custom, overrides) {
                    calls.push({ profileId, messages, maxTokens, custom, overrides });
                    return '{"ok":true}';
                },
            },
        }),
        getExtensionSettings: () => ({
            connectionManager: {
                profiles: [{ id: 'profile-1', name: 'Test Provider', model: 'test-model' }],
            },
        }),
    };
    const backend = new AiBackend({
        platform,
        config: makeConfig({ ai: { enabled: true, connectionProfileId: 'profile-1', model: '', temperature: 0.2, maxTokens: 1600 } }),
    });
    const result = await backend.testConnection();
    assert.equal(result.ok, true);
    assert.equal(result.profile, 'Test Provider');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].profileId, 'profile-1');
    assert.equal(calls[0].maxTokens, 64);
});

test('AI connection test refuses to run without a selected profile', async () => {
    const backend = new AiBackend({
        platform: { getContext: () => ({ ConnectionManagerRequestService: { sendRequest: async () => '{"ok":true}' } }) },
        config: makeConfig({ ai: { enabled: true, connectionProfileId: '' } }),
    });
    await assert.rejects(() => backend.testConnection(), /Select a SillyTavern Connection Manager profile/);
});


test('missing Connection Manager profiles are invalid and never fabricated', async () => {
    const backend = new AiBackend({
        platform: {
            getContext: () => ({ ConnectionManagerRequestService: { sendRequest: async () => '{"ok":true}' } }),
            getExtensionSettings: () => ({ connectionManager: { profiles: [] } }),
        },
        config: makeConfig({ ai: { enabled: true, connectionProfileId: 'deleted-profile' } }),
    });
    assert.equal(backend.resolveProfile(), null);
    await assert.rejects(
        () => backend.generateJson({ messages: [{ role: 'user', content: 'test' }] }),
        /profile "deleted-profile" is missing or no longer available/i,
    );
});

test('AI provider requests receive the job AbortSignal', async () => {
    const controller = new AbortController();
    let receivedSignal = null;
    const backend = new AiBackend({
        platform: {
            getContext: () => ({
                ConnectionManagerRequestService: {
                    async sendRequest(profileId, messages, maxTokens, custom) {
                        receivedSignal = custom.signal;
                        return '{"ok":true}';
                    },
                },
            }),
            getExtensionSettings: () => ({
                connectionManager: { profiles: [{ id: 'profile-1', name: 'Test Provider' }] },
            }),
        },
        config: makeConfig({ ai: { enabled: true, connectionProfileId: 'profile-1' } }),
    });
    const result = await backend.generateJson({
        messages: [{ role: 'user', content: 'test' }],
        signal: controller.signal,
    });
    assert.deepEqual(result, { ok: true });
    assert.equal(receivedSignal, controller.signal);
});

test('aborted Connection Manager requests propagate cancellation without retrying', async () => {
    let calls = 0;
    const controller = new AbortController();
    const backend = new AiBackend({
        platform: {
            getContext: () => ({
                ConnectionManagerRequestService: {
                    async sendRequest(profileId, messages, maxTokens, custom) {
                        calls++;
                        const error = new Error('request aborted');
                        error.name = 'AbortError';
                        throw error;
                    },
                },
            }),
            getExtensionSettings: () => ({
                connectionManager: { profiles: [{ id: 'profile-1', name: 'Test Provider' }] },
            }),
        },
        config: makeConfig({ ai: { enabled: true, connectionProfileId: 'profile-1' } }),
    });
    await assert.rejects(
        () => backend.generateJson({ messages: [{ role: 'user', content: 'test' }], signal: controller.signal }),
        error => error.name === 'AbortError',
    );
    assert.equal(calls, 1);
});


test('AI ingestion toggle and rule fallback behavior are explicit', async () => {
    let calls = 0;
    const disabled = {
        generateJson: async () => { calls++; return { claims: [] }; },
        isFeatureEnabled: () => false,
        isAvailable: () => true,
    };
    const message = { name: 'Narrator', is_user: false, mes: 'Alice opened the gate.' };
    assert.equal(await extractClaimsWithAi(disabled, { message }), null);
    assert.equal(calls, 0);

    const fallbackEnabled = {
        config: makeConfig({ ai: { fallbackToRules: true } }),
        generateJson: async () => { calls++; throw new Error('provider unavailable'); },
        isFeatureEnabled: () => true,
        isAvailable: () => true,
    };
    assert.equal(await extractClaimsWithAi(fallbackEnabled, { message }), null);

    const fallbackDisabled = {
        config: makeConfig({ ai: { fallbackToRules: false } }),
        generateJson: async () => { throw new Error('provider unavailable'); },
        isFeatureEnabled: () => true,
        isAvailable: () => true,
    };
    assert.deepEqual(await extractClaimsWithAi(fallbackDisabled, { message }), []);
});

test('AI reconciliation toggle skips provider calls when disabled', async () => {
    let calls = 0;
    const params = { recordId: 'record-1', operation: 'update', proposed: { statement: 'new' } };
    const result = await aiReconcileParams({
        generateJson: async () => { calls++; return {}; },
        isFeatureEnabled: () => false,
        isAvailable: () => true,
    }, { record: { id: 'record-1' }, params });
    assert.equal(calls, 0);
    assert.equal(result, params);
});
