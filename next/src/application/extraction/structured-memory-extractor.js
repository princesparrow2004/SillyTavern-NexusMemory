const DEFAULT_SYSTEM_PROMPT = [
    'You extract durable, evidence-grounded memory from a roleplay or narrative conversation.',
    'Return exactly one JSON object with a records array. Do not include markdown fences or commentary.',
    'Use only information supported by the supplied messages. Never invent facts, relationships, motives, events, dates or dialogue.',
    'Every record must cite one or more supplied message IDs in sourceEvidence. Do not invent message IDs.',
    'Classify knowledge visibility as public, character-specific, or unknown. For character-specific knowledge, list only character IDs explicitly supported as knowing the information.',
    'A character name being mentioned does not establish physical presence, awareness, or knowledge.',
    'Do not transfer one character’s private knowledge to another character. Preserve uncertainty and contradictions rather than guessing.',
    'Prefer concise atomic records. Do not duplicate an existing fact unless the new evidence changes or strengthens it.',
    'Use supported record types and evidence kinds from the supplied schema. Omit unsupported claims.',
].join(' ');

export class GenerationProviderRegistry {
    constructor() {
        this.providers = new Map();
    }

    register(id, provider) {
        const key = String(id ?? '').trim();
        if (!key || !/^[a-z0-9_-]{1,100}$/i.test(key)) throw new TypeError('Provider ID is invalid');
        if (!provider || typeof provider.generateRaw !== 'function') throw new TypeError('Provider must implement generateRaw(args)');
        if (this.providers.has(key)) throw new Error('Provider is already registered: ' + key);
        this.providers.set(key, provider);
        return () => this.providers.delete(key);
    }

    get(id) {
        const provider = this.providers.get(String(id ?? ''));
        if (!provider) throw new Error('No generation provider is registered for ID: ' + id);
        return provider;
    }

    list() {
        return [...this.providers.entries()].map(([id, provider]) => ({
            id,
            capabilities: typeof provider.getCapabilities === 'function' ? provider.getCapabilities() : {},
        }));
    }
}

function parseJsonResponse(value) {
    if (value && typeof value === 'object') return value;
    let text = String(value ?? '').trim();
    text = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    try { return JSON.parse(text); }
    catch (error) {
        const wrapped = new Error('The extraction provider did not return valid JSON');
        wrapped.code = 'EXTRACTION_INVALID_JSON';
        wrapped.cause = error;
        throw wrapped;
    }
}

function messagePrompt(messages) {
    return messages.map(message => ({
        id: String(message.id),
        speaker: String(message.name || ''),
        isUser: message.isUser === true,
        text: String(message.text ?? ''),
    }));
}

export class StructuredMemoryExtractor {
    constructor({
        providers,
        typeRegistry,
        tokenCounter = null,
        getSettings = () => ({}),
        now = () => Date.now(),
    } = {}) {
        if (!providers || typeof providers.get !== 'function') throw new TypeError('A generation provider registry is required');
        this.providers = providers;
        this.typeRegistry = typeRegistry;
        this.tokenCounter = tokenCounter;
        this.getSettings = getSettings;
        this.now = now;
    }

    async _countTokens(text) {
        if (this.tokenCounter) {
            try {
                const count = await this.tokenCounter(text);
                if (Number.isFinite(Number(count)) && Number(count) >= 0) return Math.ceil(Number(count));
            } catch { /* conservative fallback */ }
        }
        return Math.max(1, Math.ceil(String(text).length / 4));
    }

    async extract(messages, {
        scopeId,
        selectedMessageIds = [],
        characterRoster = [],
        customPrompt = '',
        maxRecords = null,
    } = {}) {
        const scope = String(scopeId ?? '').trim();
        if (!scope) throw new TypeError('Extraction requires an explicit chat scope');
        const settings = this.getSettings();
        const extractionSettings = settings.extraction || {};
        if (extractionSettings.enabled === false) return { records: [], warnings: [], skipped: 'disabled' };
        const provider = this.providers.get(extractionSettings.providerId || 'active-platform');
        const maxMessages = Math.max(1, Math.min(500, Math.trunc(Number(extractionSettings.maxInputMessages) || 50)));
        const maxInputTokens = Math.max(256, Math.trunc(Number(extractionSettings.maxInputTokens) || 12000));
        const input = (Array.isArray(messages) ? messages : []).slice(-maxMessages);
        const allowedIds = new Set(input.map(message => String(message.id)));
        const selectedIds = new Set(selectedMessageIds.map(String));
        const allowedCharacterIds = new Set(characterRoster.map(character => String(character.id)));
        const categories = Object.entries(extractionSettings.categories || {})
            .filter(([, enabled]) => enabled === true).map(([name]) => name);
        let bounded = input;
        let promptMessages = messagePrompt(bounded);
        let prompt = JSON.stringify({
            scopeId: scope,
            selectedMessageIds: [...selectedIds],
            characterRoster: characterRoster.map(character => ({ id: String(character.id), name: String(character.name) })),
            enabledCategories: categories,
            allowedRecordTypes: this.typeRegistry?.list?.() || [],
            allowedEvidenceKinds: ['direct_statement', 'observed_event', 'inference', 'speculation', 'rumour', 'user_confirmed_canon'],
            requiredRecordShape: {
                type: 'registered record type',
                title: 'short title',
                content: 'atomic fact or structured value',
                confidence: 'number from 0 to 1',
                sourceEvidence: [{ kind: 'evidence kind', messageId: 'one supplied message ID' }],
                knowledge: { visibility: 'public | character-specific | unknown', knownBy: ['character ID'] },
            },
            messages: promptMessages,
        });
        let tokens = await this._countTokens(prompt);
        while (tokens > maxInputTokens && bounded.length > 1) {
            bounded = bounded.slice(1);
            promptMessages = messagePrompt(bounded);
            prompt = JSON.stringify({
                scopeId: scope,
                selectedMessageIds: [...selectedIds],
                characterRoster: characterRoster.map(character => ({ id: String(character.id), name: String(character.name) })),
                enabledCategories: categories,
                allowedRecordTypes: this.typeRegistry?.list?.() || [],
                allowedEvidenceKinds: ['direct_statement', 'observed_event', 'inference', 'speculation', 'rumour', 'user_confirmed_canon'],
                requiredRecordShape: {
                    type: 'registered record type',
                    title: 'short title',
                    content: 'atomic fact or structured value',
                    confidence: 'number from 0 to 1',
                    sourceEvidence: [{ kind: 'evidence kind', messageId: 'one supplied message ID' }],
                    knowledge: { visibility: 'public | character-specific | unknown', knownBy: ['character ID'] },
                },
                messages: promptMessages,
            });
            tokens = await this._countTokens(prompt);
        }
        if (tokens > maxInputTokens) {
            const error = new Error('Even the smallest extraction input exceeds the configured token budget');
            error.code = 'EXTRACTION_INPUT_BUDGET_EXCEEDED';
            throw error;
        }

        const userPrompt = [
            'Extract memory records from this JSON input:',
            prompt,
            'Return JSON only: {"records":[...]}',
        ].join('\n\n');
        const systemPrompt = [DEFAULT_SYSTEM_PROMPT, customPrompt || extractionSettings.promptTemplate || ''].filter(Boolean).join('\n\n');
        const response = await provider.generateRaw({
            prompt: userPrompt,
            systemPrompt,
            responseLength: Math.max(128, Math.trunc(Number(extractionSettings.maxOutputTokens) || 2400)),
            temperature: Math.max(0, Math.min(2, Number(extractionSettings.temperature) || 0)),
        });
        const parsed = parseJsonResponse(response);
        if (!parsed || !Array.isArray(parsed.records)) {
            const error = new Error('Extraction response is missing the records array');
            error.code = 'EXTRACTION_INVALID_SHAPE';
            throw error;
        }

        const limit = Math.max(1, Math.trunc(Number(maxRecords || extractionSettings.maxRecordsPerRun) || 100));
        const records = [];
        const warnings = [];
        for (const raw of parsed.records.slice(0, limit)) {
            try {
                if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sourceEvidence) || raw.sourceEvidence.length === 0) {
                    throw new Error('Record must include source evidence');
                }
                for (const evidence of raw.sourceEvidence) {
                    if (!allowedIds.has(String(evidence.messageId))) throw new Error('Evidence references a message outside the bounded input');
                }
                const knowledge = raw.knowledge || { visibility: 'unknown', knownBy: [] };
                if (knowledge.visibility === 'character-specific') {
                    if (!Array.isArray(knowledge.knownBy) || !knowledge.knownBy.length) throw new Error('Character-specific knowledge must identify who knows it');
                    if (knowledge.knownBy.some(id => !allowedCharacterIds.has(String(id)))) {
                        throw new Error('Knowledge boundary references a character outside the active roster');
                    }
                }
                const normalized = {
                    ...raw,
                    knowledge: {
                        ...knowledge,
                        knownBy: Array.isArray(knowledge.knownBy) ? knowledge.knownBy.map(String) : [],
                    },
                };
                const { createMemoryRecord } = await import('../../domain/memory-document.js');
                records.push(createMemoryRecord(normalized, { kind: 'chat', id: scope }, {
                    registry: this.typeRegistry,
                    now: this.now,
                }));
            } catch (error) {
                warnings.push(String(error?.message || error));
            }
        }
        return {
            records,
            warnings,
            inputMessages: bounded.length,
            inputTokens: tokens,
            selectedMessageIds: [...selectedIds],
            providerId: extractionSettings.providerId || 'active-platform',
        };
    }
}

export const extractionPrompt = DEFAULT_SYSTEM_PROMPT;
