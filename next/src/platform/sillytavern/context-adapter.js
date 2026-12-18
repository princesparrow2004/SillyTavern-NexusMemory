import { ReadOnlySillyTavernAdapter } from './read-only-adapter.js';
import { runWithGenerationConfigGuard } from '../../compatibility/generation-config-guard.js';

const EVENT_KEYS = Object.freeze([
    'messageReceived',
    'messageSent',
    'messageEdited',
    'messageDeleted',
    'messageSwiped',
    'userMessageRendered',
    'characterMessageRendered',
    'chatChanged',
    'chatLoaded',
    'chatCreated',
    'chatDeleted',
    'characterEdited',
    'worldInfoUpdated',
    'settingsUpdated',
]);

function getEventTypes(context) {
    const source = context.eventTypes || context.event_types || {};
    return {
        messageReceived: source.MESSAGE_RECEIVED,
        messageSent: source.MESSAGE_SENT,
        messageEdited: source.MESSAGE_EDITED,
        messageDeleted: source.MESSAGE_DELETED,
        messageSwiped: source.MESSAGE_SWIPED,
        userMessageRendered: source.USER_MESSAGE_RENDERED,
        characterMessageRendered: source.CHARACTER_MESSAGE_RENDERED,
        chatChanged: source.CHAT_CHANGED,
        chatLoaded: source.CHAT_LOADED,
        chatCreated: source.CHAT_CREATED,
        chatDeleted: source.CHAT_DELETED,
        characterEdited: source.CHARACTER_EDITED,
        worldInfoUpdated: source.WORLDINFO_UPDATED,
        settingsUpdated: source.SETTINGS_UPDATED,
    };
}

function activeCharacters(context) {
    if (context.groupId) {
        const group = Array.isArray(context.groups)
            ? context.groups.find(item => String(item.id) === String(context.groupId))
            : null;
        const members = Array.isArray(group?.members) ? group.members : [];
        return members.map(avatarId => Array.isArray(context.characters)
            ? context.characters.find(character => String(character.avatar) === String(avatarId))
            : null).filter(Boolean);
    }
    const index = context.characterId;
    if (index === null || index === undefined) return [];
    const character = context.characters?.[index];
    return character ? [character] : [];
}

export function createSillyTavernPlatformAdapter({ sillyTavern = globalThis.SillyTavern } = {}) {
    if (!sillyTavern || typeof sillyTavern.getContext !== 'function') {
        throw new Error('SillyTavern context API is unavailable');
    }
    const readContext = () => sillyTavern.getContext();
    const initialContext = readContext();
    const eventTypes = getEventTypes(initialContext);
    return new ReadOnlySillyTavernAdapter({
        getChatId: () => {
            const context = readContext();
            const currentId = typeof context.getCurrentChatId === 'function'
                ? context.getCurrentChatId()
                : context.chatId;
            return currentId === undefined || currentId === null ? '' : String(currentId);
        },
        getMessages: () => readContext().chat,
        getActiveCharacterId: () => {
            const context = readContext();
            const character = context.characters?.[context.characterId];
            if (!character?.avatar || character.avatar === 'none') return null;
            if (context.groupId) {
                const group = context.groups?.find(item => String(item.id) === String(context.groupId));
                if (!group?.members?.some(member => String(member) === String(character.avatar))) return null;
            }
            return String(character.avatar);
        },
        getCharacters: () => {
            const context = readContext();
            return activeCharacters(context).map(character => {
                const avatar = character.avatar && character.avatar !== 'none'
                    ? (typeof context.getThumbnailUrl === 'function'
                        ? context.getThumbnailUrl('avatar', character.avatar)
                        : 'characters/' + character.avatar)
                    : '';
                return {
                    id: String(character.avatar || character.name || ''),
                    name: String(character.name || ''),
                    avatar,
                    avatarId: String(character.avatar || ''),
                    nativeAvatarUrl: avatar,
                    aliases: character.aliases || character.data?.extensions?.nexusMemoryNext?.aliases || [],
                };
            });
        },
        eventSource: initialContext.eventSource,
        eventTypes,
        eventKeys: EVENT_KEYS,
    });
}

export function createSillyTavernSettingsAdapter({
    sillyTavern = globalThis.SillyTavern,
    namespace = 'nexus_memory_next',
} = {}) {
    if (!sillyTavern || typeof sillyTavern.getContext !== 'function') {
        throw new Error('SillyTavern context API is unavailable');
    }
    return {
        async read() {
            const context = sillyTavern.getContext();
            const settings = context.extensionSettings?.[namespace];
            return settings && typeof settings === 'object' ? structuredClone(settings) : {};
        },
        async write(value) {
            const context = sillyTavern.getContext();
            if (!context.extensionSettings || typeof context.extensionSettings !== 'object') {
                throw new Error('SillyTavern extension settings are unavailable');
            }
            context.extensionSettings[namespace] = structuredClone(value);
            if (typeof context.saveSettingsDebounced !== 'function') {
                throw new Error('SillyTavern settings persistence API is unavailable');
            }
            context.saveSettingsDebounced();
        },
    };
}

function extractConnectionResponseText(value) {
    if (typeof value === 'string') return value;
    if (!value || typeof value !== 'object') return '';
    if (typeof value.content === 'string') return value.content;
    if (Array.isArray(value.content)) return value.content.map(block => typeof block === 'string' ? block : String(block?.text ?? '')).join('');
    const messageContent = value.choices?.[0]?.message?.content;
    if (typeof messageContent === 'string') return messageContent;
    if (Array.isArray(messageContent)) return messageContent.map(block => typeof block === 'string' ? block : String(block?.text ?? '')).join('');
    if (typeof value.text === 'string') return value.text;
    if (typeof value.response === 'string') return value.response;
    const parts = value.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) return parts.map(part => String(part?.text ?? '')).join('');
    return '';
}

function normalizeConnectionProfiles(context) {
    const raw = context.extensionSettings?.connectionManager?.profiles
        ?? context.connectionManager?.profiles
        ?? context.connectionProfiles;
    const entries = Array.isArray(raw)
        ? raw.map((profile, index) => [String(profile?.id || profile?.name || index), profile])
        : raw && typeof raw === 'object' ? Object.entries(raw) : [];
    return entries.filter(([, profile]) => profile && typeof profile === 'object').map(([key, profile]) => ({
        id: String(profile.id || key),
        name: String(profile.name || profile.id || key),
        api: String(profile.api || ''),
        model: String(profile.model || ''),
    })).filter(profile => profile.id && profile.id !== 'undefined');
}

export function createSillyTavernGenerationAdapter({ sillyTavern = globalThis.SillyTavern } = {}) {
    if (!sillyTavern || typeof sillyTavern.getContext !== 'function') {
        throw new Error('SillyTavern context API is unavailable');
    }
    return {
        getConnectionProfiles() {
            return normalizeConnectionProfiles(sillyTavern.getContext());
        },
        async generateWithConnectionProfile(profileId, args = {}) {
            const context = sillyTavern.getContext();
            const profile = normalizeConnectionProfiles(context).find(item => item.id === String(profileId));
            if (!profile) throw new Error('The selected SillyTavern Connection Manager profile was not found: ' + String(profileId));
            const service = context.ConnectionManagerRequestService;
            if (!service || typeof service.sendRequest !== 'function') {
                throw new Error('SillyTavern Connection Manager request service is unavailable. Open Connection Manager and verify the selected profile.');
            }
            const messages = [
                ...(String(args.systemPrompt || '').trim() ? [{ role: 'system', content: String(args.systemPrompt) }] : []),
                { role: 'user', content: String(args.prompt ?? '') },
            ];
            const responseLength = Math.max(64, Math.trunc(Number(args.responseLength) || 1600));
            const temperature = Number.isFinite(Number(args.temperature)) ? Math.max(0, Math.min(2, Number(args.temperature))) : 0.2;
            const overrides = { temperature, max_tokens: responseLength };
            if (profile.model) overrides.model = profile.model;
            overrides.response_format = { type: 'json_object' };
            const requestOptions = { stream: false, extractData: true, includePreset: false, includeInstruct: false };
            let result;
            try {
                result = await service.sendRequest(profile.id, messages, responseLength, requestOptions, overrides);
            } catch (error) {
                // Some supported Connection Manager backends reject response-format overrides.
                // The extraction prompt still requests JSON, so retry once without that optional field.
                if (!overrides.response_format) throw error;
                delete overrides.response_format;
                result = await service.sendRequest(profile.id, messages, responseLength, requestOptions, overrides);
            }
            if (!extractConnectionResponseText(result).trim()) {
                throw new Error('Connection Manager profile "' + profile.name + '" returned an empty response.');
            }
            return result;
        },
        async testConnection(profileId) {
            const result = await this.generateWithConnectionProfile(profileId, {
                systemPrompt: 'Reply with strict JSON only.',
                prompt: 'Connection test. Return exactly {"ok":true}.',
                responseLength: 64,
                temperature: 0,
            });
            const text = extractConnectionResponseText(result).trim();
            let parsed;
            try { parsed = JSON.parse(text); } catch { parsed = null; }
            if (parsed?.ok !== true) throw new Error('The selected profile responded, but did not return the expected connection-test JSON.');
            const profile = normalizeConnectionProfiles(sillyTavern.getContext()).find(item => item.id === String(profileId));
            return { ok: true, profile: profile?.name || String(profileId), model: profile?.model || '' };
        },
        async generateRaw(args) {
            const context = sillyTavern.getContext();
            if (typeof context.generateRaw !== 'function') throw new Error('SillyTavern raw generation API is unavailable');
            return runWithGenerationConfigGuard(context, () => {
                const prompt = String(args?.prompt ?? '');
                const systemPrompt = String(args?.systemPrompt ?? '');
                const responseLength = Math.max(64, Math.trunc(Number(args?.responseLength) || 1600));
                const temperature = Number.isFinite(Number(args?.temperature)) ? Math.max(0, Math.min(2, Number(args?.temperature))) : 0.2;
                // Support both legacy positional and current object-style SillyTavern APIs.
                if (context.generateRaw.length >= 2) {
                    return context.generateRaw(prompt, null, false, false, systemPrompt, responseLength);
                }
                return context.generateRaw({ ...args, prompt, systemPrompt, responseLength, temperature, quietToLoud: false });
            });
        },
        async countTokens(text) {
            const context = sillyTavern.getContext();
            if (typeof context.getTokenCountAsync !== 'function') return null;
            return context.getTokenCountAsync(String(text ?? ''));
        },
        getCapabilities() {
            const context = sillyTavern.getContext();
            return {
                rawGeneration: typeof context.generateRaw === 'function',
                connectionManager: Boolean(context.ConnectionManagerRequestService && typeof context.ConnectionManagerRequestService.sendRequest === 'function'),
                connectionProfiles: normalizeConnectionProfiles(context).length,
                tokenCounting: typeof context.getTokenCountAsync === 'function',
                structuredOutput: typeof context.generateRaw === 'function',
            };
        },
    };
}
