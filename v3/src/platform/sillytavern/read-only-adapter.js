const DEFAULT_EVENT_KEYS = Object.freeze([
    'messageReceived',
    'messageSent',
    'messageEdited',
    'messageDeleted',
    'messageSwiped',
    'messageRendered',
    'chatChanged',
    'chatLoaded',
]);

function deepFreeze(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const key of Object.keys(value)) deepFreeze(value[key], seen);
    return Object.freeze(value);
}

function textOf(message) {
    const value = message?.mes ?? message?.message ?? message?.text ?? message?.content ?? '';
    return typeof value === 'string' ? value : String(value ?? '');
}

function projectEventPayload(payload) {
    if (payload === null || ['string', 'number', 'boolean'].includes(typeof payload)) return payload;
    if (!payload || typeof payload !== 'object') return null;
    const projected = {};
    for (const key of ['index', 'mesid', 'messageId', 'chatId', 'id', 'swipe_id', 'swipeId', 'type', 'name', 'is_user', 'isUser']) {
        const value = payload[key];
        if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) projected[key] = value;
    }
    const message = payload.message;
    if (message && typeof message === 'object') {
        const summary = {};
        for (const key of ['name', 'is_user', 'isUser', 'mesid', 'id', 'swipe_id']) {
            const value = message[key];
            if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) summary[key] = value;
        }
        if (Object.keys(summary).length) projected.message = summary;
    }
    return projected;
}

function hashText(value) {
    let hash = 2166136261;
    const text = String(value ?? '');
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Read-only boundary around SillyTavern.
 *
 * Deliberately accepts getters and event subscriptions, never save functions,
 * mutable chat references, or chat-metadata writers.
 */
export class ReadOnlySillyTavernAdapter {
    constructor({
        getChatId,
        getMessages,
        getCharacters = () => [],
        getActiveCharacterId = () => null,
        eventSource = null,
        eventTypes = {},
        eventKeys = DEFAULT_EVENT_KEYS,
        now = () => Date.now(),
    } = {}) {
        if (typeof getChatId !== 'function') throw new TypeError('getChatId must be a function');
        if (typeof getMessages !== 'function') throw new TypeError('getMessages must be a function');
        this.getChatId = getChatId;
        this.getMessages = getMessages;
        this.getCharacters = getCharacters;
        this.getActiveCharacterIdSource = getActiveCharacterId;
        this.eventSource = eventSource;
        this.eventTypes = eventTypes;
        this.eventKeys = [...eventKeys];
        this.now = now;
        this.listeners = new Set();
        this.unsubscribers = [];
    }

    getActiveScope() {
        const id = this.getChatId();
        if (id === null || id === undefined || String(id).trim() === '') return null;
        return deepFreeze({ kind: 'chat', id: String(id), observedAt: this.now() });
    }

    getTranscriptSnapshot() {
        const scope = this.getActiveScope();
        if (!scope) return deepFreeze({ scope: null, messages: [], capturedAt: this.now() });
        const source = this.getMessages();
        const occurrenceCounts = new Map();
        const messages = Array.isArray(source) ? source.map((message, index) => {
            const text = textOf(message);
            const name = String(message?.name ?? message?.speaker ?? '');
            const isUser = message?.is_user === true || message?.isUser === true;
            const explicitId = message?.message_id ?? message?.uuid ?? message?.id;
            let id;
            let identityQuality;
            const rawTimestamp = message?.send_date;
            let timestamp = rawTimestamp !== null && rawTimestamp !== undefined && rawTimestamp !== ''
                && Number.isFinite(Number(rawTimestamp))
                ? Number(rawTimestamp)
                : (typeof rawTimestamp === 'string' && Number.isFinite(Date.parse(rawTimestamp))
                    ? Date.parse(rawTimestamp) : null);
            if (explicitId !== null && explicitId !== undefined && String(explicitId).trim()) {
                id = 'id:' + String(explicitId);
                identityQuality = 'explicit';
            } else if (timestamp !== null) {
                const identityBase = [timestamp, name, isUser ? 'user' : 'assistant'].join('\u001f');
                const baseKey = hashText(identityBase);
                const ordinal = occurrenceCounts.get(baseKey) || 0;
                occurrenceCounts.set(baseKey, ordinal + 1);
                id = 'time:' + baseKey + ':' + ordinal;
                identityQuality = 'timestamp';
            } else {
                id = 'position:' + index;
                identityQuality = 'position';
            }
            const revision = hashText([
                id,
                name,
                isUser ? 'user' : 'assistant',
                text,
                message?.swipe_id ?? '',
            ].join('\u001f'));
            return {
                id,
                index,
                identityQuality,
                name,
                isUser,
                text,
                swipeId: String(message?.swipe_id ?? ''),
                revision,
                timestamp,
            };
        }) : [];
        const structuralSignature = hashText(messages.map(message => message.id).join('\u001e'));
        return deepFreeze({ scope, messages, structuralSignature, capturedAt: this.now() });
    }

    getActiveCharacterId() {
        const id = this.getActiveCharacterIdSource?.();
        return id === null || id === undefined || String(id).trim() === '' ? null : String(id);
    }

    getCharacterRoster() {
        const roster = this.getCharacters();
        if (!Array.isArray(roster)) return deepFreeze([]);
        return deepFreeze(roster.map((character, index) => ({
            id: String(character?.id ?? character?.characterId ?? character?.avatar ?? character?.name ?? index),
            name: String(character?.name ?? ''),
            avatar: character?.avatar == null ? '' : String(character.avatar),
            avatarId: character?.avatarId == null ? (character?.avatar == null ? '' : String(character.avatar)) : String(character.avatarId),
            nativeAvatarUrl: character?.nativeAvatarUrl == null ? '' : String(character.nativeAvatarUrl),
        })).filter(character => character.name));
    }

    subscribe(listener) {
        if (typeof listener !== 'function') throw new TypeError('listener must be a function');
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    start() {
        if (!this.eventSource || this.unsubscribers.length) return;
        for (const key of this.eventKeys) {
            const eventName = this.eventTypes[key];
            if (!eventName) continue;
            const handler = payload => {
                const event = deepFreeze({
                    type: key,
                    payload: projectEventPayload(payload),
                    scope: this.getActiveScope(),
                    observedAt: this.now(),
                });
                for (const listener of [...this.listeners]) {
                    try { listener(event); } catch { /* isolate extension observers */ }
                }
            };
            if (typeof this.eventSource.on === 'function') {
                this.eventSource.on(eventName, handler);
                this.unsubscribers.push(() => this.eventSource.off?.(eventName, handler));
            } else if (typeof this.eventSource.addListener === 'function') {
                this.eventSource.addListener(eventName, handler);
                this.unsubscribers.push(() => this.eventSource.removeListener?.(eventName, handler));
            }
        }
    }

    stop() {
        for (const unsubscribe of this.unsubscribers.splice(0)) {
            try { unsubscribe(); } catch { /* best-effort listener cleanup */ }
        }
        this.listeners.clear();
    }
}
