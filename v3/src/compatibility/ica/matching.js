function normalizeName(value) {
    return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

function parseAliases(value) {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]/) : [];
    return [...new Set(list.map(item => String(item ?? '').trim()).filter(Boolean))];
}

function isWordCharacter(character) {
    return Boolean(character && /[\p{L}\p{N}_]/u.test(character));
}

function isBoundary(text, start, end) {
    return !isWordCharacter(text[start - 1]) && !isWordCharacter(text[end]);
}

function nameTerms(character, mode) {
    const name = String(character?.name ?? character?.characterName ?? '').trim();
    if (!name) return [];
    const parts = name.split(/\s+/).filter(Boolean);
    const first = parts[0] || '';
    const last = parts.length > 1 ? parts.at(-1) : '';
    const terms = [];
    if (['first', 'first-only', 'first-and-full', 'first-and-last', 'all'].includes(mode)) terms.push(first);
    if (['full', 'first-and-full', 'first/full', 'all'].includes(mode)) terms.push(name);
    if (['last', 'last-only', 'first-and-last', 'all'].includes(mode)) terms.push(last);
    if (mode === 'aliases-only' || mode === 'custom') terms.push(...parseAliases(character?.customNames || character?.aliases));
    else terms.push(...parseAliases(character?.aliases));
    const excluded = new Set(parseAliases(character?.excludedNames).map(normalizeName));
    const seen = new Set();
    return terms.filter(term => {
        const normalized = normalizeName(term);
        if (!normalized || excluded.has(normalized) || seen.has(normalized)) return false;
        seen.add(normalized);
        return true;
    });
}

export function findCharacterMentions(text, characters, {
    nameMatch = 'first-and-full',
    caseSensitive = false,
    exactWordMatch = true,
} = {}) {
    const source = String(text ?? '');
    const searchable = caseSensitive ? source : source.toLocaleLowerCase();
    const candidates = [];
    for (const character of Array.isArray(characters) ? characters : []) {
        const id = String(character?.id ?? character?.characterId ?? character?.name ?? '').trim();
        const name = String(character?.name ?? character?.characterName ?? '').trim();
        if (!id || !name || character?.enabled === false || character?.matchMode === 'disabled') continue;
        let mode = character?.nameMatch || character?.matchMode || nameMatch;
        if (mode === 'default') mode = nameMatch;
        else if (mode === 'custom_only') mode = 'aliases-only';
        else if (mode === 'include_last') mode = 'first-and-last';
        for (const term of nameTerms(character, mode)) {
            const needle = caseSensitive ? term : term.toLocaleLowerCase();
            let cursor = 0;
            while (cursor <= searchable.length - needle.length) {
                const start = searchable.indexOf(needle, cursor);
                if (start < 0) break;
                const end = start + needle.length;
                if (!exactWordMatch || isBoundary(source, start, end)) {
                    candidates.push({
                        start,
                        end,
                        matchedText: source.slice(start, end),
                        characterId: id,
                        characterName: name,
                        length: needle.length,
                    });
                }
                cursor = start + Math.max(1, needle.length);
            }
        }
    }
    candidates.sort((a, b) => b.length - a.length || a.start - b.start || a.characterId.localeCompare(b.characterId));
    const accepted = [];
    for (const candidate of candidates) {
        const overlaps = accepted.filter(item => candidate.start < item.end && candidate.end > item.start);
        if (!overlaps.length) {
            accepted.push({ ...candidate, ambiguous: false, candidateCharacterIds: [candidate.characterId] });
            continue;
        }
        const same = overlaps.find(item => item.start === candidate.start && item.end === candidate.end);
        if (same && same.characterId !== candidate.characterId) {
            same.ambiguous = true;
            same.candidateCharacterIds = [...new Set([...same.candidateCharacterIds, candidate.characterId])];
        }
    }
    return accepted.filter(match => !match.ambiguous).sort((a, b) => a.start - b.start);
}

export function applyAvatarDisplayPolicy(matches, settings = {}, state = {}) {
    const frequency = settings.displayFrequency || 'every';
    const messageScope = settings.messageScope || 'both';
    const isUser = state.isUser === true;
    if ((messageScope === 'assistant' && isUser) || (messageScope === 'user' && !isUser)) return [];
    const seen = state.seenCharacters instanceof Set ? state.seenCharacters : new Set();
    const counts = state.occurrenceCounts instanceof Map ? state.occurrenceCounts : new Map();
    const everyNth = Math.max(1, Math.trunc(Number(settings.everyNth) || 2));
    const active = state.activeCharacterIds instanceof Set ? state.activeCharacterIds : null;
    if (frequency === 'active-scene' && !active) return [];
    const output = [];
    for (const match of matches) {
        if (frequency === 'active-scene' && !active.has(match.characterId)) continue;
        const previous = counts.get(match.characterId) || 0;
        const occurrence = previous + 1;
        counts.set(match.characterId, occurrence);
        let show = true;
        if (frequency === 'first') show = previous === 0;
        else if (frequency === 'once-per-message') show = !seen.has(match.characterId);
        else if (frequency === 'every-nth') show = occurrence % everyNth === 0;
        seen.add(match.characterId);
        if (show) output.push({ ...match, occurrence });
    }
    return output;
}
