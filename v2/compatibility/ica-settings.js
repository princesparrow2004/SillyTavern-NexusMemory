import { deepClone, isPlainObject } from '../core/validation.js';

export const ICA_DEFAULTS = Object.freeze({
    enabled: false,
    displayFrequency: 'every',
    everyNth: 2,
    variantStrategy: 'default',
    intimacyKeywords: 'kiss, embrace, blush, intimate, intimacy, caress, whisper, heartbeat, love, affection, tender, cuddle, hold hands, romantic, seduce',
    messageScope: 'both',
    avatarMode: 'default-only',
    defaultAvatarsOnly: true,
    variantMode: 'default',
    avatarSize: 22,
    avatarWidth: 22,
    avatarHeight: 22,
    avatarShape: 'circle',
    nameMatch: 'first-and-full',
    caseSensitive: false,
    exactWordMatch: true,
    position: 'before-name',
    characters: {},
});

export const ICA_CONFIG_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        enabled: { type: 'boolean' },
        displayFrequency: { type: 'string', enum: ['every', 'first', 'once-per-message', 'every-nth', 'active_scene'] },
        variantStrategy: { type: 'string', enum: ['default', 'alt', 'auto'] },
        intimacyKeywords: { type: 'string', maxLength: 2000 },
        everyNth: { type: 'integer', min: 1, max: 100 },
        messageScope: { type: 'string', enum: ['both', 'assistant', 'user'] },
        avatarMode: { type: 'string', enum: ['default-only', 'mapped'] },
        defaultAvatarsOnly: { type: 'boolean' },
        variantMode: { type: 'string', maxLength: 40 },
        avatarSize: { type: 'integer', min: 8, max: 1024 },
        avatarWidth: { type: 'integer', min: 8, max: 1024 },
        avatarHeight: { type: 'integer', min: 8, max: 1024 },
        avatarShape: { type: 'string', enum: ['circle', 'rounded', 'square'] },
        nameMatch: { type: 'string', enum: ['first', 'full', 'last', 'first-and-full', 'first-and-last', 'all', 'aliases-only', 'custom'] },
        caseSensitive: { type: 'boolean' },
        exactWordMatch: { type: 'boolean' },
        position: { type: 'string', enum: ['before-name'] },
        characters: { type: 'object' },
    },
    required: ['enabled', 'displayFrequency', 'everyNth', 'messageScope', 'avatarMode', 'variantMode', 'avatarSize', 'avatarWidth', 'avatarHeight', 'avatarShape', 'nameMatch', 'caseSensitive', 'exactWordMatch', 'position', 'characters'],
});

const FREQUENCIES = new Set(['every', 'first', 'once-per-message', 'every-nth', 'active_scene']);
const MESSAGE_SCOPES = new Set(['both', 'assistant', 'user']);
const NAME_MODES = new Set(['first', 'full', 'last', 'first-and-full', 'first-and-last', 'all', 'aliases-only', 'custom']);
const AVATAR_MODES = new Set(['default-only', 'mapped']);
const SHAPES = new Set(['circle', 'rounded', 'square']);

function boundedString(value, max = 200) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function stringList(value, maxItems = 100) {
    const source = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]/) : [];
    const seen = new Set();
    const result = [];
    for (const item of source.slice(0, maxItems)) {
        const text = boundedString(item);
        const key = text.toLocaleLowerCase();
        if (!text || seen.has(key)) continue;
        seen.add(key);
        result.push(text);
    }
    return result;
}

function normalizeCharacter(raw) {
    if (!isPlainObject(raw)) return null;
    const character = {};
    for (const key of ['id', 'name', 'displayFrequency', 'messageScope', 'recognitionMode', 'avatarMode', 'defaultAssetId', 'defaultAvatarAssetId', 'variantMode', 'avatarShape']) {
        if (typeof raw[key] === 'string') character[key] = boundedString(raw[key]);
    }
    if (typeof raw.defaultAvatarsOnly === 'boolean') character.defaultAvatarsOnly = raw.defaultAvatarsOnly;
    if (typeof raw.enabled === 'boolean') character.enabled = raw.enabled;
    for (const key of ['avatarSize', 'avatarWidth', 'avatarHeight']) {
        if (Number.isFinite(Number(raw[key]))) character[key] = Math.max(8, Math.min(1024, Math.round(Number(raw[key]))));
    }
    if (Number.isFinite(Number(raw.everyNth))) character.everyNth = Math.max(1, Math.min(100, Math.trunc(Number(raw.everyNth))));
    character.aliases = stringList(raw.aliases);
    character.excludedNames = stringList(raw.excludedNames);
    if (isPlainObject(raw.defaultAvatar)) {
        character.defaultAvatar = {
            ...(typeof raw.defaultAvatar.url === 'string' ? { url: boundedString(raw.defaultAvatar.url, 2048) } : {}),
            ...(typeof raw.defaultAvatar.assetId === 'string' ? { assetId: boundedString(raw.defaultAvatar.assetId) } : {}),
        };
    }
    const mappings = Array.isArray(raw.imageMappings) ? raw.imageMappings : [];
    character.imageMappings = mappings.slice(0, 200).filter(isPlainObject).map(item => ({
        label: boundedString(item.label || item.name, 100),
        assetId: boundedString(item.assetId, 200),
    })).filter(item => item.label && item.assetId);
    return character;
}

export function normalizeIcaSettings(input = {}) {
    const source = isPlainObject(input) ? input : {};
    const result = {
        ...deepClone(ICA_DEFAULTS),
        enabled: typeof source.enabled === 'boolean' ? source.enabled : ICA_DEFAULTS.enabled,
        displayFrequency: FREQUENCIES.has(source.displayFrequency) ? source.displayFrequency : ICA_DEFAULTS.displayFrequency,
        variantStrategy: ['default', 'alt', 'auto'].includes(source.variantStrategy) ? source.variantStrategy : ICA_DEFAULTS.variantStrategy,
        intimacyKeywords: boundedString(source.intimacyKeywords || ICA_DEFAULTS.intimacyKeywords, 2000),
        everyNth: Number.isFinite(Number(source.everyNth)) ? Math.max(1, Math.min(100, Math.trunc(Number(source.everyNth)))) : ICA_DEFAULTS.everyNth,
        messageScope: MESSAGE_SCOPES.has(source.messageScope === 'ai' ? 'assistant' : source.messageScope) ? (source.messageScope === 'ai' ? 'assistant' : source.messageScope) : ICA_DEFAULTS.messageScope,
        avatarMode: typeof source.defaultAvatarsOnly === 'boolean' ? (source.defaultAvatarsOnly ? 'default-only' : 'mapped') : (AVATAR_MODES.has(source.avatarMode) ? source.avatarMode : ICA_DEFAULTS.avatarMode),
        defaultAvatarsOnly: typeof source.defaultAvatarsOnly === 'boolean' ? source.defaultAvatarsOnly : (source.avatarMode ? source.avatarMode === 'default-only' : true),
        variantMode: boundedString(source.variantMode || ICA_DEFAULTS.variantMode, 40),
        avatarSize: Number.isFinite(Number(source.avatarSize)) ? Math.max(8, Math.min(1024, Math.round(Number(source.avatarSize)))) : ICA_DEFAULTS.avatarSize,
        avatarWidth: Number.isFinite(Number(source.avatarWidth)) ? Math.max(8, Math.min(1024, Math.round(Number(source.avatarWidth)))) : ICA_DEFAULTS.avatarWidth,
        avatarHeight: Number.isFinite(Number(source.avatarHeight)) ? Math.max(8, Math.min(1024, Math.round(Number(source.avatarHeight)))) : ICA_DEFAULTS.avatarHeight,
        avatarShape: SHAPES.has(source.avatarShape) ? source.avatarShape : ICA_DEFAULTS.avatarShape,
        nameMatch: NAME_MODES.has(source.nameMatch) ? source.nameMatch : ICA_DEFAULTS.nameMatch,
        caseSensitive: source.caseSensitive === true,
        exactWordMatch: source.exactWordMatch !== false,
        position: 'before-name',
        characters: {},
    };
    if (isPlainObject(source.characters)) {
        for (const [id, raw] of Object.entries(source.characters).slice(0, 1000)) {
            const character = normalizeCharacter(raw);
            if (character) result.characters[boundedString(id, 200) || character.id || character.name] = character;
        }
    }
    return result;
}

export function resolveIcaCharacterSettings(settings, character) {
    const global = normalizeIcaSettings(settings);
    const key = boundedString(character?.id || character?.characterId || character?.name || character, 200);
    const name = boundedString(character?.name || character, 200);
    const local = global.characters[key] || global.characters[name] || Object.values(global.characters).find(item => String(item?.name || '').trim().toLocaleLowerCase() === name.toLocaleLowerCase()) || {};
    return {
        ...global,
        ...local,
        enabled: global.enabled === true && local.enabled !== false,
        aliases: Array.isArray(local.aliases) ? local.aliases : [],
        excludedNames: Array.isArray(local.excludedNames) ? local.excludedNames : [],
        avatarMode: typeof local.defaultAvatarsOnly === 'boolean' ? (local.defaultAvatarsOnly ? 'default-only' : 'mapped') : (local.avatarMode || global.avatarMode),
        variantMode: local.variantMode || global.variantMode,
        variantStrategy: local.variantStrategy || global.variantStrategy,
        intimacyKeywords: local.intimacyKeywords || global.intimacyKeywords,
        defaultAvatarAssetId: local.defaultAvatarAssetId || local.defaultAssetId || local.defaultAvatar?.assetId || '',
        defaultAssetId: local.defaultAvatarAssetId || local.defaultAssetId || local.defaultAvatar?.assetId || '',
        displayFrequency: local.displayFrequency || global.displayFrequency,
        messageScope: local.messageScope || global.messageScope,
        avatarSize: local.avatarSize || global.avatarSize,
        avatarWidth: local.avatarSize || global.avatarSize,
        avatarHeight: local.avatarSize || global.avatarSize,
        imageMappings: Array.isArray(local.imageMappings) ? local.imageMappings : [],
    };
}

function escapeRegex(value) {
    return [...value].map(char => '.*+?^$()|[]{}\\'.includes(char) ? '\\' + char : char).join('');
}

function nameCandidates(name, mode, aliases) {
    const full = boundedString(name);
    const parts = full.split(/\s+/).filter(Boolean);
    const first = parts[0] || '';
    const last = parts.length > 1 ? parts[parts.length - 1] : '';
    const values = [];
    if (mode === 'first' || mode === 'first-and-full' || mode === 'first-and-last' || mode === 'all') values.push(first);
    if (mode === 'full' || mode === 'first-and-full' || mode === 'all') values.push(full);
    if (mode === 'last' || mode === 'first-and-last' || mode === 'all') values.push(last);
    values.push(...aliases);
    return [...new Set(values.map(value => boundedString(value)).filter(Boolean))];
}

export function findIcaNameMatches(text, characters, settings = {}) {
    const sourceText = String(text || '');
    const global = normalizeIcaSettings(settings);
    const entries = Array.isArray(characters)
        ? characters
        : isPlainObject(characters) ? Object.entries(characters).map(([id, value]) => ({ id, ...(isPlainObject(value) ? value : { name: value }) })) : [];
    const candidates = [];
    for (const entry of entries) {
        const id = boundedString(entry?.id || entry?.characterId || entry?.name, 200);
        const name = boundedString(entry?.name || entry?.characterName, 200);
        if (!id || !name) continue;
        const resolved = resolveIcaCharacterSettings(global, { id, name });
        const mode = NAME_MODES.has(resolved.recognitionMode) ? resolved.recognitionMode : global.nameMatch;
        const terms = nameCandidates(name, mode, resolved.aliases);
        for (const term of terms) {
            if (resolved.excludedNames.some(value => value.toLocaleLowerCase() === term.toLocaleLowerCase())) continue;
            const escaped = escapeRegex(term);
            const boundary = global.exactWordMatch
                ? '(^|[^\\p{L}\\p{N}_])(' + escaped + ')(?=$|[^\\p{L}\\p{N}_])'
                : '(' + escaped + ')';
            let regex;
            try { regex = new RegExp(boundary, global.caseSensitive ? 'gu' : 'giu'); } catch { continue; }
            for (const match of sourceText.matchAll(regex)) {
                const matched = match[2] || match[1] || match[0];
                const start = match.index + (match[2] ? match[1].length : 0);
                const end = start + matched.length;
                if (resolved.excludedNames.some(value => value.toLocaleLowerCase() === matched.toLocaleLowerCase())) continue;
                candidates.push({ start, end, matchedText: matched, characterId: id, characterName: name, length: matched.length });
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
        const sameSpan = overlaps.find(item => item.start === candidate.start && item.end === candidate.end);
        if (sameSpan && sameSpan.characterId !== candidate.characterId) {
            sameSpan.ambiguous = true;
            sameSpan.candidateCharacterIds = [...new Set([...sameSpan.candidateCharacterIds, candidate.characterId])];
        }
    }
    return accepted.sort((a, b) => a.start - b.start);
}
