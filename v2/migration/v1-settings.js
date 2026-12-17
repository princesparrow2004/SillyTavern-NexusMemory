import { deepClone, isPlainObject } from '../core/validation.js';
import { normalizeIcaSettings } from '../compatibility/ica-settings.js';

function clampInt(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(number)));
}

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
}

export function mapV1SettingsToV2Config(v1Settings = {}, v1WkwSettings = {}, v1IcaSettings = {}) {
    const settings = isPlainObject(v1Settings) ? v1Settings : {};
    const wkwSettings = isPlainObject(v1WkwSettings) ? v1WkwSettings : {};
    const inlineAvatars = isPlainObject(v1IcaSettings) ? v1IcaSettings : {};
    const patch = {};

    if (typeof settings.enabled === 'boolean') patch.enabled = settings.enabled;
    if (typeof settings.debugLogging === 'boolean') patch.debugLogging = settings.debugLogging;

    const integration = {};
    if (typeof settings.autoExtract === 'boolean') integration.autoIngest = settings.autoExtract;
    if (typeof settings.autoRunOnAi === 'boolean') integration.autoWkw = settings.autoRunOnAi;
    if (typeof settings.autoReconcile === 'boolean') integration.autoReconcile = settings.autoReconcile;
    if (typeof settings.lorebook?.enabled === 'boolean') integration.autoLorebook = settings.lorebook.enabled;
    if (typeof inlineAvatars.enabled === 'boolean') integration.enableIca = inlineAvatars.enabled;
    if (Object.keys(integration).length) patch.integration = integration;
    if (Object.keys(inlineAvatars).length) {
        const legacyVariant = ['default', 'alt', 'auto'].includes(inlineAvatars.variantMode) ? inlineAvatars.variantMode : 'default';
        patch.ica = normalizeIcaSettings({
            ...inlineAvatars,
            messageScope: inlineAvatars.messageScope === 'ai' ? 'assistant' : inlineAvatars.messageScope,
            avatarShape: inlineAvatars.avatarShape || inlineAvatars.badgeShape,
            variantStrategy: inlineAvatars.variantStrategy || legacyVariant,
            variantMode: inlineAvatars.variantMode && !['default', 'alt', 'auto'].includes(inlineAvatars.variantMode) ? inlineAvatars.variantMode : 'default',
        });
    }

    const wkw = {};
    if (typeof settings.autoExtract === 'boolean') wkw.autoExtract = settings.autoExtract;
    if (typeof settings.autoRunOnAi === 'boolean') wkw.autoExtractOnAi = settings.autoRunOnAi;
    if (typeof settings.autoRunOnUser === 'boolean') wkw.autoExtractOnUser = settings.autoRunOnUser;
    if (Number.isFinite(Number(settings.extractionBatchSize))) {
        wkw.batchSize = clampInt(settings.extractionBatchSize, 1, 100, 4);
    }
    if (Number.isFinite(Number(settings.lookbackWindowMsgs))) {
        wkw.contextWindow = clampInt(settings.lookbackWindowMsgs, 1, 100, 8);
    }
    if (typeof wkwSettings.autoExtractOnAi === 'boolean') wkw.autoExtractOnAi = wkwSettings.autoExtractOnAi;
    if (typeof wkwSettings.autoExtractOnUser === 'boolean') wkw.autoExtractOnUser = wkwSettings.autoExtractOnUser;
    if (Number.isFinite(Number(wkwSettings.maxOutputTokens))) {
        wkw.maxOutputTokens = clampInt(wkwSettings.maxOutputTokens, 64, 65536, 1600);
    }
    if (Number.isFinite(Number(wkwSettings.batchSize))) {
        wkw.batchSize = clampInt(wkwSettings.batchSize, 1, 100, 4);
    }
    if (Number.isFinite(Number(wkwSettings.lookbackWindow))) {
        wkw.contextWindow = clampInt(wkwSettings.lookbackWindow, 1, 100, 8);
    }
    if (Number.isFinite(Number(wkwSettings.maxTokenBudget))) {
        wkw.maxTokenBudget = clampInt(wkwSettings.maxTokenBudget, 100, 200000, 2000);
    }
    if (Object.keys(wkw).length) patch.wkw = wkw;

    const prompt = {};
    if (Number.isFinite(Number(settings.staticPlacement))) prompt.staticPlacement = Math.trunc(Number(settings.staticPlacement));
    if (Number.isFinite(Number(settings.staticDepth))) prompt.staticDepth = clampInt(settings.staticDepth, 0, 10000, 12);
    if (Number.isFinite(Number(settings.dynamicDepth))) prompt.dynamicDepth = clampInt(settings.dynamicDepth, 0, 10000, 2);
    if (Number.isFinite(Number(settings.injectionRole))) prompt.defaultRole = Math.trunc(Number(settings.injectionRole));
    if (Object.keys(prompt).length) patch.prompt = prompt;

    const lorebook = {};
    const sourceLorebook = isPlainObject(settings.lorebook) ? settings.lorebook : {};
    for (const key of ['enabled', 'syncWiki', 'syncIndexTimeline', 'syncStates', 'syncChapters', 'syncSecrets', 'overwriteExisting']) {
        if (typeof sourceLorebook[key] === 'boolean') lorebook[key] = sourceLorebook[key];
    }
    if (Number.isFinite(Number(sourceLorebook.scanDepth))) {
        lorebook.scanDepth = clampInt(sourceLorebook.scanDepth, 0, 1000, 4);
    }
    if (typeof sourceLorebook.targetName === 'string' && sourceLorebook.targetName.trim()) {
        lorebook.targetName = sourceLorebook.targetName;
    }
    if (isPlainObject(sourceLorebook.perTier)) lorebook.perTier = deepClone(sourceLorebook.perTier);
    if (typeof settings.lorebookPerTierMapping === 'boolean') lorebook.lorebookPerTierMapping = settings.lorebookPerTierMapping;
    if (typeof sourceLorebook.lorebookPerTierMapping === 'boolean') lorebook.lorebookPerTierMapping = sourceLorebook.lorebookPerTierMapping;
    if (Object.keys(lorebook).length) patch.lorebook = lorebook;

    const ai = {};
    const fastBackend = isPlainObject(settings.backends?.fast) ? settings.backends.fast : {};
    const profileId = String(wkwSettings.connectionProfileId || fastBackend.profileId || '').trim();
    if (profileId) ai.connectionProfileId = profileId;
    if (typeof fastBackend.modelOverride === 'string' && fastBackend.modelOverride.trim()) {
        ai.model = fastBackend.modelOverride.trim();
    }
    if (Number.isFinite(Number(fastBackend.temperature))) {
        ai.temperature = clampNumber(fastBackend.temperature, 0, 2, 0.2);
    }
    if (Number.isFinite(Number(fastBackend.maxTokens))) {
        ai.maxTokens = clampInt(fastBackend.maxTokens, 64, 65536, 1600);
    }
    if (typeof settings.autoReconcile === 'boolean') ai.reconciliation = settings.autoReconcile;
    if (Object.keys(ai).length) patch.ai = ai;

    return patch;
}

export async function applyV1SettingsToConfig({
    config = null,
    compatibility = null,
    logger = null,
    force = false,
    now = Date.now(),
} = {}) {
    if (!config || typeof config.get !== 'function' || typeof config.update !== 'function') {
        return { applied: false, reason: 'no-config' };
    }
    const v1Settings = compatibility?.readV1Settings?.() || null;
    const v1WkwSettings = compatibility?.readV1WkwSettings?.() || null;
    const v1IcaSettings = compatibility?.readV1InlineAvatars?.() || null;
    if (!v1Settings && !v1WkwSettings && !v1IcaSettings) return { applied: false, reason: 'no-v1-settings' };
    if (!force && config.get('compatibility.v1SettingsApplied') === true) {
        return { applied: false, reason: 'already-applied' };
    }
    const patch = mapV1SettingsToV2Config(v1Settings || {}, v1WkwSettings || {}, v1IcaSettings || {});
    patch.compatibility = {
        ...(isPlainObject(patch.compatibility) ? patch.compatibility : {}),
        v1SettingsApplied: true,
        v1SettingsAppliedAt: new Date(Number.isFinite(now) ? now : Date.now()).toISOString(),
    };
    try {
        config.update(patch);
        if (typeof config.save === 'function') await config.save();
        return { applied: true, patch };
    } catch (error) {
        logger?.warn?.('Failed to apply v1 settings to active v2 configuration', { error });
        return { applied: false, reason: 'invalid-patch', error: error?.message || String(error) };
    }
}
