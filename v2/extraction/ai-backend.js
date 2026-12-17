import { ErrorCodes, NexusError } from '../core/errors.js';
import { defineModule } from '../core/module.js';
import { createLogger } from '../core/logger.js';
import { deepClone, isPlainObject } from '../core/validation.js';

export const AI_DEFAULTS = Object.freeze({
    enabled: true,
    connectionProfileId: '',
    model: '',
    temperature: 0.2,
    maxTokens: 1600,
    ingestion: true,
    wkw: true,
    recaps: true,
    reconciliation: true,
    fallbackToRules: true,
});

export const AI_CONFIG_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
        enabled: { type: 'boolean' },
        connectionProfileId: { type: 'string' },
        model: { type: 'string' },
        temperature: { type: 'number', min: 0, max: 2 },
        maxTokens: { type: 'integer', min: 64, max: 65536 },
        ingestion: { type: 'boolean' },
        wkw: { type: 'boolean' },
        recaps: { type: 'boolean' },
        reconciliation: { type: 'boolean' },
        fallbackToRules: { type: 'boolean' },
    },
    required: [
        'enabled',
        'connectionProfileId',
        'model',
        'temperature',
        'maxTokens',
        'ingestion',
        'wkw',
        'recaps',
        'reconciliation',
        'fallbackToRules',
    ],
});

export function extractTextFromResponse(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data?.content)) {
        return data.content.map(block => (typeof block === 'string' ? block : block?.text || '')).join('');
    }
    if (typeof data?.content === 'string') return data.content;
    const messageContent = data?.choices?.[0]?.message?.content;
    if (Array.isArray(messageContent)) {
        return messageContent.map(block => (typeof block === 'string' ? block : block?.text || '')).join('');
    }
    if (typeof messageContent === 'string') return messageContent;
    if (typeof data?.text === 'string') return data.text;
    if (typeof data?.response === 'string') return data.response;
    if (Array.isArray(data?.candidates)) {
        const parts = data.candidates[0]?.content?.parts;
        if (Array.isArray(parts)) return parts.map(part => part?.text || '').join('');
    }
    return '';
}

function stripThinking(text) {
    return String(text ?? '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
        .replace(/```(?:json)?/gi, '')
        .replace(/```/g, '')
        .trim();
}

function tryParseJson(candidate) {
    try {
        return JSON.parse(candidate);
    } catch {
        try {
            return JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1'));
        } catch {
            return undefined;
        }
    }
}

export function parseJsonResponse(rawText) {
    const cleaned = stripThinking(rawText);
    if (!cleaned) return null;
    const direct = tryParseJson(cleaned);
    if (direct !== undefined) return direct;
    const firstBrace = cleaned.indexOf('{');
    const firstBracket = cleaned.indexOf('[');
    const starts = [firstBrace, firstBracket].filter(index => index >= 0);
    if (!starts.length) return null;
    const start = Math.min(...starts);
    const openChar = cleaned[start];
    const closeChar = openChar === '{' ? '}' : ']';
    const end = cleaned.lastIndexOf(closeChar);
    if (end <= start) return null;
    const parsed = tryParseJson(cleaned.slice(start, end + 1));
    return parsed === undefined ? null : parsed;
}

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
}

export class AiBackend {
    constructor({
        platform = null,
        config = null,
        logger = createLogger({ name: 'nexus:ai', level: 'silent' }),
        clock = Date.now,
    } = {}) {
        this.platform = platform;
        this.config = config;
        this.logger = logger;
        this.clock = clock;
    }

    _getContext() {
        try {
            return typeof this.platform?.getContext === 'function' ? (this.platform.getContext() || {}) : {};
        } catch {
            return {};
        }
    }

    _getExtensionSettings() {
        try {
            return typeof this.platform?.getExtensionSettings === 'function' ? (this.platform.getExtensionSettings() || {}) : {};
        } catch {
            return {};
        }
    }

    isEnabled() {
        return this.config?.get?.('ai.enabled') !== false;
    }

    isFeatureEnabled(feature) {
        if (!this.isEnabled()) return false;
        if (!feature) return true;
        return this.config?.get?.(`ai.${feature}`) !== false;
    }

    isAvailable() {
        const ctx = this._getContext();
        if (ctx.ConnectionManagerRequestService && typeof ctx.ConnectionManagerRequestService.sendRequest === 'function') return true;
        return typeof ctx.generateRaw === 'function';
    }

    getConnectionProfiles() {
        const extensionSettings = this._getExtensionSettings();
        const ctx = this._getContext();
        let raw = null;
        try {
            const service = ctx.ConnectionManagerRequestService;
            if (typeof service?.getSupportedProfiles === 'function') raw = service.getSupportedProfiles();
        } catch {
            /* Connection Manager may be disabled or not initialized yet. */
        }
        raw = raw ?? extensionSettings?.connectionManager?.profiles ?? ctx.connectionManager?.profiles ?? ctx.connectionProfiles;
        const profiles = [];
        if (Array.isArray(raw)) {
            for (const profile of raw) {
                if (!profile || (!profile.id && !profile.name)) continue;
                profiles.push({
                    id: profile.id || profile.name,
                    name: profile.name || profile.id,
                    api: profile.api || '',
                    model: profile.model || '',
                    secretId: profile.secretId || profile['secret-id'] || profile.secret_id || '',
                    apiUrl: profile.apiUrl || profile['api-url'] || profile['base-url'] || '',
                    raw: profile,
                });
            }
        } else if (isPlainObject(raw)) {
            for (const [key, profile] of Object.entries(raw)) {
                if (!isPlainObject(profile)) continue;
                profiles.push({
                    id: profile.id || key,
                    name: profile.name || profile.id || key,
                    api: profile.api || '',
                    model: profile.model || '',
                    secretId: profile.secretId || profile['secret-id'] || profile.secret_id || '',
                    apiUrl: profile.apiUrl || profile['api-url'] || profile['base-url'] || '',
                    raw: profile,
                });
            }
        }
        return profiles;
    }

    resolveProfile(profileId = '') {
        const extensionSettings = this._getExtensionSettings();
        const ctx = this._getContext();
        const selectedId = String(
            profileId
            || this.config?.get?.('ai.connectionProfileId')
            || extensionSettings?.connectionManager?.selectedProfile
            || ctx.selectedProfile
            || '',
        ).trim();
        if (!selectedId) return null;
        const profiles = this.getConnectionProfiles();
        const found = profiles.find(profile => profile.id === selectedId || profile.name === selectedId);
        if (found) return found;
        return null;
    }

    async generate({
        messages = [],
        maxTokens = null,
        temperature = null,
        profileId = '',
        model = '',
        signal = null,
        jsonMode = false,
    } = {}) {
        if (!this.isEnabled()) {
            throw new NexusError('AI backend is disabled', { code: ErrorCodes.EXTRACTION_FAILED, recoverable: true });
        }
        if (signal?.aborted) throw signal.reason || new DOMException('The operation was aborted', 'AbortError');
        const ctx = this._getContext();
        const configuredProfileId = String(profileId || this.config?.get?.('ai.connectionProfileId') || '').trim();
        const profile = this.resolveProfile(profileId);
        if (configuredProfileId && !profile) {
            throw new NexusError(`SillyTavern Connection Manager profile "${configuredProfileId}" is missing or no longer available`, {
                code: ErrorCodes.EXTRACTION_FAILED,
                recoverable: true,
                details: { profileId: configuredProfileId, invalidProfile: true },
            });
        }
        const configuredMaxTokens = this.config?.get?.('ai.maxTokens');
        const configuredTemperature = this.config?.get?.('ai.temperature');
        const configuredModel = this.config?.get?.('ai.model');
        const effectiveMaxTokens = Math.trunc(clampNumber(maxTokens ?? configuredMaxTokens, 64, 65536, 1600));
        const effectiveTemperature = clampNumber(temperature ?? configuredTemperature, 0, 2, 0.2);
        const effectiveModel = String(model || configuredModel || profile?.model || '').trim();
        const normalizedMessages = Array.isArray(messages)
            ? messages.filter(isPlainObject).map(message => ({
                role: String(message.role || 'user'),
                content: String(message.content ?? ''),
            }))
            : [];

        const cmService = ctx.ConnectionManagerRequestService;
        if (profile && cmService && typeof cmService.sendRequest === 'function') {
            const custom = { stream: false, extractData: true, includePreset: false, includeInstruct: false, ...(signal ? { signal } : {}) };
            const overridePayload = {
                temperature: effectiveTemperature,
                max_tokens: effectiveMaxTokens,
            };
            if (effectiveModel) overridePayload.model = effectiveModel;
            if (jsonMode) overridePayload.response_format = { type: 'json_object' };
            let result;
            try {
                result = await cmService.sendRequest(profile.id, normalizedMessages, effectiveMaxTokens, custom, overridePayload);
            } catch (error) {
                if (signal?.aborted || error?.name === 'AbortError' || error?.cause?.name === 'AbortError') throw error;
                if (jsonMode) {
                    delete overridePayload.response_format;
                    if (signal?.aborted) throw signal.reason || new DOMException('The operation was aborted', 'AbortError');
                    result = await cmService.sendRequest(profile.id, normalizedMessages, effectiveMaxTokens, custom, overridePayload);
                } else {
                    throw error;
                }
            }
            const text = extractTextFromResponse(result);
            if (!text) {
                throw new NexusError(`Connection Manager returned empty content for profile "${profile.name}"`, {
                    code: ErrorCodes.EXTRACTION_FAILED,
                    recoverable: true,
                });
            }
            return text;
        }

        if (signal?.aborted) throw signal.reason || new DOMException('The operation was aborted', 'AbortError');
        if (typeof ctx.generateRaw === 'function') {
            const systemPrompt = normalizedMessages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
            const userPrompt = normalizedMessages.filter(message => message.role !== 'system').map(message => message.content).join('\n\n');
            let response;
            if (ctx.generateRaw.length >= 2) {
                response = await ctx.generateRaw(userPrompt, null, false, false, systemPrompt, effectiveMaxTokens);
            } else {
                response = await ctx.generateRaw({
                    prompt: userPrompt,
                    systemPrompt,
                    responseLength: effectiveMaxTokens,
                    quietToLoud: false,
                });
            }
            if (!response) {
                throw new NexusError('SillyTavern generateRaw returned empty output', {
                    code: ErrorCodes.EXTRACTION_FAILED,
                    recoverable: true,
                });
            }
            return String(response);
        }

        throw new NexusError('No SillyTavern generation backend is available', {
            code: ErrorCodes.EXTRACTION_FAILED,
            recoverable: true,
        });
    }

    async testConnection() {
        const profile = this.resolveProfile();
        if (!profile?.id) {
            throw new NexusError('Select a SillyTavern Connection Manager profile before testing the AI connection', {
                code: ErrorCodes.EXTRACTION_FAILED,
                recoverable: true,
            });
        }
        const ctx = this._getContext();
        const service = ctx.ConnectionManagerRequestService;
        if (!service || typeof service.sendRequest !== 'function') {
            throw new NexusError('SillyTavern Connection Manager request service is unavailable. Open SillyTavern Connection Manager and verify the selected profile.', {
                code: ErrorCodes.EXTRACTION_FAILED,
                recoverable: true,
            });
        }
        const result = await this.generateJson({
            profileId: profile.id,
            maxTokens: 64,
            temperature: 0,
            messages: [
                { role: 'system', content: 'Reply with strict JSON only.' },
                { role: 'user', content: 'Connection test. Return exactly {"ok":true}.' },
            ],
        });
        if (!result || result.ok !== true) {
            throw new NexusError('The selected profile responded, but the connection test payload was not valid.', {
                code: ErrorCodes.EXTRACTION_FAILED,
                recoverable: true,
            });
        }
        return { ok: true, profile: profile.name, model: this.config?.get?.('ai.model') || profile.model || '' };
    }

    async generateJson(options = {}) {
        const text = await this.generate({ ...options, jsonMode: true });
        const parsed = parseJsonResponse(text);
        if (parsed === null || parsed === undefined) {
            throw new NexusError('AI backend returned invalid JSON', {
                code: ErrorCodes.EXTRACTION_FAILED,
                recoverable: true,
                details: { response: String(text).slice(0, 500) },
            });
        }
        return parsed;
    }

    getStatus() {
        const profile = this.resolveProfile();
        return {
            enabled: this.isEnabled(),
            available: this.isAvailable(),
            profile: profile ? { id: profile.id, name: profile.name, model: profile.model } : null,
            features: {
                ingestion: this.isFeatureEnabled('ingestion'),
                wkw: this.isFeatureEnabled('wkw'),
                recaps: this.isFeatureEnabled('recaps'),
                reconciliation: this.isFeatureEnabled('reconciliation'),
            },
        };
    }
}

export function createAiBackendModule() {
    return defineModule({
        id: 'extraction.ai',
        layer: 'extraction',
        version: '2.0.0',
        description: 'SillyTavern generation and Connection Profile AI backend',
        provides: ['extraction.ai'],
        init(ctx) {
            const service = new AiBackend({
                platform: ctx.platform,
                config: ctx.config,
                logger: ctx.logger,
                clock: ctx.clock,
            });
            ctx.provide('extraction.ai', service);
        },
    });
}
