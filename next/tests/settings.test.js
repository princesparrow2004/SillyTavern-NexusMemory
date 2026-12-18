import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings, SettingsRepository, settingsDefaults } from '../src/config/settings.js';

test('settings merge defaults with partial user configuration', () => {
    const settings = normalizeSettings({
        ingestion: { triggerEveryMessages: 9 },
        ica: { enabled: false },
    });
    assert.equal(settings.ingestion.triggerEveryMessages, 9);
    assert.equal(settings.ingestion.automatic, true);
    assert.equal(settings.ica.enabled, false);
    assert.equal(settings.ica.avatarSize, settingsDefaults.ica.avatarSize);
});

test('settings validate enums, clamp numeric limits and preserve independent toggles', () => {
    const settings = normalizeSettings({
        ingestion: { triggerMode: 'not-a-mode', triggerEveryMessages: 9999 },
        wkw: { enabled: false, triggerEveryMessages: 7 },
        retrieval: { minConfidence: 8 },
    });
    assert.equal(settings.ingestion.triggerMode, 'message-count');
    assert.equal(settings.ingestion.triggerEveryMessages, 500);
    assert.equal(settings.wkw.enabled, false);
    assert.equal(settings.wkw.triggerEveryMessages, 7);
    assert.equal(settings.retrieval.minConfidence, 1);
});

test('retrieval token subdivisions never exceed the total token budget', () => {
    const settings = normalizeSettings({
        retrieval: { maxTokens: 1000, staticTokens: 900, dynamicTokens: 900 },
    });
    assert.equal(settings.retrieval.staticTokens + settings.retrieval.dynamicTokens, 1000);
});

test('unknown extension namespaces survive settings normalization', () => {
    const settings = normalizeSettings({
        extensions: { customAdapter: { enabled: true, option: 'preserve' } },
    });
    assert.deepEqual(settings.extensions.customAdapter, { enabled: true, option: 'preserve' });
});

test('repository loads, persists updates and notifies subscribers with detached values', async () => {
    let stored = { ingestion: { triggerEveryMessages: 6 } };
    const adapter = {
        async read() { return structuredClone(stored); },
        async write(value) { stored = structuredClone(value); },
    };
    const repository = new SettingsRepository({ adapter });
    const loaded = await repository.load();
    assert.equal(loaded.ingestion.triggerEveryMessages, 6);
    const notifications = [];
    repository.subscribe(value => notifications.push(value));
    const updated = await repository.update({ ica: { enabled: false } });
    updated.ica.enabled = true;
    assert.equal(repository.get('ica.enabled'), false);
    assert.equal(notifications.length, 1);
    assert.equal(stored.ica.enabled, false);
});

test('a failed settings write does not permanently block later writes', async () => {
    let calls = 0;
    const adapter = {
        async read() { return {}; },
        async write() {
            calls += 1;
            if (calls === 1) throw new Error('temporary storage error');
        },
    };
    const repository = new SettingsRepository({ adapter });
    await repository.load();
    await assert.rejects(repository.update({ ica: { enabled: false } }), /temporary storage error/);
    await repository.update({ ica: { enabled: true } });
    assert.equal(calls, 2);
});


test('automatic raw-message safety lag defaults to four, supports zero, and clamps safely', () => {
    assert.equal(normalizeSettings().ingestion.autoExtractLagMessages, 4);
    assert.equal(normalizeSettings({ ingestion: { autoExtractLagMessages: 0 } }).ingestion.autoExtractLagMessages, 0);
    assert.equal(normalizeSettings({ ingestion: { autoExtractLagMessages: 999 } }).ingestion.autoExtractLagMessages, 100);
});

test('Lorebook direction supports memory-only, reverse and bidirectional modes', () => {
    assert.equal(normalizeSettings().lorebook.syncDirection, 'memory-to-lorebook');
    assert.equal(normalizeSettings({ lorebook: { syncDirection: 'lorebook-to-memory' } }).lorebook.syncDirection, 'lorebook-to-memory');
    assert.equal(normalizeSettings({ lorebook: { syncDirection: 'bidirectional' } }).lorebook.syncDirection, 'bidirectional');
});


test('settings migration preserves profiles selected before connection modes were introduced', () => {
    const settings = normalizeSettings({
        extraction: { connectionProfileId: 'legacy-profile-id' },
    });
    assert.equal(settings.extraction.connectionMode, 'connection-manager');
    assert.equal(settings.extraction.connectionProfileId, 'legacy-profile-id');
});


test('repository load migrates an old selected Connection Manager profile before merging defaults', async () => {
    const adapter = {
        async read() { return { extraction: { connectionProfileId: 'saved-profile' } }; },
        async write() {},
    };
    const repository = new SettingsRepository({ adapter });
    await repository.load();
    assert.equal(repository.get('extraction.connectionMode'), 'connection-manager');
    assert.equal(repository.get('extraction.connectionProfileId'), 'saved-profile');
});
