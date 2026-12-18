import { createMemoryRecord, MemoryTypeRegistry } from '../../domain/memory-document.js';

const DEFAULT_SYSTEM_PROMPT = [
    'You extract durable, evidence-grounded memory from a roleplay or narrative conversation.',
    'Return exactly one JSON object with a records array. Do not include markdown fences or commentary.',
    'Use only information supported by the supplied messages. Never invent facts, relationships, motives, events, dates or dialogue.',
    'Every record must cite one or more supplied message IDs in sourceEvidence. Do not invent message IDs.',
    'Classify knowledge visibility as public, character-specific, or unknown. For character-specific knowledge, list only character IDs explicitly supported as knowing the information.',
    'A character name being mentioned does not establish physical presence, awareness, or knowledge.',
    'For scene state records, use metadata.characterId and metadata.scenePresence only when explicit evidence supports it. Set metadata.physicalPresence=true only for direct physical presence supported by observed_event, direct_statement, or user_confirmed_canon evidence. Remote communication is not physical presence.',
    'For scene-bound facts or events, optionally include scene.activeCharacterIds only when each character is explicitly physically present in the cited scene. A mere name mention is not presence.',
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

function extractGenerationText(value) {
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

function parseJsonResponse(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)
        && (Array.isArray(value.records) || Array.isArray(value.claims))) return value;
    let text = extractGenerationText(value).trim();
    text = text.replace(/^\\s*```(?:json)?\\s*/i, '').replace(/\\s*```\\s*$/, '');
    if (!text) {
        const empty = new Error('SillyTavern returned no generated message content (empty response payload)');
        empty.code = 'EXTRACTION_EMPTY_RESPONSE';
        throw empty;
    }
    try { return JSON.parse(text); }
    catch (error) {
        const wrapped = new Error('The extraction provider returned content, but it was not valid JSON');
        wrapped.code = 'EXTRACTION_INVALID_JSON';
        wrapped.cause = error;
        throw wrapped;
    }
}

function generateWithTimeout(provider, args, timeoutMs) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const error = new Error('Memory extraction exceeded the configured timeout');
            error.code = 'EXTRACTION_TIMEOUT';
            reject(error);
        }, timeoutMs);
    });
    return Promise.race([Promise.resolve().then(() => provider.generateRaw(args)), timeout])
        .finally(() => clearTimeout(timer));
}

function normalizeEntityName(value) {
 return String(value??'').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
function canonicalEntityIndex(records=[]) {
 return (Array.isArray(records)?records:[]).filter(r=>r?.type==='entity'&&r.lifecycle==='active').map(r=>{
  const original=r.extensions?.scenarioImporter?.originalNifRecord||{};
  const keys=[...(Array.isArray(r.metadata?.sourceKeys)?r.metadata.sourceKeys:[]),r.metadata?.source_key,r.metadata?.sourceKey,original.source_key,original.sourceKey].map(x=>String(x??'').trim()).filter(Boolean);
  const content=typeof r.content==='string'?r.content:JSON.stringify(r.content??{});
  return {id:String(r.id),title:String(r.title||''),sourceKey:keys[0]||'',
   aliases:[...(r.metadata?.aliases||[]),...keys].slice(0,20).map(value=>String(value).slice(0,100)),
   summary:String(r.summary||r.metadata?.summary||content||'').slice(0,160)};
 }).filter(r=>r.title).slice(0,120);
}
function matchCanonicalEntity(raw,index) {
 if(String(raw?.type||'').toLowerCase()!=='entity')return null;
 const token=normalizeEntityName(raw.title||raw.name); if(!token||token.includes(' '))return null;
 const matches=index.filter(r=>[r.title,...r.aliases].some(v=>{const n=normalizeEntityName(v);return n===token||n.split(' ').includes(token);}));
 return matches.length===1?matches[0]:null;
}
function messagePrompt(messages) {
    return messages.map(message => ({
        id: String(message.id),
        speaker: String(message.name || ''),
        isUser: message.isUser === true,
        text: String(message.text ?? ''),
    }));
}

function buildInputPayload({ scopeId, selectedIds, characterRoster, canonicalEntities, categories, typeRegistry, messages }) {
    return JSON.stringify({
        scopeId,
        selectedMessageIds: [...selectedIds],
        characterRoster: characterRoster.map(character => ({ id: String(character.id), name: String(character.name) })),
        canonicalEntities: canonicalEntities.map(entity => ({ id: entity.id, name: entity.title, source_key: entity.sourceKey, summary: entity.summary, aliases: entity.aliases })),
        enabledCategories: categories,
        allowedRecordTypes: typeRegistry?.list?.() || [],
        allowedEvidenceKinds: ['direct_statement', 'observed_event', 'inference', 'speculation', 'rumour', 'user_confirmed_canon'],
        requiredRecordShape: {
            type: 'registered record type',
            title: 'short title',
            content: 'atomic fact or structured value',
            confidence: 'number from 0 to 1',
            sourceEvidence: [{ kind: 'evidence kind', messageId: 'one supplied message ID' }],
            knowledge: { visibility: 'public | character-specific | unknown', knownBy: ['character ID'] },
        },
        messages: messagePrompt(messages),
    });
}

const TYPE_CATEGORY = Object.freeze({
    entity: 'entities',
    fact: 'facts',
    event: 'events',
    relationship: 'relationships',
    knowledge_claim: 'secrets',
    state: 'characterStates',
    rule: 'rules',
    chapter: 'chapters',
    recap: 'recaps',
});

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
        this.typeRegistry = typeRegistry || new MemoryTypeRegistry();
        this.tokenCounter = tokenCounter;
        this.getSettings = getSettings;
        this.now = now;
    }

    async _countTokens(text) {
        if (this.tokenCounter) {
            try {
                const count = await this.tokenCounter(text);
                if (count !== null && count !== undefined && Number.isFinite(Number(count)) && Number(count) >= 0) return Math.ceil(Number(count));
            } catch { /* conservative fallback */ }
        }
        return Math.max(1, Math.ceil(String(text).length / 4));
    }

    async extract(messages, {
        scopeId,
        selectedMessageIds = [],
        characterRoster = null,
        characterContext = null,
        customPrompt = '',
        maxRecords = null,
        maxFactsPerRun = null,
        enabledCategories = null,
        canonicalEntities: existingCanonicalEntities = [],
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
        if (!input.length) return { records: [], warnings: [], skipped: 'no-messages' };
        if (!Array.isArray(characterRoster)) {
            characterRoster = Array.isArray(characterContext) ? characterContext
                : Array.isArray(characterContext?.characters) ? characterContext.characters
                    : Array.isArray(characterContext?.roster) ? characterContext.roster : [];
        }
        const canonicalEntities = canonicalEntityIndex(existingCanonicalEntities);
        const requestedSelectedIds = new Set(selectedMessageIds.map(String));
        const inputIds = new Set(input.map(message => String(message.id)));
        const missingSelected = [...requestedSelectedIds].filter(id => !inputIds.has(id));
        if (missingSelected.length) {
            const error = new Error('Selected extraction messages are outside the supplied bounded context');
            error.code = 'EXTRACTION_SELECTED_MESSAGE_MISSING';
            throw error;
        }
        const allowedCharacterIds = new Set(characterRoster.map(character => String(character.id)));
        const requestedCategories = Array.isArray(enabledCategories) ? new Set(enabledCategories.map(String)) : null;
        const categories = Object.entries(extractionSettings.categories || {})
            .filter(([name, enabled]) => enabled === true && (!requestedCategories || requestedCategories.has(name)))
            .map(([name]) => name);
        if (!categories.length) return { records: [], warnings: [], skipped: 'no-categories-enabled' };

        let bounded = input;
        let prompt = buildInputPayload({
            scopeId: scope,
            selectedIds: requestedSelectedIds,
            characterRoster,
            canonicalEntities,
            categories,
            typeRegistry: this.typeRegistry,
            messages: bounded,
        });
        let tokens = await this._countTokens(prompt);
        while (tokens > maxInputTokens) {
            const removableIndex = bounded.findIndex(message => !requestedSelectedIds.has(String(message.id)));
            if (removableIndex < 0) {
                const error = new Error('Selected extraction messages exceed the configured token budget');
                error.code = 'EXTRACTION_INPUT_BUDGET_EXCEEDED';
                throw error;
            }
            bounded = bounded.filter((_, index) => index !== removableIndex);
            prompt = buildInputPayload({
                scopeId: scope,
                selectedIds: requestedSelectedIds,
                characterRoster,
                canonicalEntities,
                categories,
                typeRegistry: this.typeRegistry,
                messages: bounded,
            });
            tokens = await this._countTokens(prompt);
        }
        const allowedIds = new Set(bounded.map(message => String(message.id)));
        const userPrompt = [
            'Extract memory records from this JSON input:',
            prompt,
            'Return JSON only: {"records":[...]}',
        ].join('\n\n');
        const custom = customPrompt || settings.prompts?.extraction || extractionSettings.promptTemplate || '';
        const systemPrompt = [custom, DEFAULT_SYSTEM_PROMPT].filter(Boolean).join('\n\n');
        const providerArgs = {
            prompt: userPrompt,
            systemPrompt,
            responseLength: Math.max(128, Math.trunc(Number(extractionSettings.maxOutputTokens) || 1600)),
            temperature: Math.max(0, Math.min(2, Number.isFinite(Number(extractionSettings.temperature))
                ? Number(extractionSettings.temperature) : 0.2)),
        };
        const maxRetries = Math.max(0, Math.min(10, Math.trunc(Number(extractionSettings.maxRetries ?? 1))));
        const retryDelay = Math.max(100, Math.trunc(Number(extractionSettings.retryDelayMs) || 500));
        let response;
        for (let attempt = 0; ; attempt += 1) {
            try {
                const timeoutMs = Math.max(1000, Math.min(120000, Math.trunc(Number(extractionSettings.timeoutMs) || 30000)));
                response = await generateWithTimeout(provider, providerArgs, timeoutMs);
                break;
            } catch (error) {
                if (attempt >= maxRetries) throw error;
                await new Promise(resolve => setTimeout(resolve, Math.min(30000, retryDelay * (2 ** attempt))));
            }
        }
        const parsed = parseJsonResponse(response);
        if (!parsed || !Array.isArray(parsed.records)) {
            const error = new Error('Extraction response is missing the records array');
            error.code = 'EXTRACTION_INVALID_SHAPE';
            throw error;
        }

        const limit = Math.max(1, Math.trunc(Number(maxRecords || maxFactsPerRun || extractionSettings.maxRecordsPerRun) || 100));
        const records = [];
        const warnings = [];
        for (const raw of parsed.records.slice(0, limit)) {
            try {
                if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sourceEvidence) || raw.sourceEvidence.length === 0) {
                    throw new Error('Record must include source evidence');
                }
                const category = TYPE_CATEGORY[String(raw.type || '').toLowerCase()];
                if (category && extractionSettings.categories?.[category] === false) {
                    throw new Error('Record category is disabled in settings');
                }
                for (const evidence of raw.sourceEvidence) {
                    if (!allowedIds.has(String(evidence.messageId))) throw new Error('Evidence references a message outside the bounded input');
                }
                const knowledge = raw.knowledge || { visibility: 'unknown', knownBy: [] };
                if (!['public', 'character-specific', 'unknown'].includes(knowledge.visibility)) {
                    throw new Error('Knowledge visibility is invalid');
                }
                if (Array.isArray(knowledge.knownBy) && knowledge.knownBy.some(id => !allowedCharacterIds.has(String(id)))) {
                    throw new Error('Knowledge boundary references a character outside the active roster');
                }
                if (Array.isArray(knowledge.notKnownBy) && knowledge.notKnownBy.some(id => !allowedCharacterIds.has(String(id)))) {
                    throw new Error('Knowledge exclusion references a character outside the active roster');
                }
                const knownBy = new Set((knowledge.knownBy || []).map(String));
                if ((knowledge.notKnownBy || []).some(id => knownBy.has(String(id)))) {
                    throw new Error('A character cannot be both allowed and excluded by the same knowledge boundary');
                }
                const evidenceIds = new Set(raw.sourceEvidence.map(item => String(item.messageId)));
                if (Array.isArray(knowledge.evidenceIds) && knowledge.evidenceIds.some(id => !evidenceIds.has(String(id)))) {
                    throw new Error('Knowledge evidence must reference evidence attached to the same record');
                }
                if (knowledge.visibility === 'character-specific') {
                    if (!Array.isArray(knowledge.knownBy) || !knowledge.knownBy.length) throw new Error('Character-specific knowledge must identify who knows it');
                }
                if (raw.scene?.activeCharacterIds !== undefined) {
                    if (!Array.isArray(raw.scene.activeCharacterIds)
                        || raw.scene.activeCharacterIds.some(id => !allowedCharacterIds.has(String(id)))) {
                        throw new Error('Scene boundary references a character outside the active roster');
                    }
                    raw.scene.activeCharacterIds = [...new Set(raw.scene.activeCharacterIds.map(String))];
                }
                const canonicalMatch = matchCanonicalEntity(raw, canonicalEntities);
                const normalized = {
                    ...raw,
                    ...(canonicalMatch ? { title: canonicalMatch.title, metadata: {
                        ...(raw.metadata || {}),
                        aliases: [...new Set([...(Array.isArray(raw.metadata?.aliases) ? raw.metadata.aliases : []), String(raw.title || raw.name || '')].map(x=>String(x).trim()).filter(Boolean))],
                        canonicalEntityId: canonicalMatch.id,
                    } } : {}),
                    knowledge: {
                        ...knowledge,
                        knownBy: Array.isArray(knowledge.knownBy) ? [...new Set(knowledge.knownBy.map(String))] : [],
                        notKnownBy: Array.isArray(knowledge.notKnownBy) ? [...new Set(knowledge.notKnownBy.map(String))] : [],
                        evidenceIds: Array.isArray(knowledge.evidenceIds) ? [...new Set(knowledge.evidenceIds.map(String))] : [],
                    },
                };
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
            selectedMessageIds: [...requestedSelectedIds],
            providerId: extractionSettings.providerId || 'active-platform',
        };
    }
}

export const extractionPrompt = DEFAULT_SYSTEM_PROMPT;
