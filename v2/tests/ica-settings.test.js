import test from 'node:test';
import assert from 'node:assert/strict';
import { findIcaNameMatches, normalizeIcaSettings, resolveIcaCharacterSettings } from '../compatibility/ica-settings.js';

test('ICA settings normalize legacy v1 frequency, source, size, aliases and default avatar fields', () => {
    const settings = normalizeIcaSettings({
        enabled: true,
        displayFrequency: 'first',
        messageScope: 'both',
        variantMode: 'default',
        avatarSize: 30,
        characters: {
            c1: { id: 'c1', name: 'Alice Smith', aliases: 'Ali, A. Smith', defaultAvatar: { url: '/alice.png' } },
        },
        uploadedAssets: { ignoredForV2Storage: true },
    });
    assert.equal(settings.enabled, true);
    assert.equal(settings.displayFrequency, 'first');
    assert.equal(settings.messageScope, 'both');
    assert.equal(settings.avatarMode, 'default-only');
    assert.equal(settings.avatarSize, 30);
    assert.deepEqual(settings.characters.c1.aliases, ['Ali', 'A. Smith']);
    assert.equal(settings.characters.c1.defaultAvatar.url, '/alice.png');
    assert.equal(Object.hasOwn(settings, 'uploadedAssets'), false);
});

test('per-character settings override global defaults without mutating either object', () => {
    const settings = normalizeIcaSettings({
        displayFrequency: 'every',
        avatarSize: 22,
        characters: { c1: { id: 'c1', name: 'Alice', displayFrequency: 'first', avatarSize: 40, aliases: ['Ali'] } },
    });
    const resolved = resolveIcaCharacterSettings(settings, { id: 'c1', name: 'Alice' });
    assert.equal(resolved.displayFrequency, 'first');
    assert.equal(resolved.avatarSize, 40);
    assert.equal(settings.displayFrequency, 'every');
});

test('ICA name matching supports selected name forms, aliases, exclusions and longest-match precedence', () => {
    const settings = normalizeIcaSettings({
        nameMatch: 'first-and-full',
        characters: {
            julian: { id: 'julian', name: 'Julian', recognitionMode: 'full' },
            julianCross: { id: 'julianCross', name: 'Julian Cross', recognitionMode: 'full', aliases: ['Jules'], excludedNames: ['Jules'] },
        },
    });
    const matches = findIcaNameMatches('Julian Cross met Julian. Then Jules arrived.', [
        { id: 'julian', name: 'Julian' },
        { id: 'julianCross', name: 'Julian Cross' },
    ], settings);
    assert.equal(matches.length, 2);
    assert.equal(matches[0].characterId, 'julianCross');
    assert.equal(matches[0].matchedText, 'Julian Cross');
    assert.equal(matches[1].characterId, 'julian');
});

test('identical aliases shared by two characters are marked ambiguous', () => {
    const settings = normalizeIcaSettings({
        nameMatch: 'aliases-only',
        characters: {
            one: { id: 'one', name: 'One Person', aliases: ['Alex'] },
            two: { id: 'two', name: 'Two Person', aliases: ['Alex'] },
        },
    });
    const matches = findIcaNameMatches('Alex arrived.', [
        { id: 'one', name: 'One Person' },
        { id: 'two', name: 'Two Person' },
    ], settings);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].ambiguous, true);
    assert.deepEqual(matches[0].candidateCharacterIds.sort(), ['one', 'two']);
});

test('default avatars only toggle overrides image mode and per-character toggle is retained', () => {
    const settings = normalizeIcaSettings({
        avatarMode: 'mapped',
        defaultAvatarsOnly: true,
        characters: { alice: { id: 'alice', name: 'Alice', defaultAvatarsOnly: false, variantMode: 'happy' } },
    });
    assert.equal(settings.avatarMode, 'default-only');
    assert.equal(settings.defaultAvatarsOnly, true);
    const resolved = resolveIcaCharacterSettings(settings, { id: 'alice', name: 'Alice' });
    assert.equal(resolved.avatarMode, 'mapped');
    assert.equal(resolved.variantMode, 'happy');
});


test('ICA restores active-scene and auto-variant settings and supports sizes beyond 36px', () => {
    const settings = normalizeIcaSettings({
        enabled: true,
        displayFrequency: 'active_scene',
        variantStrategy: 'auto',
        intimacyKeywords: 'embrace, affection',
        avatarSize: 480,
        characters: {
            qiu: { id: 'qiu', name: 'Qiu Meihua', avatarSize: 512, defaultAvatarAssetId: 'asset-qiu' },
        },
    });
    assert.equal(settings.displayFrequency, 'active_scene');
    assert.equal(settings.variantStrategy, 'auto');
    assert.equal(settings.intimacyKeywords, 'embrace, affection');
    assert.equal(settings.avatarSize, 480);
    const resolved = resolveIcaCharacterSettings(settings, { id: 'qiu', name: 'Qiu Meihua' });
    assert.equal(resolved.avatarSize, 512);
    assert.equal(resolved.avatarWidth, 512);
    assert.equal(resolved.avatarHeight, 512);
    assert.equal(resolved.defaultAvatarAssetId, 'asset-qiu');
    assert.equal(resolved.defaultAssetId, 'asset-qiu');
});


test('per-character ICA overrides resolve by character name even when the storage key is normalized', () => {
    const settings = normalizeIcaSettings({
        characters: {
            ica_character_51_69_75_20_4d_65_69_68_75_61: { id: 'ica_character_517569204d6569687561', name: 'Qiu Meihua', enabled: false, avatarSize: 96 },
        },
    });
    const resolved = resolveIcaCharacterSettings(settings, { id: 'sillytavern-character-id', name: 'Qiu Meihua' });
    assert.equal(resolved.enabled, false);
    assert.equal(resolved.avatarSize, 96);
});


test('ICA every-Nth frequency accepts one globally and per character', () => {
    const settings = normalizeIcaSettings({
        enabled: true,
        displayFrequency: 'every-nth',
        everyNth: 1,
        characters: { qiu: { id: 'qiu', name: 'Qiu Meihua', everyNth: 1 } },
    });
    assert.equal(settings.everyNth, 1);
    assert.equal(settings.characters.qiu.everyNth, 1);
});
