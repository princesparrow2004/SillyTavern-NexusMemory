function normalizeIdentityLabel(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function identityValues(value) {
    if (Array.isArray(value)) return value.map(item => String(item || '').trim()).filter(Boolean);
    return value == null || value === '' ? [] : [String(value).trim()].filter(Boolean);
}

function overlaps(left = [], right = []) {
    const set = new Set(left.map(normalizeIdentityLabel).filter(Boolean));
    return right.some(value => set.has(normalizeIdentityLabel(value)));
}

function hasConflictingIdentityKeys(left = {}, right = {}) {
    const leftSources = identityValues(left.sourceKeys || left.sourceRecordKeys);
    const rightSources = identityValues(right.sourceKeys || right.sourceRecordKeys);
    const leftIca = identityValues(left.icaKeys || left.icaCharacterKeys);
    const rightIca = identityValues(right.icaKeys || right.icaCharacterKeys);
    const sharedStableKey = overlaps(leftSources, rightSources) || overlaps(leftIca, rightIca);
    if (sharedStableKey) return false;
    const comparableSourceKeys = leftSources.length && rightSources.length;
    const comparableIcaKeys = leftIca.length && rightIca.length;
    return Boolean(comparableSourceKeys || comparableIcaKeys);
}

/** Resolve stable imported/ICA keys first, then exact names and unique first/surnames. */
export function resolveIdentityReference(candidate, entities = []) {
    const reference = typeof candidate === 'string' ? { name: candidate } : (candidate && typeof candidate === 'object' ? candidate : {});
    const sourceKeys = identityValues(reference.sourceKeys || reference.sourceRecordKeys || reference.sourceKey || reference.source_key);
    const icaKeys = identityValues(reference.icaKeys || reference.icaCharacterKeys || reference.icaKey || reference.characterKey);
    const rows = (Array.isArray(entities) ? entities : []).filter(Boolean);
    const byStableKey = rows.filter(entity =>
        (sourceKeys.length && overlaps(sourceKeys, entity.sourceKeys || []))
        || (icaKeys.length && overlaps(icaKeys, entity.icaKeys || [])));
    if (byStableKey.length === 1) return { status: 'resolved', reason: 'stable-source-or-ica-key', entity: byStableKey[0] };
    if (byStableKey.length > 1) return { status: 'ambiguous', reason: 'duplicate-stable-identity-key', entity: null };

    const key = normalizeIdentityLabel(reference.name || reference.character || reference.title || '');
    if (!key) return { status: 'unresolved', reason: 'empty-reference', entity: null };
    const sameName = rows.filter(entity =>
        [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])].some(value => normalizeIdentityLabel(value) === key));
    if ((sourceKeys.length || icaKeys.length) && sameName.some(entity => hasConflictingIdentityKeys(
        { sourceKeys, icaKeys }, entity))) {
        const compatible = sameName.filter(entity => !hasConflictingIdentityKeys({ sourceKeys, icaKeys }, entity));
        if (!compatible.length) return { status: 'ambiguous', reason: 'name-collides-with-different-stable-identity', entity: null };
    }
    const exact = sameName.filter(entity => !(sourceKeys.length || icaKeys.length)
        || !hasConflictingIdentityKeys({ sourceKeys, icaKeys }, entity));
    if (exact.length === 1) return { status: 'resolved', reason: 'exact-name-or-alias', entity: exact[0] };
    if (exact.length > 1) return { status: 'ambiguous', reason: 'duplicate-exact-identity', entity: null };
    if (sourceKeys.length || icaKeys.length) return { status: 'unresolved', reason: 'stable-key-not-found', entity: null };
    if (key.split(' ').length !== 1) return { status: 'unresolved', reason: 'no-exact-match', entity: null };
    const partial = rows.filter(entity =>
        [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])].some(value => {
            const parts = normalizeIdentityLabel(value).split(' ');
            return parts.length > 1 && (parts[0] === key || parts[parts.length - 1] === key);
        }));
    if (partial.length === 1) return { status: 'resolved', reason: 'unique-first-or-surname', entity: partial[0] };
    if (partial.length > 1) return { status: 'ambiguous', reason: 'non-unique-first-or-surname', entity: null };
    return { status: 'unresolved', reason: 'no-exact-match', entity: null };
}

/** Build canonical entities without collapsing same-name records with conflicting imported identity keys. */
export function buildWorkspaceIdentityContext(memory = {}, icaSettings = {}) {
    const entities = [];
    const add = (name, aliases = [], sourceKeys = [], icaKeys = []) => {
        const clean = String(name || '').trim();
        if (!clean) return;
        const incoming = {
            name: clean,
            aliases: identityValues(aliases),
            sourceKeys: identityValues(sourceKeys),
            icaKeys: identityValues(icaKeys),
        };
        const key = normalizeIdentityLabel(clean);
        const matches = entities.filter(item => normalizeIdentityLabel(item.name) === key);
        const existing = matches.find(item => !hasConflictingIdentityKeys(item, incoming));
        if (existing) {
            for (const value of incoming.aliases) if (!existing.aliases.some(old => normalizeIdentityLabel(old) === normalizeIdentityLabel(value))) existing.aliases.push(value);
            for (const value of incoming.sourceKeys) if (!existing.sourceKeys.includes(value)) existing.sourceKeys.push(value);
            for (const value of incoming.icaKeys) if (!existing.icaKeys.includes(value)) existing.icaKeys.push(value);
        } else {
            entities.push(incoming);
        }
    };
    for (const entry of (Array.isArray(memory?.tiers?.wiki) ? memory.tiers.wiki : [])) {
        if (!entry || String(entry.category || '').toLowerCase() !== 'entity') continue;
        add(entry.name, entry.aliases, [
            ...(Array.isArray(entry.sourceRecordKeys) ? entry.sourceRecordKeys : []),
            ...(Array.isArray(entry.sourceKeys) ? entry.sourceKeys : []),
            entry.source_key, entry.sourceKey, entry.sourceRecordId,
        ], [
            ...(Array.isArray(entry.icaCharacterKeys) ? entry.icaCharacterKeys : []),
            entry.icaKey, entry.characterKey,
        ]);
    }
    for (const state of (Array.isArray(memory?.tiers?.states) ? memory.tiers.states : [])) {
        add(state?.character, state?.aliases, state?.sourceRecordKeys || state?.sourceKeys || [], state?.icaCharacterKeys || state?.icaKeys || []);
    }
    const chars = icaSettings?.characters && typeof icaSettings.characters === 'object' ? Object.entries(icaSettings.characters) : [];
    for (const [id, entry] of chars) {
        if (!entry || typeof entry !== 'object') continue;
        const aliases = String(entry.aliases || '').split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
        add(entry.name, aliases, [], [id, entry.characterKey, entry.icaKey].filter(Boolean));
    }
    return entities.slice(0, 500);
}

/** Card/scenario titles are metadata, never identity evidence by themselves. */
export function assessCharacterIdentityCandidate(candidate, {
    character_card_title = '', scenario_title = '', explicitCharacterIdentity = false,
} = {}) {
    const value = normalizeIdentityLabel(candidate);
    if (!value) return { accepted: false, reason: 'empty-candidate' };
    if (explicitCharacterIdentity) return { accepted: true, reason: 'explicit-character-identity' };
    const titleKeys = [character_card_title, scenario_title].map(normalizeIdentityLabel).filter(Boolean);
    if (titleKeys.includes(value)) return { accepted: false, reason: 'matches-card-or-scenario-title' };
    return { accepted: true, reason: 'not-a-title-only-candidate' };
}
