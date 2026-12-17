import test from 'node:test';
import assert from 'node:assert/strict';
import { AiBackend } from '../extraction/ai-backend.js';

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
