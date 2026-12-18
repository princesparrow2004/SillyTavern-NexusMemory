import test from 'node:test';
import assert from 'node:assert/strict';
import { assessCharacterIdentityCandidate } from '../identity-grounding.js';

test('scenario title Kaito Punched Julian is never promoted to a character entity', () => {
    const metadata = { character_card_title: 'Kaito Punched Julian', scenario_title: 'Kaito Punched Julian' };
    assert.deepEqual(assessCharacterIdentityCandidate('Kaito Punched Julian', metadata), {
        accepted: false, reason: 'matches-card-or-scenario-title'
    });
});

test('individual names inside a scenario title are not suppressed as substrings', () => {
    const metadata = { character_card_title: 'Kaito Punched Julian', scenario_title: 'Kaito Punched Julian' };
    assert.equal(assessCharacterIdentityCandidate('Kaito', metadata).accepted, true);
    assert.equal(assessCharacterIdentityCandidate('Julian', metadata).accepted, true);
});

test('explicit character-card identity metadata can confirm a genuine title-overlapping name', () => {
    assert.equal(assessCharacterIdentityCandidate('Kaito Punched Julian', {
        character_card_title: 'Kaito Punched Julian', explicitCharacterIdentity: true
    }).accepted, true);
});

test('title matching is case and punctuation insensitive', () => {
    assert.equal(assessCharacterIdentityCandidate('KAITO-punched-JULIAN', {
        scenario_title: 'Kaito Punched Julian'
    }).accepted, false);
});
