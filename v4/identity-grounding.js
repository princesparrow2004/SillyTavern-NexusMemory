function normalizeIdentityLabel(value) {
    return String(value || '').normalize('NFKC').toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Resolve exact names/aliases and unique first/surnames; ambiguity is never guessed. */
export function resolveIdentityReference(candidate, entities = []) {
    const key = normalizeIdentityLabel(candidate);
    if (!key) return { status: 'unresolved', reason: 'empty-reference', entity: null };
    const rows = (Array.isArray(entities) ? entities : []).filter(Boolean).map(entity => ({
        entity,
        keys: [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])].map(normalizeIdentityLabel).filter(Boolean),
    }));
    const exact = rows.filter(row => row.keys.includes(key));
    if (exact.length === 1) return { status: 'resolved', reason: 'exact-name-or-alias', entity: exact[0].entity };
    if (exact.length > 1) return { status: 'ambiguous', reason: 'duplicate-exact-identity', entity: null };
    if (key.split(' ').length !== 1) return { status: 'unresolved', reason: 'no-exact-match', entity: null };
    const partial = rows.filter(row => row.keys.some(name => {
        const parts = name.split(' ');
        return parts.length > 1 && (parts[0] === key || parts[parts.length - 1] === key);
    }));
    if (partial.length === 1) return { status: 'resolved', reason: 'unique-first-or-surname', entity: partial[0].entity };
    if (partial.length > 1) return { status: 'ambiguous', reason: 'non-unique-first-or-surname', entity: null };
    return { status: 'unresolved', reason: 'no-exact-match', entity: null };
}

/** Build a bounded canonical identity index from Dynamic Wiki, States and ICA records. */
export function buildWorkspaceIdentityContext(memory = {}, icaSettings = {}) {
    const entities = [];
    const add = (name, aliases = [], sourceKeys = [], icaKeys = []) => {
        const clean = String(name || '').trim();
        if (!clean) return;
        const key = normalizeIdentityLabel(clean);
        const existing = entities.find(item => normalizeIdentityLabel(item.name) === key);
        const target = existing || { name: clean, aliases: [], sourceKeys: [], icaKeys: [] };
        for (const value of aliases) if (String(value || '').trim() && !target.aliases.includes(String(value).trim())) target.aliases.push(String(value).trim());
        for (const value of sourceKeys) if (String(value || '').trim() && !target.sourceKeys.includes(String(value).trim())) target.sourceKeys.push(String(value).trim());
        for (const value of icaKeys) if (String(value || '').trim() && !target.icaKeys.includes(String(value).trim())) target.icaKeys.push(String(value).trim());
        if (!existing) entities.push(target);
    };
    for (const entry of (Array.isArray(memory?.tiers?.wiki) ? memory.tiers.wiki : [])) {
        if (!entry || String(entry.category || '').toLowerCase() !== 'entity') continue;
        add(entry.name, entry.aliases, [
            ...(Array.isArray(entry.sourceRecordKeys) ? entry.sourceRecordKeys : []),
            entry.source_key, entry.sourceRecordId,
        ], []);
    }
    for (const state of (Array.isArray(memory?.tiers?.states) ? memory.tiers.states : [])) {
        add(state?.character, state?.aliases, state?.sourceRecordKeys || [], []);
    }
    const chars = icaSettings?.characters && typeof icaSettings.characters === 'object' ? Object.entries(icaSettings.characters) : [];
    for (const [id, entry] of chars) {
        if (!entry || typeof entry !== 'object') continue;
        const aliases = String(entry.aliases || '').split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
        add(entry.name, aliases, [], [id, entry.characterKey, entry.icaKey].filter(Boolean));
    }
    return entities.slice(0, 250);
}

/** Card/scenario titles are metadata, not identity evidence. */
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
