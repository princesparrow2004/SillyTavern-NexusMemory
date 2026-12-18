function normalizeIdentityLabel(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase()
        .replace(/[^\\p{L}\\p{N}]+/gu, ' ').replace(/\\s+/g, ' ').trim();
}

/**
 * Stage 5 grounding guard. Card/scenario titles are metadata, not identity
 * evidence. Exact title matches are rejected unless the card schema explicitly
 * supplies the same value as the character's own identity field.
 */
export function assessCharacterIdentityCandidate(candidate, {
    character_card_title = '',
    scenario_title = '',
    explicitCharacterIdentity = false,
} = {}) {
    const value = normalizeIdentityLabel(candidate);
    if (!value) return { accepted: false, reason: 'empty-candidate' };
    if (explicitCharacterIdentity) return { accepted: true, reason: 'explicit-character-identity' };
    const titleKeys = [character_card_title, scenario_title].map(normalizeIdentityLabel).filter(Boolean);
    if (titleKeys.includes(value)) return { accepted: false, reason: 'matches-card-or-scenario-title' };
    return { accepted: true, reason: 'not-a-title-only-candidate' };
}
