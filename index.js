import { eventSource, event_types, chat, chat_metadata, saveChatConditional, saveSettingsDebounced, setExtensionPrompt, extension_prompt_types } from '../../../../script.js';
import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../../extensions.js';
import { loadWorldInfo, saveWorldInfo, createNewWorldInfo, world_names } from '../../../world-info.js';

const MODULE_NAME = 'nexusMemory';
function detectExtFolder() {
    try {
        const url = new URL(import.meta.url);
        const marker = '/scripts/extensions/';
        const idx = url.pathname.indexOf(marker);
        if (idx >= 0) {
            return url.pathname.slice(idx + marker.length).replace(/\/[^/]+$/, '');
        }
    } catch { /* fallback */ }
    return 'third-party/SillyTavern-NexusMemory';
}
const EXT_FOLDER = detectExtFolder();
const LS_BACKUP_KEY = 'nm_settings_backup';

let __nmBooted = false;
let __nmEventsRegistered = false;
let __nmCommandsRegistered = false;

const runtime = {
    busy: false,
    paused: false,
    stopRequested: false,
    queueCount: 0,
    statusText: 'Idle',
    lastError: '',
    lastTierStats: {},
    lastStaticTokens: 0,
    lastDynamicTokens: 0,
    keyIndexMap: { fast: 0, heavy: 0, clip: 0, fallback: 0 },
    inspectorTab: 'recaps',
    inspectorSearch: '',
    dupThreshold: 0.65,
    dupCandidates: [],
    aiConflicts: [],
    editingItem: null,
    pendingDiff: null,
    rescanQueued: false,
};

const TIER_COLORS = {
    chapters: '#38bdf8',
    pinned: '#facc15',
    recaps: '#34d399',
    states: '#c084fc',
    secrets: '#fb7185',
    wiki: '#fb923c',
};

const TIER_LABELS = {
    recaps: 'Rolling Recaps',
    chapters: 'Chapter Archives',
    wiki: 'Dynamic Wiki',
    states: 'Character States',
    secrets: 'Secrets & Known By',
    pinned: 'Pinned Canon',
};

const PRESET_TEMPLATES = {
    compact: {
        extraction: [
            'Extract ultra-compact factual memory JSON from the transcript.',
            'Characters in chat: {{CHARACTERS}}',
            '{{SIDE_PROMPTS}}',
            'Existing Memory Summary:\n{{EXISTING_MEMORY}}',
            'Transcript:\n{{TRANSCRIPT}}',
            'Return strict JSON with keys: recaps (array of {title,content,actors}), wiki (array of {name,category,aliases,keywords,content,knownBy}), states (array of {character,location,mood,status,inventory,relationships,goals,content}), secrets (array of {title,secret,knownBy,unknownTo,severity,keywords}), pinned (array of {title,content,category}). Keep every line terse.',
        ].join('\n\n'),
        merge: [
            'Merge these Rolling Recaps into ONE concise Chapter Archive JSON object.',
            'Existing Recaps:\n{{RECAPS}}',
            'Return JSON: {"chapter":{"title":"...","content":"...","tags":["..."]}}',
        ].join('\n\n'),
        clip: [
            'Extract compact canonical facts from this clip into JSON ({recaps, wiki, states, secrets, pinned}).',
            'Characters: {{CHARACTERS}}\nClip:\n{{CLIP_TEXT}}',
        ].join('\n\n'),
    },
    balanced: {
        extraction: [
            'You are the Nexus Memory archivist. Extract clear, accurate long-term memory updates from the new chat messages.',
            'Known Characters: {{CHARACTERS}}',
            'Epistemic Rule: Track who witnessed each fact or secret accurately in knownBy and unknownTo.',
            '{{SIDE_PROMPTS}}',
            'Existing Memory:\n{{EXISTING_MEMORY}}',
            'New Transcript:\n{{TRANSCRIPT}}',
            'Respond with valid JSON ONLY: {"recaps":[{"title":"","content":"","actors":[]}],"wiki":[{"name":"","category":"","aliases":[],"keywords":[],"content":"","knownBy":[]}],"states":[{"character":"","location":"","mood":"","status":"","inventory":"","relationships":"","goals":"","content":""}],"secrets":[{"title":"","secret":"","knownBy":[],"unknownTo":[],"severity":"medium","keywords":[]}],"pinned":[{"title":"","content":"","category":""}]}',
        ].join('\n\n'),
        merge: [
            'Condense the following Rolling Recaps into a cohesive Chapter Archive entry preserving key plot turns, promises, and consequences.',
            'Recaps:\n{{RECAPS}}',
            'Return JSON ONLY: {"chapter":{"title":"","content":"","tags":[]}}',
        ].join('\n\n'),
        clip: [
            'Parse the following manual memory clip into structured Nexus Memory JSON ({recaps, wiki, states, secrets, pinned}).',
            'Characters: {{CHARACTERS}}\nClip:\n{{CLIP_TEXT}}',
        ].join('\n\n'),
    },
    rich: {
        extraction: [
            'You are a high-precision continuity archivist. Preserve EXACT numbers, quantities, currency, dates, distances, injuries, cooldowns, inventory counts, quotes, and causal chains.',
            'Known Characters: {{CHARACTERS}}',
            'Epistemic Rule: Record exact witnesses in knownBy and excluded parties in unknownTo.',
            '{{SIDE_PROMPTS}}',
            'Existing Memory:\n{{EXISTING_MEMORY}}',
            'New Transcript:\n{{TRANSCRIPT}}',
            'Respond with valid JSON ONLY: {"recaps":[{"title":"","content":"","actors":[]}],"wiki":[{"name":"","category":"","aliases":[],"keywords":[],"content":"","knownBy":[]}],"states":[{"character":"","location":"","mood":"","status":"","inventory":"","relationships":"","goals":"","content":""}],"secrets":[{"title":"","secret":"","knownBy":[],"unknownTo":[],"severity":"high","keywords":[]}],"pinned":[{"title":"","content":"","category":""}]}',
        ].join('\n\n'),
        merge: [
            'Synthesize these Rolling Recaps into a richly detailed Chapter Archive retaining exact numbers, item counts, injuries, debts, oaths, and timeline order.',
            'Recaps:\n{{RECAPS}}',
            'Return JSON ONLY: {"chapter":{"title":"","content":"","tags":[]}}',
        ].join('\n\n'),
        clip: [
            'Extract detailed, exact-number structured memory JSON ({recaps, wiki, states, secrets, pinned}) from this clip.',
            'Characters: {{CHARACTERS}}\nClip:\n{{CLIP_TEXT}}',
        ].join('\n\n'),
    },
};

function makeDefaultBackend(mode = 'A', temp = 0.2, maxTokens = 1600, extra = {}) {
    return {
        enabled: true,
        mode,
        profileId: '',
        modelOverride: '',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        model: '',
        apiKeys: '',
        temperature: temp,
        maxTokens,
        cacheSessionKey: '',
        disableThinking: true,
        geminiBlockNone: true,
        ...extra,
    };
}

const DEFAULT_SETTINGS = {
    enabled: true,
    enableInjection: true,
    autoExtract: true,
    autoRunOnAi: true,
    autoRunOnUser: false,
    autoApply: true,
    autoMergeChapters: true,
    cacheLockMode: true,
    sharedSceneEpistemic: true,
    knowledgeBoundaries: true,
    includeHidden: false,
    autoHideSummarized: false,
    preserveManualEdits: true,
    skipEmptyBatches: true,
    spoilerGuard: true,
    autoTuneBudgets: true,
    lorebookPerTierMapping: true,
    debugLogging: false,
    shortTermKeptMsgs: 8,
    extractionBatchSize: 6,
    chapterMergeThreshold: 5,
    cacheLockHoldTurns: 8,
    lookbackWindowMsgs: 10,
    staticPlacement: 0,
    staticDepth: 12,
    dynamicDepth: 2,
    injectionRole: 0,
    filterWikiByRecentMention: true,
    filterSecretsByPresentChars: true,
    injectionZone: {
        chapters: 'static',
        pinned: 'static',
        recaps: 'dynamic',
        states: 'dynamic',
        secrets: 'static',
        wiki: 'static',
    },
    detailPreset: 'balanced',
    sidePrompts: {
        relationships: true,
        inventory: true,
        quests: true,
        causalChain: true,
        custom: '',
    },
    templates: {
        extraction: PRESET_TEMPLATES.balanced.extraction,
        merge: PRESET_TEMPLATES.balanced.merge,
        clip: PRESET_TEMPLATES.balanced.clip,
    },
    regexStripper: '<think>[\\s\\S]*?<\\/think>\n<thought>[\\s\\S]*?<\\/thought>',
    budgets: {
        chapters: 1400,
        pinned: 900,
        recaps: 1200,
        states: 900,
        secrets: 700,
        wiki: 1200,
    },
    backends: {
        fast: makeDefaultBackend('A', 0.2, 1600),
        heavy: makeDefaultBackend('A', 0.25, 2400),
        clip: makeDefaultBackend('A', 0.15, 1200),
        fallback: makeDefaultBackend('C_ST', 0.2, 1500, { enabled: true }),
    },
    lorebook: {
        enabled: false,
        syncWiki: true,
        syncIndexTimeline: true,
        syncStates: true,
        syncChapters: true,
        syncSecrets: false,
        overwriteExisting: true,
        scanDepth: 4,
        targetName: '<Char> - Nexus Memory',
        perTier: {
            chapters: { constant: false, order: 40, depth: 6, position: 0 },
            pinned: { constant: true, order: 95, depth: 4, position: 0 },
            recaps: { constant: false, order: 60, depth: 4, position: 1 },
            states: { constant: true, order: 80, depth: 2, position: 0 },
            secrets: { constant: false, order: 75, depth: 3, position: 4 },
            wiki: { constant: false, order: 50, depth: 4, position: 1 },
            timeline: { constant: false, order: 35, depth: 6, position: 1 },
        },
    },
};

function deepClone(obj) {
    return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

function isPlainObj(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(target, source) {
    const out = isPlainObj(target) ? deepClone(target) : {};
    if (!isPlainObj(source)) return out;
    for (const key of Object.keys(source)) {
        const sv = source[key];
        if (isPlainObj(sv) && isPlainObj(out[key])) {
            out[key] = deepMerge(out[key], sv);
        } else if (sv !== undefined) {
            out[key] = Array.isArray(sv) ? deepClone(sv) : sv;
        }
    }
    return out;
}

function uid(prefix = 'nm') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function estimateTokens(text) {
    if (!text) return 0;
    return Math.ceil(String(text).length / 3.8);
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function hashString(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
}

function tokenizeWords(text) {
    return new Set(
        String(text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter(w => w.length > 2),
    );
}

function jaccardSim(a, b) {
    const setA = tokenizeWords(a);
    const setB = tokenizeWords(b);
    if (!setA.size && !setB.size) return 1;
    if (!setA.size || !setB.size) return 0;
    let inter = 0;
    for (const w of setA) {
        if (setB.has(w)) inter++;
    }
    return inter / (setA.size + setB.size - inter);
}

function getByPath(obj, path) {
    return String(path).split('.').reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : undefined), obj);
}

function setByPath(obj, path, value) {
    const parts = String(path).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        if (!isPlainObj(cur[parts[i]])) cur[parts[i]] = {};
        cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
}

function stripThinkingAndRegex(text) {
    let out = String(text || '');
    const rawPatterns = String(getSettings().regexStripper || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const pat of rawPatterns) {
        try {
            // Strip leading/trailing slashes and flags (e.g., "/pattern/gi" -> "pattern")
            const cleanPat = pat.replace(/^\/(.+)\/[gimuy]*$/, '$1');
            const re = new RegExp(cleanPat, 'gi');
            out = out.replace(re, '');
        } catch (err) {
            debugLog('Invalid stripper regex skipped:', pat, err?.message);
        }
    }
    return out.replace(/\n{3,}/g, '\n\n').trim();
}

function debugLog(...args) {
    try {
        if (extension_settings?.[MODULE_NAME]?.debugLogging) {
            console.log('[NexusMemory]', ...args);
        }
    } catch { /* ignore */ }
}

function showSuccessBanner(msg) {
    const banner = document.getElementById('nm-success-banner');
    const txt = document.getElementById('nm-success-text');
    if (banner && txt) {
        txt.textContent = msg;
        banner.style.display = 'flex';
        clearTimeout(banner._timer);
        banner._timer = setTimeout(() => { banner.style.display = 'none'; }, 3500);
    }
}

function showErrorBanner(msg) {
    runtime.lastError = String(msg || 'Unknown error');
    const banner = document.getElementById('nm-error-banner');
    const txt = document.getElementById('nm-error-text');
    if (banner && txt) {
        txt.textContent = runtime.lastError;
        banner.style.display = 'flex';
    }
    updateStatusPill();
}

function clearErrorBanner() {
    runtime.lastError = '';
    const banner = document.getElementById('nm-error-banner');
    if (banner) banner.style.display = 'none';
    updateStatusPill();
}

function readLocalBackup() {
    try {
        const raw = localStorage.getItem(LS_BACKUP_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

function writeLocalBackup(data) {
    try {
        localStorage.setItem(LS_BACKUP_KEY, JSON.stringify(data));
    } catch (err) {
        debugLog('localStorage backup write failed:', err?.message);
    }
}

function hydrateSettings() {
    const existing = extension_settings[MODULE_NAME];
    const hasExisting = isPlainObj(existing) && Object.keys(existing).length > 0;
    const backup = readLocalBackup();
    let merged = deepMerge(DEFAULT_SETTINGS, backup || {});
    if (hasExisting) {
        merged = deepMerge(merged, existing);
    }
    extension_settings[MODULE_NAME] = merged;
    writeLocalBackup(merged);
    return merged;
}

function getSettings() {
    if (!isPlainObj(extension_settings[MODULE_NAME])) {
        return hydrateSettings();
    }
    return extension_settings[MODULE_NAME];
}

async function persistSettings(forceAll = false) {
    const settings = getSettings();
    extension_settings[MODULE_NAME] = settings;
    writeLocalBackup(settings);
    saveSettingsDebounced();
    if (forceAll) {
        try {
            getChatMemory();
            await saveChatConditional();
        } catch (err) {
            debugLog('saveChatConditional warning:', err?.message);
        }
        showSuccessBanner('Settings Saved!');
    }
}

function getDefaultChatMemory() {
    return {
        version: 1,
        lastProcessedMsgIdx: -1,
        lastProcessedMsgHash: 'empty',
        tiers: {
            recaps: [],
            chapters: [],
            wiki: [],
            states: [],
            secrets: [],
            pinned: [],
        },
        cacheLock: {
            snapshotText: '',
            snapshotHash: '',
            turnsRemaining: 0,
            hits: 0,
            lockedAtMsgIdx: -1,
        },
        checkpoints: [],
        stats: { done: 0, skip: 0, dedup: 0 },
    };
}

function getChatMemory() {
    if (!isPlainObj(chat_metadata[MODULE_NAME])) {
        chat_metadata[MODULE_NAME] = getDefaultChatMemory();
    } else {
        const def = getDefaultChatMemory();
        const cur = chat_metadata[MODULE_NAME];
        if (!isPlainObj(cur.tiers)) cur.tiers = def.tiers;
        for (const k of Object.keys(def.tiers)) {
            if (!Array.isArray(cur.tiers[k])) cur.tiers[k] = [];
        }
        if (!isPlainObj(cur.cacheLock)) cur.cacheLock = def.cacheLock;
        if (!Array.isArray(cur.checkpoints)) cur.checkpoints = [];
        if (!isPlainObj(cur.stats)) cur.stats = def.stats;
        if (typeof cur.lastProcessedMsgIdx !== 'number') cur.lastProcessedMsgIdx = -1;
        if (typeof cur.lastProcessedMsgHash !== 'string') {
            cur.lastProcessedMsgHash = computeChatTailHash(cur.lastProcessedMsgIdx);
        }
    }
    return chat_metadata[MODULE_NAME];
}

async function saveChatMemory() {
    getChatMemory();
    try {
        await saveChatConditional();
    } catch (err) {
        debugLog('saveChatMemory error:', err?.message);
    }
}

function computeChatTailHash(upToIdx) {
    const end = Math.min(Array.isArray(chat) ? chat.length - 1 : -1, upToIdx);
    if (end < 0) return 'empty';
    const start = Math.max(0, end - 3);
    let sample = '';
    for (let i = start; i <= end; i++) {
        sample += `${i}:${chat[i]?.name || ''}:${String(chat[i]?.mes || '').slice(0, 80)}|`;
    }
    return hashString(sample);
}

function createCheckpoint(label = 'Auto Checkpoint') {
    const mem = getChatMemory();
    const cp = {
        id: uid('cp'),
        label,
        timestamp: Date.now(),
        lastProcessedMsgIdx: mem.lastProcessedMsgIdx,
        msgCount: Array.isArray(chat) ? chat.length : 0,
        msgHash: computeChatTailHash(mem.lastProcessedMsgIdx),
        tiers: deepClone(mem.tiers),
        stats: deepClone(mem.stats),
    };
    mem.checkpoints.unshift(cp);
    if (mem.checkpoints.length > 25) {
        mem.checkpoints.length = 25;
    }
    return cp;
}

async function restoreCheckpoint(cpId) {
    const mem = getChatMemory();
    const cp = mem.checkpoints.find(c => c.id === cpId);
    if (!cp) return false;
    mem.tiers = deepClone(cp.tiers);
    mem.lastProcessedMsgIdx = cp.lastProcessedMsgIdx;
    mem.lastProcessedMsgHash = cp.msgHash || computeChatTailHash(cp.lastProcessedMsgIdx);
    if (cp.stats) mem.stats = deepClone(cp.stats);
    invalidateCacheLock();
    await saveChatMemory();
    buildInjectionPrompts();
    updateStatusPill();
    return true;
}

function invalidateCacheLock() {
    const mem = getChatMemory();
    mem.cacheLock.snapshotText = '';
    mem.cacheLock.snapshotHash = '';
    mem.cacheLock.turnsRemaining = 0;
}

async function handleMessageDeleted() {
    const mem = getChatMemory();
    const len = Array.isArray(chat) ? chat.length : 0;
    if (mem.lastProcessedMsgIdx < 0) {
        buildInjectionPrompts();
        return;
    }
    const currentHash = computeChatTailHash(mem.lastProcessedMsgIdx);
    if (mem.lastProcessedMsgIdx < len && mem.lastProcessedMsgHash && currentHash === mem.lastProcessedMsgHash) {
        buildInjectionPrompts();
        return;
    }
    const validCp = mem.checkpoints.find(cp => cp.lastProcessedMsgIdx < len && cp.msgHash === computeChatTailHash(cp.lastProcessedMsgIdx));
    if (validCp) {
        await restoreCheckpoint(validCp.id);
        debugLog('Rolled back to checkpoint on MESSAGE_DELETED:', validCp.label);
        return;
    }
    const s = getSettings();
    const safeLimit = Math.min(mem.lastProcessedMsgIdx, len - 1);
    for (const tierKey of Object.keys(mem.tiers)) {
        mem.tiers[tierKey] = mem.tiers[tierKey].filter(item => {
            if (s.preserveManualEdits && (item.manualEdited || item.pinned)) return true;
            const idx = typeof item.msgIndex === 'number' ? item.msgIndex : -1;
            return idx < len && idx <= safeLimit;
        });
    }
    mem.lastProcessedMsgIdx = len === 0 ? -1 : safeLimit;
    mem.lastProcessedMsgHash = computeChatTailHash(mem.lastProcessedMsgIdx);
    invalidateCacheLock();
    await saveChatMemory();
    buildInjectionPrompts();
    updateStatusPill();
}

async function handleMessageSwiped(swipedIdx) {
    const mem = getChatMemory();
    const idx = Number(swipedIdx);
    if (!Number.isFinite(idx) || idx > mem.lastProcessedMsgIdx) {
        buildInjectionPrompts();
        return;
    }
    const priorCp = mem.checkpoints.find(cp => cp.lastProcessedMsgIdx < idx);
    if (priorCp) {
        await restoreCheckpoint(priorCp.id);
    } else {
        const s = getSettings();
        for (const tierKey of Object.keys(mem.tiers)) {
            mem.tiers[tierKey] = mem.tiers[tierKey].filter(item => {
                if (s.preserveManualEdits && (item.manualEdited || item.pinned)) return true;
                return (typeof item.msgIndex === 'number' ? item.msgIndex : -1) < idx;
            });
        }
        mem.lastProcessedMsgIdx = idx - 1;
        invalidateCacheLock();
        await saveChatMemory();
    }
    buildInjectionPrompts();
    updateStatusPill();
    debugLog('Reconciled memory after MESSAGE_SWIPED at index:', idx);
}

async function autoHideSummarizedMessages(maxIdx) {
    const s = getSettings();
    if (!s.autoHideSummarized || !Array.isArray(chat)) return;
    const hideLimit = Math.min(maxIdx, chat.length - 1 - Math.max(0, Number(s.shortTermKeptMsgs) || 0));
    let changed = false;
    for (let i = 0; i <= hideLimit; i++) {
        if (chat[i] && !chat[i].is_system) {
            chat[i].is_system = true;
            const el = document.querySelector(`#chat .mes[mesid="${i}"]`);
            if (el) el.setAttribute('is_system', 'true');
            changed = true;
        }
    }
    if (changed) await saveChatConditional();
}

async function unhideAllMessages() {
    if (!Array.isArray(chat)) return 0;
    let count = 0;
    for (let i = 0; i < chat.length; i++) {
        if (chat[i]?.is_system) {
            chat[i].is_system = false;
            const el = document.querySelector(`#chat .mes[mesid="${i}"]`);
            if (el) el.setAttribute('is_system', 'false');
            count++;
        }
    }
    if (count > 0) await saveChatConditional();
    showSuccessBanner(`Unhid ${count} message(s).`);
    return count;
}

function updateStatusPill() {
    const pill = document.getElementById('nm-status-pill');
    const dot = document.getElementById('nm-header-dot');
    const cachePill = document.getElementById('nm-cache-indicator');
    const mem = getChatMemory();
    const s = getSettings();
    const st = mem.stats || { done: 0, skip: 0, dedup: 0 };

    const totalMsgs = Array.isArray(chat) ? chat.length : 0;
    const procMsgs = Math.max(0, Math.min(totalMsgs, (mem.lastProcessedMsgIdx ?? -1) + 1));
    const mark = `Msg:${procMsgs}/${totalMsgs}`;

    if (pill) {
        pill.classList.remove('is-error');
        if (runtime.lastError) {
            pill.textContent = `Error • ${runtime.lastError.slice(0, 90)}`;
            pill.classList.add('is-error');
        } else if (runtime.paused) {
            pill.textContent = `Paused • ${mark} • Q:${runtime.queueCount} • Done:${st.done} Skip:${st.skip} Dedup:${st.dedup}`;
        } else if (runtime.busy) {
            pill.textContent = `${runtime.statusText} • ${mark} • Done:${st.done} Skip:${st.skip} Dedup:${st.dedup}`;
        } else {
            pill.textContent = `Idle • ${mark} • Done:${st.done} Skip:${st.skip} Dedup:${st.dedup}`;
        }
    }

    if (dot) {
        dot.className = 'nm-dot ' + (runtime.lastError ? 'nm-dot-error' : runtime.paused ? 'nm-dot-paused' : runtime.busy ? 'nm-dot-busy' : 'nm-dot-idle');
    }

    if (cachePill) {
        cachePill.classList.remove('is-locked');
        if (!s.cacheLockMode) {
            cachePill.textContent = 'Cache-Lock: OFF';
        } else if (mem.cacheLock?.snapshotText && mem.cacheLock.turnsRemaining > 0) {
            const holdMax = Math.max(1, Number(s.cacheLockHoldTurns) || 8);
            const turnNum = Math.max(1, holdMax - mem.cacheLock.turnsRemaining + 1);
            cachePill.textContent = `Cache-Lock: HIT • Turn ${turnNum}/${holdMax} • Hits: ${mem.cacheLock.hits || 0}`;
            cachePill.classList.add('is-locked');
        } else {
            cachePill.textContent = 'Cache-Lock: READY';
        }
    }

    const pauseBtn = document.getElementById('nm-btn-pause-queue');
    if (pauseBtn) {
        pauseBtn.innerHTML = runtime.paused
            ? '<i class="fa-solid fa-play"></i> Resume Queue'
            : '<i class="fa-solid fa-pause"></i> Pause Queue';
    }
}

function updateTokenBarUI() {
    const bar = document.getElementById('nm-segmented-bar');
    const legend = document.getElementById('nm-token-legend');
    const summary = document.getElementById('nm-token-summary');
    if (!bar || !legend || !summary) return;

    const s = getSettings();
    const mult = s.autoTuneBudgets ? 1.15 : 1.0;
    const keys = ['chapters', 'pinned', 'recaps', 'states', 'secrets', 'wiki'];
    const effBudgets = {};
    let totalBudget = 0;

    for (const k of keys) {
        const baseBudget = Math.max(1, Number(s.budgets?.[k]) || 500);
        effBudgets[k] = Math.round(baseBudget * mult);
        totalBudget += effBudgets[k];
    }

    const segmentsHtml = [];
    const legendHtml = [];
    for (const k of keys) {
        const effBudget = effBudgets[k];
        const stat = runtime.lastTierStats[k] || { used: 0, max: effBudget, trimmed: false, overflow: false };
        const used = stat.used || 0;
        const over = Boolean(stat.trimmed || stat.overflow || used > effBudget);
        const pct = Math.max(used > 0 ? 2 : 0, Math.min(100, (used / Math.max(1, totalBudget)) * 100));
        segmentsHtml.push(`<div class="nm-seg ${over ? 'nm-seg-over' : ''}" style="width:${pct.toFixed(1)}%;background:${TIER_COLORS[k]};" title="${TIER_LABELS[k]}: ${used}/${effBudget} tok${over ? ' (TRIMMED/OVER)' : ''}"></div>`);
        legendHtml.push(`<span class="nm-legend-item ${over ? 'nm-tier-over' : ''}"><span class="nm-legend-swatch" style="background:${TIER_COLORS[k]}"></span>${k}: ${used}/${effBudget}</span>`);
    }

    bar.innerHTML = segmentsHtml.join('');
    legend.innerHTML = legendHtml.join('');
    summary.textContent = `Static: ${runtime.lastStaticTokens} • Dynamic: ${runtime.lastDynamicTokens} / Budget: ${totalBudget} tok`;
}

function getStHeaders(extra = {}) {
    try {
        const ctx = getContext();
        if (typeof ctx?.getRequestHeaders === 'function') {
            return { ...ctx.getRequestHeaders(), ...extra };
        }
    } catch { /* fallback */ }
    return { 'Content-Type': 'application/json', ...extra };
}

function getConnectionProfiles() {
    const raw = extension_settings?.connectionManager?.profiles;
    const list = [];
    if (Array.isArray(raw)) {
        for (const p of raw) {
            if (p && (p.id || p.name)) {
                list.push({
                    id: p.id || p.name,
                    name: p.name || p.id,
                    api: p.api || '',
                    model: p.model || '',
                    secretId: p['secret-id'] || p.secret_id || '',
                    apiUrl: p['api-url'] || p['base-url'] || p.apiUrl || '',
                    raw: p,
                });
            }
        }
    } else if (isPlainObj(raw)) {
        for (const [k, p] of Object.entries(raw)) {
            if (p && typeof p === 'object') {
                list.push({
                    id: p.id || k,
                    name: p.name || p.id || k,
                    api: p.api || '',
                    model: p.model || '',
                    secretId: p['secret-id'] || p.secret_id || '',
                    apiUrl: p['api-url'] || p['base-url'] || p.apiUrl || '',
                    raw: p,
                });
            }
        }
    }
    return list;
}

function populateProfileDropdowns() {
    const profiles = getConnectionProfiles();
    const s = getSettings();
    const selects = document.querySelectorAll('.nm-cm-profile-select');
    selects.forEach(sel => {
        const path = sel.dataset.nmSetting;
        const currentVal = (path ? getByPath(s, path) : sel.value) || '';
        const frag = document.createDocumentFragment();
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = profiles.length ? '-- Select Connection Profile --' : '-- No Connection Profiles Found --';
        frag.appendChild(emptyOpt);

        for (const p of profiles) {
            const opt = document.createElement('option');
            opt.value = p.id;
            const labelModel = p.model ? ` (${p.model})` : '';
            opt.textContent = `${p.name}${labelModel}`;
            frag.appendChild(opt);
        }
        sel.innerHTML = '';
        sel.appendChild(frag);
        sel.value = currentVal;
        if (sel.value !== currentVal && currentVal) {
            const extraOpt = document.createElement('option');
            extraOpt.value = currentVal;
            extraOpt.textContent = `${currentVal} (missing)`;
            sel.appendChild(extraOpt);
            sel.value = currentVal;
        }
    });
}

async function readSecretsMetadata() {
    const res = await fetch('/api/secrets/read', {
        method: 'POST',
        headers: getStHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`/api/secrets/read HTTP ${res.status}: ${txt.slice(0, 160)}`);
    }
    return await res.json().catch(() => ({}));
}

async function resolveConnectionProfile(profileId, modelOverride = '', checkSecrets = false) {
    const profiles = getConnectionProfiles();
    const selectedId = profileId || extension_settings?.connectionManager?.selectedProfile || '';
    const profile = profiles.find(p => p.id === selectedId || p.name === selectedId);
    if (!profile) {
        throw new Error(`Connection Manager profile "${selectedId || '(none)'}" not found.`);
    }
    let hasSecretEntry = Boolean(profile.secretId);
    let resolvedKey = '';
    if (checkSecrets) {
        try {
            const secretsData = await readSecretsMetadata();
            const bucket = secretsData?.[`api_key_${profile.api}`] || secretsData?.[profile.api] || secretsData?.[profile.raw?.['secret-id']] || null;
            if (Array.isArray(bucket)) {
                const match = bucket.find(x => x.id === profile.secretId || x.active) || bucket[0];
                resolvedKey = match?.value || '';
                hasSecretEntry = bucket.length > 0 || hasSecretEntry;
            } else if (isPlainObj(bucket)) {
                resolvedKey = bucket.value || '';
                hasSecretEntry = Boolean(bucket.value || bucket.id) || hasSecretEntry;
            }
        } catch (err) {
            debugLog('Optional secrets check warning:', err?.message);
        }
    }
    const effectiveModel = String(modelOverride || '').trim() || profile.model || '';
    return {
        ...profile,
        effectiveModel,
        secretsChecked: checkSecrets,
        hasSecretEntry,
        resolvedKey,
    };
}

function normalizeOaiEndpoint(url) {
    const u = String(url || '').trim().replace(/\/+$/, '');
    if (!u) return 'https://api.openai.com/v1/chat/completions';
    if (u.endsWith('/chat/completions')) return u;
    if (u.endsWith('/v1')) return `${u}/chat/completions`;
    return `${u}/v1/chat/completions`;
}

function extractTextFromApiResponse(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data?.content)) {
        return data.content.map(b => (typeof b === 'string' ? b : b?.text || '')).join('');
    }
    if (data?.content && typeof data.content === 'string') return data.content;
    const msgContent = data?.choices?.[0]?.message?.content;
    if (Array.isArray(msgContent)) {
        return msgContent.map(b => (typeof b === 'string' ? b : b?.text || '')).join('');
    }
    if (typeof msgContent === 'string') return msgContent;
    if (data?.choices?.[0]?.text) return data.choices[0].text;
    if (data?.candidates?.[0]?.content?.parts) {
        return data.candidates[0].content.parts
            .filter(p => !p.thought)
            .map(p => p.text || '')
            .join('');
    }
    if (data?.response) return String(data.response);
    return '';
}

async function callOpenAICompatible(cfg, messages, roleKey, { jsonMode = false } = {}) {
    const endpoint = normalizeOaiEndpoint(cfg.endpointUrl);
    const keys = String(cfg.apiKeys || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const totalAttempts = Math.max(1, keys.length);
    let lastErr = null;

    for (let attempt = 0; attempt < totalAttempts; attempt++) {
        const keyIdx = keys.length ? (runtime.keyIndexMap[roleKey] || 0) % keys.length : 0;
        const apiKey = keys[keyIdx] || '';
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        if (cfg.cacheSessionKey) headers['X-Session-Id'] = String(cfg.cacheSessionKey).trim();

        const buildBody = (allowExtraFlags = true) => {
            const body = {
                model: String(cfg.model || '').trim() || 'gpt-4o-mini',
                messages,
                temperature: Number(cfg.temperature ?? 0.2),
                max_tokens: Number(cfg.maxTokens || 1600),
                stream: false,
            };
            if (allowExtraFlags && jsonMode) {
                body.response_format = { type: 'json_object' };
            }
            if (allowExtraFlags && cfg.cacheSessionKey) {
                body.prompt_cache_key = String(cfg.cacheSessionKey).trim();
            }
            if (allowExtraFlags && cfg.disableThinking) {
                if (/openrouter/i.test(endpoint)) body.reasoning = { exclude: true };
            }
            return body;
        };

        const hasExtraFlags = Boolean(jsonMode || cfg.cacheSessionKey || (cfg.disableThinking && /openrouter/i.test(endpoint)));
        let res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(buildBody(true)) });
        if (res.status === 400 && hasExtraFlags) {
            res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(buildBody(false)) });
        }
        if (res.status === 429 && keys.length > 1) {
            runtime.keyIndexMap[roleKey] = (keyIdx + 1) % keys.length;
            debugLog(`HTTP 429 on ${roleKey} key #${keyIdx + 1}; rotating to key #${runtime.keyIndexMap[roleKey] + 1}`);
            lastErr = new Error(`HTTP 429 Rate Limit on key #${keyIdx + 1}`);
            continue;
        }
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`HTTP ${res.status} (${res.statusText || 'Error'}): ${errTxt.slice(0, 220)}`);
        }
        const json = await res.json();
        const text = extractTextFromApiResponse(json);
        if (!text) throw new Error('Empty response text from OpenAI-Compatible endpoint.');
        return text;
    }
    throw lastErr || new Error('All API keys exhausted on HTTP 429.');
}

async function callGeminiRest(cfg, messages, roleKey, { jsonMode = false } = {}) {
    const model = String(cfg.model || '').trim() || 'gemini-2.5-flash';
    const base = String(cfg.endpointUrl || '').trim().replace(/\/+$/, '');
    const rootUrl = base && /generativelanguage\.googleapis\.com/i.test(base)
        ? base
        : 'https://generativelanguage.googleapis.com/v1beta';
    const keys = String(cfg.apiKeys || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!keys.length) throw new Error('Gemini REST requires at least one API key.');

    const sysParts = messages.filter(m => m.role === 'system').map(m => ({ text: m.content }));
    const contents = messages.filter(m => m.role !== 'system').map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
    }));

    const buildPayload = (includeExtras = true) => {
        const payload = {
            contents,
            generationConfig: {
                temperature: Number(cfg.temperature ?? 0.2),
                maxOutputTokens: Number(cfg.maxTokens || 1600),
            },
        };
        if (includeExtras && jsonMode) {
            payload.generationConfig.responseMimeType = 'application/json';
        }
        if (sysParts.length) payload.systemInstruction = { parts: sysParts };
        if (cfg.geminiBlockNone) {
            payload.safetySettings = [
                'HARM_CATEGORY_HARASSMENT',
                'HARM_CATEGORY_HATE_SPEECH',
                'HARM_CATEGORY_SEXUALLY_EXPLICIT',
                'HARM_CATEGORY_DANGEROUS_CONTENT',
            ].map(category => ({ category, threshold: 'BLOCK_NONE' }));
        }
        if (includeExtras && cfg.disableThinking) {
            payload.generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        return payload;
    };

    let lastErr = null;
    for (let attempt = 0; attempt < keys.length; attempt++) {
        const keyIdx = (runtime.keyIndexMap[roleKey] || 0) % keys.length;
        const apiKey = keys[keyIdx];
        const url = `${rootUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        let res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(buildPayload(true)),
        });
        if (res.status === 400 && (cfg.disableThinking || jsonMode)) {
            res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(buildPayload(false)),
            });
        }
        if (res.status === 429 && keys.length > 1) {
            runtime.keyIndexMap[roleKey] = (keyIdx + 1) % keys.length;
            debugLog(`Gemini HTTP 429 on key #${keyIdx + 1}; rotating key.`);
            lastErr = new Error(`Gemini HTTP 429 on key #${keyIdx + 1}`);
            continue;
        }
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`Gemini HTTP ${res.status}: ${errTxt.slice(0, 220)}`);
        }
        const json = await res.json();
        const text = extractTextFromApiResponse(json);
        if (!text) throw new Error('Empty response text from Gemini REST.');
        return text;
    }
    throw lastErr || new Error('All Gemini keys exhausted on HTTP 429.');
}

async function callConnectionManager(cfg, messages) {
    const resolved = await resolveConnectionProfile(cfg.profileId, cfg.modelOverride, false);
    const ctx = getContext();
    const cmService = ctx?.ConnectionManagerRequestService;
    if (!cmService || typeof cmService.sendRequest !== 'function') {
        throw new Error('ConnectionManagerRequestService unavailable in this SillyTavern version.');
    }
    const maxTokens = Number(cfg.maxTokens || 1600);
    const custom = { stream: false, extractData: true, includePreset: false, includeInstruct: false };
    const overridePayload = {
        temperature: Number(cfg.temperature ?? 0.2),
        max_tokens: maxTokens,
    };
    if (resolved.effectiveModel) overridePayload.model = resolved.effectiveModel;
    const hasCacheKey = Boolean(cfg.cacheSessionKey && String(cfg.cacheSessionKey).trim());
    if (hasCacheKey) overridePayload.prompt_cache_key = String(cfg.cacheSessionKey).trim();
    if (cfg.disableThinking) {
        try {
            overridePayload.reasoning = { exclude: true };
        } catch { /* ignore */ }
    }

    let result;
    try {
        result = await cmService.sendRequest(resolved.id, messages, maxTokens, custom, overridePayload);
    } catch (err) {
        if (hasCacheKey) {
            delete overridePayload.prompt_cache_key;
            result = await cmService.sendRequest(resolved.id, messages, maxTokens, custom, overridePayload);
        } else {
            throw err;
        }
    }
    const text = extractTextFromApiResponse(result);
    if (!text) throw new Error(`Connection Manager returned empty content for profile "${resolved.name}".`);
    return text;
}

async function callActiveStFallback(cfg, messages) {
    const ctx = getContext();
    if (typeof ctx?.generateRaw === 'function') {
        const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
        const userPrompt = messages.filter(m => m.role !== 'system').map(m => m.content).join('\n\n');
        const res = await ctx.generateRaw({
            prompt: userPrompt,
            systemPrompt: sys,
            responseLength: Number(cfg.maxTokens || 1500),
            quietToLoud: false,
        });
        if (!res) throw new Error('Active SillyTavern generateRaw returned empty output.');
        return String(res);
    }
    throw new Error('SillyTavern generateRaw fallback is unavailable.');
}

async function executeBackendDirect(cfg, messages, roleKey, opts = {}) {
    if (cfg.mode === 'A') return await callConnectionManager(cfg, messages);
    if (cfg.mode === 'B_OAI') return await callOpenAICompatible(cfg, messages, roleKey, opts);
    if (cfg.mode === 'B_GEMINI') return await callGeminiRest(cfg, messages, roleKey, opts);
    if (cfg.mode === 'C_ST') return await callActiveStFallback(cfg, messages);
    throw new Error(`Unsupported backend mode: ${cfg.mode}`);
}

async function invokeBackend(roleKey, messages, opts = {}) {
    const s = getSettings();
    const cfg = s.backends?.[roleKey];
    if (!cfg) throw new Error(`Missing backend configuration for "${roleKey}".`);
    try {
        clearErrorBanner();
        return await executeBackendDirect(cfg, messages, roleKey, opts);
    } catch (primaryErr) {
        const fb = s.backends?.fallback;
        if (roleKey !== 'fallback' && fb?.enabled) {
            debugLog(`Primary backend "${roleKey}" failed (${primaryErr.message}); engaging Mode C Fallback (${fb.mode}).`);
            try {
                return await executeBackendDirect(fb, messages, 'fallback', opts);
            } catch (fbErr) {
                const combined = `${roleKey} failed [${primaryErr.message}] | Fallback failed [${fbErr.message}]`;
                showErrorBanner(combined);
                throw new Error(combined);
            }
        }
        showErrorBanner(`${roleKey} failed: ${primaryErr.message}`);
        throw primaryErr;
    }
}

async function testBackendConnection(roleKey) {
    const box = document.getElementById(`nm-test-result-${roleKey}`);
    const s = getSettings();
    const cfg = s.backends?.[roleKey];
    if (!cfg) return;
    if (box) box.textContent = 'Testing connection...';
    try {
        let profileInfo = '';
        if (cfg.mode === 'A') {
            const resolved = await resolveConnectionProfile(cfg.profileId, cfg.modelOverride, true);
            profileInfo = `Profile="${resolved.name}" API=${resolved.api || 'default'} Model=${resolved.effectiveModel || '(profile default)'} Secret=${resolved.hasSecretEntry ? 'OK' : 'None'} | `;
        }
        const reply = await executeBackendDirect(cfg, [
            { role: 'system', content: 'Reply with ONLY the word PONG.' },
            { role: 'user', content: 'PING' },
        ], roleKey);
        if (box) box.textContent = `OK: ${profileInfo}Reply: ${reply.trim().slice(0, 80)}`;
        clearErrorBanner();
    } catch (err) {
        const msg = `FAILED: ${err?.message || err}`;
        if (box) box.textContent = msg;
        showErrorBanner(`${roleKey} Test Connection ${msg}`);
    }
}

function normalizeStringArray(val) {
    if (Array.isArray(val)) return val.map(v => String(v || '').trim()).filter(Boolean);
    if (typeof val === 'string') return val.split(/[,;|]/).map(v => v.trim()).filter(Boolean);
    return [];
}

function emptyParsedResult() {
    return { recaps: [], chapters: [], wiki: [], states: [], secrets: [], pinned: [], chapter: null };
}

function salvageJsonArrayByKey(raw, key) {
    const idx = raw.search(new RegExp(`["']?${key}["']?\\s*:\\s*\\[`, 'i'));
    if (idx < 0) return [];
    const start = raw.indexOf('[', idx);
    if (start < 0) return [];
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < raw.length; i++) {
        const ch = raw[i];
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (ch === '[') depth++;
        else if (ch === ']') {
            depth--;
            if (depth === 0) {
                const slice = raw.slice(start, i + 1).replace(/,\s*([}\]])/g, '$1');
                try {
                    const arr = JSON.parse(slice);
                    return Array.isArray(arr) ? arr : [];
                } catch {
                    return [];
                }
            }
        }
    }
    return [];
}

function parseTagFallbackBlocks(raw) {
    const out = emptyParsedResult();
    const lines = String(raw || '').split(/\r?\n/);
    let curTier = '';
    let curObj = {};

    const flush = () => {
        if (!curTier || !Object.keys(curObj).length) return;
        const textBody = curObj.content || curObj.secret || curObj.summary || curObj.details || '';
        if (curTier === 'recap' && (curObj.title || textBody)) {
            out.recaps.push({ title: curObj.title || 'Scene Recap', content: textBody, actors: normalizeStringArray(curObj.actors) });
        } else if (curTier === 'chapter' && (curObj.title || textBody)) {
            const ch = { title: curObj.title || 'Chapter', content: textBody, tags: normalizeStringArray(curObj.tags) };
            out.chapters.push(ch);
            if (!out.chapter) out.chapter = ch;
        } else if (curTier === 'wiki' && (curObj.name || curObj.title || textBody)) {
            out.wiki.push({
                name: curObj.name || curObj.title || 'Entity',
                category: curObj.category || 'Lore',
                aliases: normalizeStringArray(curObj.aliases),
                keywords: normalizeStringArray(curObj.keywords),
                content: textBody,
                knownBy: normalizeStringArray(curObj.knownby),
            });
        } else if (curTier === 'state' && (curObj.character || curObj.name || textBody)) {
            out.states.push({
                character: curObj.character || curObj.name || 'Unknown',
                location: curObj.location || '',
                mood: curObj.mood || '',
                status: curObj.status || '',
                inventory: curObj.inventory || '',
                relationships: curObj.relationships || '',
                goals: curObj.goals || '',
                content: textBody,
            });
        } else if (curTier === 'secret' && (curObj.title || curObj.secret || textBody)) {
            out.secrets.push({
                title: curObj.title || 'Secret',
                secret: curObj.secret || textBody,
                knownBy: normalizeStringArray(curObj.knownby),
                unknownTo: normalizeStringArray(curObj.unknownto),
                severity: curObj.severity || 'medium',
                keywords: normalizeStringArray(curObj.keywords),
            });
        } else if (curTier === 'pinned' && (curObj.title || textBody)) {
            out.pinned.push({
                title: curObj.title || 'Pinned Fact',
                content: textBody || curObj.title,
                category: curObj.category || 'Canon',
            });
        }
        curObj = {};
    };

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const hdr = line.match(/^\[?(RECAP|CHAPTER|WIKI|STATE|SECRET|PINNED)\]?\s*:?\s*(.*)$/i);
        if (hdr) {
            flush();
            curTier = hdr[1].toLowerCase();
            if (hdr[2]) curObj.title = hdr[2].trim();
            continue;
        }
        const kv = line.match(/^([A-Za-z][A-Za-z0-9 _-]{1,24})\s*:\s*(.+)$/);
        if (kv && curTier) {
            const key = kv[1].toLowerCase().replace(/[\s_-]+/g, '');
            curObj[key] = kv[2].trim();
        } else if (curTier) {
            curObj.content = curObj.content ? `${curObj.content} ${line}` : line;
        }
    }
    flush();
    return out;
}

function parseStructuredMemoryOutput(rawText) {
    let cleaned = String(rawText || '')
        .replace(new RegExp('\\x60\\x60\\x60(?:json)?', 'gi'), '')
        .replace(/\x60\x60\x60/g, '')
        .trim();

    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        const candidate = cleaned.slice(firstBrace, lastBrace + 1).replace(/,\s*([}\]])/g, '$1');
        try {
            const parsed = JSON.parse(candidate);
            const res = emptyParsedResult();
            for (const k of ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']) {
                if (Array.isArray(parsed[k])) res[k] = parsed[k];
            }
            if (isPlainObj(parsed.chapter)) res.chapter = parsed.chapter;
            return { ok: true, mode: 'json', data: res };
        } catch { /* fall through */ }
    }

    const salvaged = emptyParsedResult();
    let count = 0;
    for (const k of ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned']) {
        const arr = salvageJsonArrayByKey(cleaned, k);
        if (arr.length) {
            salvaged[k] = arr;
            count += arr.length;
        }
    }
    if (count > 0) return { ok: true, mode: 'partial-json', data: salvaged };

    const tagged = parseTagFallbackBlocks(cleaned);
    const tagCount = tagged.recaps.length + tagged.chapters.length + tagged.wiki.length + tagged.states.length + tagged.secrets.length + tagged.pinned.length;
    if (tagCount > 0) return { ok: true, mode: 'tag-fallback', data: tagged };

    return { ok: false, mode: 'failed', data: emptyParsedResult() };
}

function getActiveGroup(ctx) {
    if (!ctx?.groupId || !Array.isArray(ctx?.groups)) return null;
    return ctx.groups.find(g => g.id === ctx.groupId) || null;
}

function getKnownChatCharacters() {
    const ctx = getContext();
    const names = new Set();
    if (ctx?.name1) names.add(ctx.name1);
    if (ctx?.name2) names.add(ctx.name2);
    const activeGroup = getActiveGroup(ctx);
    if (Array.isArray(activeGroup?.members)) {
        for (const m of activeGroup.members) {
            if (typeof m === 'string') {
                const c = Array.isArray(ctx?.characters)
                    ? ctx.characters.find(ch => ch.avatar === m || ch.name === m)
                    : null;
                names.add(c?.name || m.replace(/\.(png|webp|jpe?g)$/i, ''));
            } else if (m?.name) {
                names.add(m.name);
            }
        }
    }
    const mem = getChatMemory();
    for (const st of mem.tiers.states) {
        if (st.character) names.add(st.character);
    }
    return [...names].filter(Boolean);
}

function getRecentChatWindow(lookbackCount, upToIdx = null) {
    const msgs = Array.isArray(chat) ? chat : [];
    const maxIdx = upToIdx === null ? msgs.length - 1 : Math.min(msgs.length - 1, upToIdx);
    const start = Math.max(0, maxIdx - Math.max(1, lookbackCount) + 1);
    const lines = [];
    for (let i = start; i <= maxIdx; i++) {
        if (msgs[i]) lines.push(`${msgs[i].name || ''}: ${stripThinkingAndRegex(msgs[i].mes || '')}`);
    }
    const combined = lines.join('\n').toLowerCase();
    const allChars = getKnownChatCharacters();
    const presentChars = allChars.filter(c => combined.includes(c.toLowerCase()));
    return { combined, presentChars: presentChars.length ? presentChars : allChars, maxIdx };
}

function computeDiffItems(parsedData, msgEndIdx, presentChars) {
    const mem = getChatMemory();
    const s = getSettings();
    const items = [];

    const checkProtectedOrDup = (tier, keyText, bodyText, matcherFn) => {
        const existing = mem.tiers[tier].find(matcherFn);
        if (existing) {
            if (s.preserveManualEdits && (existing.manualEdited || existing.pinned)) {
                return { action: 'skip-protected', existingId: existing.id, protectedSkip: true };
            }
            const sim = jaccardSim(bodyText, existing.content || existing.secret || '');
            if (sim >= 0.88) {
                return { action: 'dedup', existingId: existing.id, protectedSkip: false };
            }
            return { action: 'update', existingId: existing.id, protectedSkip: false };
        }
        const nearDup = mem.tiers[tier].find(e => jaccardSim(`${keyText} ${bodyText}`, `${e.title || e.name || e.character || ''} ${e.content || e.secret || ''}`) >= 0.85);
        if (nearDup) return { action: 'dedup', existingId: nearDup.id, protectedSkip: false };
        return { action: 'add', existingId: null, protectedSkip: false };
    };

    for (const r of (parsedData.recaps || [])) {
        if (!r?.content && !r?.title) continue;
        const status = checkProtectedOrDup('recaps', r.title || '', r.content || '', e => e.title && r.title && e.title.toLowerCase() === r.title.toLowerCase() && e.msgIndex === msgEndIdx);
        items.push({
            id: uid('diff'),
            tier: 'recaps',
            title: r.title || `Scene @ #${msgEndIdx + 1}`,
            content: r.content || '',
            meta: { actors: normalizeStringArray(r.actors) },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    for (const w of (parsedData.wiki || [])) {
        if (!w?.name && !w?.content) continue;
        const name = w.name || 'Entity';
        const kb = normalizeStringArray(w.knownBy);
        const effKb = s.sharedSceneEpistemic && !kb.length ? [...presentChars] : kb;
        const status = checkProtectedOrDup('wiki', name, w.content || '', e => e.name?.toLowerCase() === name.toLowerCase());
        items.push({
            id: uid('diff'),
            tier: 'wiki',
            title: name,
            content: w.content || '',
            meta: {
                category: w.category || 'Lore',
                aliases: normalizeStringArray(w.aliases),
                keywords: normalizeStringArray(w.keywords?.length ? w.keywords : [name]),
                knownBy: effKb,
            },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    for (const st of (parsedData.states || [])) {
        if (!st?.character) continue;
        const summary = [
            st.location ? `Location: ${st.location}` : '',
            st.mood ? `Mood: ${st.mood}` : '',
            st.status ? `Status: ${st.status}` : '',
            st.inventory ? `Inventory: ${st.inventory}` : '',
            st.relationships ? `Relationships: ${st.relationships}` : '',
            st.goals ? `Goals: ${st.goals}` : '',
            st.content || '',
        ].filter(Boolean).join(' | ');
        const status = checkProtectedOrDup('states', st.character, summary, e => e.character?.toLowerCase() === st.character.toLowerCase());
        items.push({
            id: uid('diff'),
            tier: 'states',
            title: st.character,
            content: summary,
            meta: {
                character: st.character,
                location: st.location || '',
                mood: st.mood || '',
                status: st.status || '',
                inventory: st.inventory || '',
                relationships: st.relationships || '',
                goals: st.goals || '',
            },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    for (const sec of (parsedData.secrets || [])) {
        if (!sec?.secret && !sec?.title) continue;
        const unknownTo = normalizeStringArray(sec.unknownTo);
        let knownBy = normalizeStringArray(sec.knownBy);
        if (s.sharedSceneEpistemic && !knownBy.length) {
            knownBy = presentChars.filter(c => !unknownTo.some(u => u.toLowerCase() === c.toLowerCase()));
        }
        const status = checkProtectedOrDup('secrets', sec.title || '', sec.secret || '', e => e.title?.toLowerCase() === String(sec.title || '').toLowerCase());
        items.push({
            id: uid('diff'),
            tier: 'secrets',
            title: sec.title || 'Secret',
            content: sec.secret || '',
            meta: {
                knownBy,
                unknownTo,
                severity: sec.severity || 'medium',
                keywords: normalizeStringArray(sec.keywords),
            },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    for (const p of (parsedData.pinned || [])) {
        if (!p?.content && !p?.title) continue;
        const status = checkProtectedOrDup('pinned', p.title || '', p.content || '', e => e.title?.toLowerCase() === String(p.title || '').toLowerCase());
        items.push({
            id: uid('diff'),
            tier: 'pinned',
            title: p.title || 'Canon Fact',
            content: p.content || p.title || '',
            meta: { category: p.category || 'Canon' },
            ...status,
            checked: !status.protectedSkip && status.action !== 'dedup',
        });
    }

    return items;
}

async function applyDiffItems(items, msgEndIdx, label = 'Extraction Apply') {
    const mem = getChatMemory();
    const s = getSettings();
    let applied = 0;
    let deduped = 0;
    let skipped = 0;
    let staticTouched = false;

    createCheckpoint(label);

    for (const it of items) {
        if (!it.checked) {
            if (it.action === 'dedup') deduped++;
            else skipped++;
            continue;
        }
        if (it.tier === 'chapters' || it.tier === 'pinned') staticTouched = true;

        const baseFields = {
            msgIndex: msgEndIdx,
            timestamp: Date.now(),
            pinned: it.tier === 'pinned',
            manualEdited: Boolean(it.manualEdited),
        };

        if (it.action === 'update' && it.existingId) {
            const idx = mem.tiers[it.tier].findIndex(e => e.id === it.existingId);
            if (idx >= 0) {
                const prev = mem.tiers[it.tier][idx];
                if (s.preserveManualEdits && (prev.manualEdited || prev.pinned) && !it.forceOverride) {
                    skipped++;
                    continue;
                }
                const cleanMeta = { ...it.meta };
                if (it.tier === 'states') {
                    for (const k of ['location', 'mood', 'status', 'inventory', 'relationships', 'goals']) {
                        if (!cleanMeta[k] && prev[k]) cleanMeta[k] = prev[k];
                    }
                }
                const updated = { ...prev, ...baseFields, ...cleanMeta, pinned: prev.pinned || it.tier === 'pinned' };
                if (it.tier === 'wiki') { updated.name = it.title; updated.content = it.content; }
                else if (it.tier === 'secrets') { updated.title = it.title; updated.secret = it.content; }
                else if (it.tier === 'states') { updated.character = it.meta?.character || it.title; updated.content = it.content; }
                else { updated.title = it.title; updated.content = it.content; }
                mem.tiers[it.tier][idx] = updated;
                applied++;
                continue;
            }
        }

        if (it.tier === 'recaps') {
            mem.tiers.recaps.push({ id: uid('rec'), title: it.title, content: it.content, actors: it.meta?.actors || [], msgStart: msgEndIdx, msgEnd: msgEndIdx, ...baseFields });
        } else if (it.tier === 'wiki') {
            mem.tiers.wiki.push({ id: uid('wik'), name: it.title, category: it.meta?.category || 'Lore', aliases: it.meta?.aliases || [], keywords: it.meta?.keywords || [it.title], content: it.content, knownBy: it.meta?.knownBy || [], ...baseFields });
        } else if (it.tier === 'states') {
            mem.tiers.states.push({ id: uid('sta'), character: it.meta?.character || it.title, location: it.meta?.location || '', mood: it.meta?.mood || '', status: it.meta?.status || '', inventory: it.meta?.inventory || '', relationships: it.meta?.relationships || '', goals: it.meta?.goals || '', content: it.content, ...baseFields });
        } else if (it.tier === 'secrets') {
            mem.tiers.secrets.push({ id: uid('sec'), title: it.title, secret: it.content, knownBy: it.meta?.knownBy || [], unknownTo: it.meta?.unknownTo || [], severity: it.meta?.severity || 'medium', keywords: it.meta?.keywords || [], ...baseFields });
        } else if (it.tier === 'pinned') {
            mem.tiers.pinned.push({ id: uid('pin'), title: it.title, content: it.content, category: it.meta?.category || 'Canon', ...baseFields, pinned: true });
        }
        applied++;
    }

    mem.stats.done = (mem.stats.done || 0) + applied;
    mem.stats.skip = (mem.stats.skip || 0) + skipped;
    mem.stats.dedup = (mem.stats.dedup || 0) + deduped;
    if (staticTouched && !s.cacheLockMode) invalidateCacheLock();

    await saveChatMemory();
    buildInjectionPrompts();
    updateStatusPill();
    return { applied, skipped, deduped };
}

function budgetListToText(entries, formatFn, maxTok) {
    if (!entries.length) return { text: '', used: 0, max: maxTok, trimmed: false, overflow: false };
    const lines = [];
    let used = 0;
    let trimmed = false;
    let overflow = false;
    for (const item of entries) {
        const line = formatFn(item);
        const tok = estimateTokens(line);
        if (used + tok > maxTok) {
            if (!lines.length && maxTok > 20) {
                const charCap = Math.max(60, Math.floor(maxTok * 3.5));
                lines.push(line.slice(0, charCap) + '...');
                used = maxTok;
                overflow = true;
            }
            trimmed = true;
            break;
        }
        lines.push(line);
        used += tok;
    }
    return { text: lines.join('\n'), used, max: maxTok, trimmed, overflow };
}

function buildInjectionPrompts({ forceRefreshStatic = false, countCacheTurn = false } = {}) {
    const s = getSettings();
    const mem = getChatMemory();
    const role = Number(s.injectionRole ?? 0);
    const staticPlacement = Number(s.staticPlacement ?? 0);
    const staticDepth = Math.max(0, Number(s.staticDepth ?? 12));
    const dynamicDepth = Math.min(4, Math.max(1, Number(s.dynamicDepth ?? 2)));

    if (!s.enabled || !s.enableInjection) {
        setExtensionPrompt('nexus_memory_static', '', staticPlacement, staticDepth, true, role);
        setExtensionPrompt('nexus_memory_dynamic', '', extension_prompt_types?.IN_CHAT ?? 1, dynamicDepth, true, role);
        runtime.lastStaticTokens = 0;
        runtime.lastDynamicTokens = 0;
        runtime.lastTierStats = {};
        updateTokenBarUI();
        updateStatusPill();
        return { staticText: '', dynamicText: '' };
    }

    const mult = s.autoTuneBudgets ? 1.15 : 1.0;
    const effBudget = k => Math.max(32, Math.round((Number(s.budgets?.[k]) || 500) * mult));
    const maxMsgIdx = Array.isArray(chat) ? chat.length - 1 : 999999;
    const guardFn = item => !s.spoilerGuard || typeof item.msgIndex !== 'number' || item.msgIndex <= maxMsgIdx;

    // 1. PREPARE ALL TIERS & ROUTE TO STATIC (CACHED) VS DYNAMIC (LIVE DEPTH)
    const zones = Object.assign({
        chapters: 'static',
        pinned: 'static',
        recaps: 'dynamic',
        states: 'dynamic',
        secrets: 'static',
        wiki: 'static',
    }, s.injectionZone || {});

    const { combined: recentText, presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);

    const chapList = mem.tiers.chapters.filter(guardFn);
    const pinList = mem.tiers.pinned.filter(guardFn);
    const recapsList = [...mem.tiers.recaps].filter(guardFn).slice(-12);
    const statesList = mem.tiers.states.filter(guardFn);

    const secretsList = mem.tiers.secrets.filter(guardFn).filter(sec => {
        if (zones.secrets === 'static' || !s.filterSecretsByPresentChars || !presentChars.length) return true;
        const kb = (sec.knownBy || []).map(x => x.toLowerCase());
        const ut = (sec.unknownTo || []).map(x => x.toLowerCase());
        return presentChars.some(c => kb.includes(c.toLowerCase()) || ut.includes(c.toLowerCase())) || (!kb.length && !ut.length);
    });

    const wikiList = mem.tiers.wiki.filter(guardFn).filter(w => {
        if (zones.wiki === 'static' || w.pinned || !s.filterWikiByRecentMention || !recentText) return true;
        const terms = [w.name, ...(w.aliases || []), ...(w.keywords || [])].filter(Boolean);
        return terms.some(t => recentText.includes(String(t).toLowerCase()));
    });

    const chapRes = budgetListToText(chapList, c => `- [Chapter ${c.chapterNum || '?'}: ${c.title}] ${c.content}`.trim(), effBudget('chapters'));
    const pinRes = budgetListToText(pinList, p => `- [${p.category || 'Canon'}] ${p.title}: ${p.content}`, effBudget('pinned'));
    const recapRes = budgetListToText(recapsList, r => `- ${r.title}: ${r.content}`, effBudget('recaps'));
    const stateRes = budgetListToText(statesList, st => `- ${st.character}: ${st.content}`, effBudget('states'));
    const secRes = budgetListToText(secretsList, sc => `- ${sc.title} (KnownBy: ${(sc.knownBy || []).join(', ') || 'None'} | UnknownTo: ${(sc.unknownTo || []).join(', ') || 'Others'}): ${sc.secret}`, effBudget('secrets'));
    const wikiRes = budgetListToText(wikiList, w => `- ${w.name} [${w.category || 'Lore'}]: ${w.content}`, effBudget('wiki'));

    const staticSections = [];
    const dynamicSections = [];
    const routeSection = (tierKey, text, header) => {
        if (!text) return;
        const block = `${header}\n${text}`;
        if (zones[tierKey] === 'static') staticSections.push(block);
        else dynamicSections.push(block);
    };

    routeSection('pinned', pinRes.text, '## Pinned Canon');
    routeSection('chapters', chapRes.text, '## Chapter Archives');
    routeSection('wiki', wikiRes.text, zones.wiki === 'static' ? '## World & Character Wiki' : '## Relevant Wiki');
    routeSection('secrets', secRes.text, '## Secrets & Epistemic Boundaries');
    routeSection('recaps', recapRes.text, '## Rolling Recaps');
    routeSection('states', stateRes.text, '## Character States');

    const buildFreshStatic = () => {
        const parts = [];
        if (s.knowledgeBoundaries && staticSections.length) {
            parts.push('[EPISTEMIC RULE: Characters may ONLY act on facts, secrets, and events explicitly known to them in KnownBy or witnessed directly. Never leak hidden secrets across characters.]');
        }
        parts.push(...staticSections);
        return parts.length ? `[NEXUS_MEMORY_STATIC]\n${parts.join('\n\n')}\n[/NEXUS_MEMORY_STATIC]` : '';
    };

    let staticText = '';
    if (s.cacheLockMode) {
        if (!forceRefreshStatic && mem.cacheLock?.snapshotText && mem.cacheLock.turnsRemaining > 0) {
            staticText = mem.cacheLock.snapshotText;
            if (countCacheTurn) {
                mem.cacheLock.turnsRemaining = Math.max(0, mem.cacheLock.turnsRemaining - 1);
                mem.cacheLock.hits = (mem.cacheLock.hits || 0) + 1;
            }
        } else {
            staticText = buildFreshStatic();
            mem.cacheLock = {
                snapshotText: staticText,
                snapshotHash: hashString(staticText),
                turnsRemaining: Math.max(1, Number(s.cacheLockHoldTurns) || 8),
                hits: mem.cacheLock?.hits || 0,
                lockedAtMsgIdx: maxMsgIdx,
            };
        }
    } else {
        staticText = buildFreshStatic();
    }

    const dynParts = [];
    if (s.knowledgeBoundaries && !staticSections.length && dynamicSections.length) {
        dynParts.push('[EPISTEMIC RULE: Characters may ONLY act on facts, secrets, and events explicitly known to them in KnownBy or witnessed directly. Never leak hidden secrets across characters.]');
    }
    dynParts.push(...dynamicSections);
    const dynamicText = dynParts.length ? `[NEXUS_MEMORY_DYNAMIC]\n${dynParts.join('\n\n')}\n[/NEXUS_MEMORY_DYNAMIC]` : '';

    setExtensionPrompt('nexus_memory_static', staticText, staticPlacement, staticDepth, false, role);
    setExtensionPrompt('nexus_memory_dynamic', dynamicText, extension_prompt_types?.IN_CHAT ?? 1, dynamicDepth, false, role);

    runtime.lastStaticTokens = estimateTokens(staticText);
    runtime.lastDynamicTokens = estimateTokens(dynamicText);
    runtime.lastTierStats = {
        chapters: chapRes,
        pinned: pinRes,
        recaps: recapRes,
        states: stateRes,
        secrets: secRes,
        wiki: wikiRes,
    };

    updateTokenBarUI();
    updateStatusPill();
    return { staticText, dynamicText };
}

function buildSidePromptText() {
    const s = getSettings();
    const sp = s.sidePrompts || {};
    const lines = [];
    if (sp.relationships) lines.push('- Track relationship shifts, trust levels, alliances, and betrayals.');
    if (sp.inventory) lines.push('- Track exact inventory changes, item quantities, currency, and worn gear.');
    if (sp.quests) lines.push('- Track active quests, promises, oaths, deadlines, and unresolved threats.');
    if (sp.causalChain) lines.push('- Preserve explicit cause-and-effect chains explaining WHY key events happened.');
    if (sp.custom && sp.custom.trim()) lines.push(`- Custom instructions: ${sp.custom.trim()}`);
    return lines.length ? `Active Side-Prompt Trackers:\n${lines.join('\n')}` : '';
}

function buildExistingMemorySummary(mem) {
    const bits = [];
    if (mem.tiers.pinned.length) bits.push('Pinned: ' + mem.tiers.pinned.slice(-8).map(p => `${p.title}: ${p.content}`).join(' | '));
    if (mem.tiers.states.length) bits.push('States: ' + mem.tiers.states.map(s => `${s.character}(${s.location || '?'}; ${s.status || ''})`).join(' | '));
    if (mem.tiers.recaps.length) bits.push('Recent Recaps: ' + mem.tiers.recaps.slice(-4).map(r => `${r.title}: ${r.content}`).join(' | '));
    if (mem.tiers.wiki.length) bits.push('Wiki Names: ' + mem.tiers.wiki.slice(-15).map(w => w.name).join(', '));
    return bits.join('\n') || '(none yet)';
}

function renderPromptTemplate(tpl, vars) {
    let out = String(tpl || '');
    for (const [k, v] of Object.entries(vars)) {
        out = out.split(`{{${k}}}`).join(String(v ?? ''));
    }
    return out;
}

async function scanAndExtract({ manual = false } = {}) {
    const s = getSettings();
    if (!s.enabled && !manual) return { ok: false, reason: 'disabled' };
    if (runtime.busy) return { ok: false, reason: 'busy' };
    if (!Array.isArray(chat) || !chat.length) return { ok: false, reason: 'empty-chat' };

    const mem = getChatMemory();
    const kept = Math.max(0, Number(s.shortTermKeptMsgs) || 0);
    const maxProcessable = manual ? chat.length - 1 : chat.length - 1 - kept;
    if (maxProcessable <= mem.lastProcessedMsgIdx) {
        buildInjectionPrompts();
        if (manual) showSuccessBanner('Memory is already up to date.');
        return { ok: true, processed: 0 };
    }

    const batchSize = Math.max(1, Number(s.extractionBatchSize) || 6);
    const candidates = [];
    let skippedCount = 0;
    for (let i = mem.lastProcessedMsgIdx + 1; i <= maxProcessable; i++) {
        const msg = chat[i];
        if (!msg) continue;
        if (!s.includeHidden && msg.is_system) {
            skippedCount++;
            continue;
        }
        const cleanText = stripThinkingAndRegex(msg.mes || '');
        if (!cleanText && s.skipEmptyBatches) {
            skippedCount++;
            continue;
        }
        candidates.push({ idx: i, name: msg.name || (msg.is_user ? 'User' : 'Char'), text: cleanText });
    }

    if (!candidates.length) {
        mem.stats.skip = (mem.stats.skip || 0) + skippedCount;
        mem.lastProcessedMsgIdx = maxProcessable;
        mem.lastProcessedMsgHash = computeChatTailHash(maxProcessable);
        await saveChatMemory();
        updateStatusPill();
        if (manual) showSuccessBanner('Scan complete (no extractable text found).');
        return { ok: true, processed: 0 };
    }

    if (!manual && candidates.length < batchSize) {
        updateStatusPill();
        return { ok: true, processed: 0, queued: candidates.length };
    }

    const batches = [];
    for (let i = 0; i < candidates.length; i += batchSize) {
        batches.push(candidates.slice(i, i + batchSize));
    }

    runtime.busy = true;
    runtime.stopRequested = false;
    runtime.queueCount = batches.length;
    updateStatusPill();

    let totalApplied = 0;
    let openedReview = false;
    try {
        for (let bIdx = 0; bIdx < batches.length; bIdx++) {
            while (runtime.paused && !runtime.stopRequested) {
                updateStatusPill();
                await new Promise(r => setTimeout(r, 250));
            }
            if (runtime.stopRequested) {
                runtime.statusText = 'Stopped';
                break;
            }

            const batch = batches[bIdx];
            runtime.queueCount = batches.length - bIdx;
            const startMsg = batch[0].idx;
            const endMsg = batch[batch.length - 1].idx;
            runtime.statusText = `Scanning ${bIdx + 1}/${batches.length} (#${startMsg + 1}-#${endMsg + 1})`;
            updateStatusPill();

            const transcript = batch.map(m => `[#${m.idx + 1}] ${m.name}: ${m.text}`).join('\n\n');
            if (!transcript.trim() && s.skipEmptyBatches) {
                mem.stats.skip = (mem.stats.skip || 0) + batch.length;
                mem.lastProcessedMsgIdx = endMsg;
                mem.lastProcessedMsgHash = computeChatTailHash(endMsg);
                continue;
            }

            const chars = getKnownChatCharacters();
            const prompt = renderPromptTemplate(s.templates.extraction, {
                CHARACTERS: chars.join(', ') || 'Unknown',
                SIDE_PROMPTS: buildSidePromptText(),
                EXISTING_MEMORY: buildExistingMemorySummary(mem),
                TRANSCRIPT: transcript,
            });

            const raw = await invokeBackend('fast', [
                { role: 'system', content: 'You are a precise structured JSON memory extractor.' },
                { role: 'user', content: prompt },
            ], { jsonMode: true });
            if (runtime.stopRequested) {
                runtime.statusText = 'Stopped';
                break;
            }

            const parsed = parseStructuredMemoryOutput(raw);
            if (!parsed.ok) {
                throw new Error('Could not parse structured memory output (JSON or Tag fallback).');
            }
            const { presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10, endMsg);
            const diffItems = computeDiffItems(parsed.data, endMsg, presentChars);

            if (!s.autoApply && diffItems.length) {
                openedReview = true;
                runtime.busy = false;
                runtime.queueCount = 0;
                updateStatusPill();
                const hasMoreBatches = bIdx < batches.length - 1;
                openDiffReviewModal(diffItems, async (editedItems) => {
                    await applyDiffItems(editedItems, endMsg, `Review #${startMsg + 1}-#${endMsg + 1}`);
                    if (skippedCount > 0) { mem.stats.skip = (mem.stats.skip || 0) + skippedCount; skippedCount = 0; }
                    mem.lastProcessedMsgIdx = endMsg;
                    mem.lastProcessedMsgHash = computeChatTailHash(endMsg);
                    await autoHideSummarizedMessages(endMsg);
                    await saveChatMemory();
                    if (hasMoreBatches) {
                        await scanAndExtract({ manual });
                        return;
                    }
                    // FIX: Check eligible non-pinned, non-manual recaps before triggering mergeChapters
                    const eligibleRecaps = mem.tiers.recaps.filter(
                        r => !r.mergedIntoChapter && !(s.preserveManualEdits && (r.manualEdited || r.pinned)),
                    );
                    if (s.autoMergeChapters && eligibleRecaps.length >= Math.max(2, Number(s.chapterMergeThreshold) || 5)) {
                        await mergeChapters({ manual: false });
                    }
                    if (s.lorebook?.enabled) await syncLorebook({ silent: true });
                    buildInjectionPrompts();
                });
                return { ok: true, awaitingReview: true };
            }

            const res = await applyDiffItems(diffItems, endMsg, `Batch #${startMsg + 1}-#${endMsg + 1}`);
            totalApplied += res.applied;
            if (skippedCount > 0) { mem.stats.skip = (mem.stats.skip || 0) + skippedCount; skippedCount = 0; }
            mem.lastProcessedMsgIdx = endMsg;
            mem.lastProcessedMsgHash = computeChatTailHash(endMsg);
            await autoHideSummarizedMessages(endMsg);
            await saveChatMemory();
        }

        // FIX: Check eligible non-pinned, non-manual recaps before triggering mergeChapters
        const eligibleRecaps = mem.tiers.recaps.filter(
            r => !r.mergedIntoChapter && !(s.preserveManualEdits && (r.manualEdited || r.pinned)),
        );
        if (s.autoMergeChapters && eligibleRecaps.length >= Math.max(2, Number(s.chapterMergeThreshold) || 5)) {
            await mergeChapters({ manual: false });
        }
        if (s.lorebook?.enabled) {
            await syncLorebook({ silent: true });
        }
        buildInjectionPrompts();
        return { ok: true, processed: totalApplied };
    } finally {
        const shouldRescan = !openedReview && runtime.rescanQueued && !runtime.stopRequested;
        runtime.rescanQueued = false;
        runtime.busy = false;
        runtime.stopRequested = false;
        runtime.queueCount = 0;
        runtime.statusText = 'Idle';
        updateStatusPill();
        if (shouldRescan) {
            setTimeout(() => {
                scanAndExtract({ manual: false }).catch(err => showErrorBanner(err?.message || err));
            }, 150);
        }
    }
}

async function mergeChapters({ manual = true } = {}) {
    const s = getSettings();
    const mem = getChatMemory();
    const threshold = Math.max(2, Number(s.chapterMergeThreshold) || 5);
    const eligible = mem.tiers.recaps.filter(
        r => !r.mergedIntoChapter && !(s.preserveManualEdits && (r.manualEdited || r.pinned)),
    );
    if (eligible.length < 2) {
        if (manual) showErrorBanner('Need at least 2 unmerged, non-protected Rolling Recaps to merge a chapter.');
        return false;
    }
    const countToMerge = manual ? Math.min(eligible.length, threshold) : threshold;
    if (eligible.length < countToMerge) return false;

    const slice = eligible.slice(0, countToMerge);
    const sliceIds = new Set(slice.map(r => r.id));
    runtime.busy = true;
    runtime.statusText = 'Merging Chapter';
    updateStatusPill();

    try {
        const recapText = slice.map((r, i) => `${i + 1}. ${r.title}: ${r.content}`).join('\n');
        const prompt = renderPromptTemplate(s.templates.merge, { RECAPS: recapText });
        const raw = await invokeBackend('heavy', [
            { role: 'system', content: 'You are a master continuity editor. Output valid JSON.' },
            { role: 'user', content: prompt },
        ], { jsonMode: true });
        const parsed = parseStructuredMemoryOutput(raw);
        const ch = parsed.data.chapter || parsed.data.chapters?.[0] || parsed.data.recaps?.[0];
        if (!ch || (!ch.content && !ch.title)) {
            throw new Error('Chapter merge returned empty content.');
        }

        createCheckpoint('Pre-Chapter Merge');
        const chapterNum = Math.max(0, ...mem.tiers.chapters.map(c => Number(c.chapterNum) || 0)) + 1;
        mem.tiers.chapters.push({
            id: uid('chap'),
            chapterNum,
            title: ch.title || `Chapter ${chapterNum}`,
            content: ch.content || ch.title,
            tags: normalizeStringArray(ch.tags),
            msgStart: slice[0].msgStart ?? slice[0].msgIndex ?? 0,
            msgEnd: slice[slice.length - 1].msgEnd ?? slice[slice.length - 1].msgIndex ?? 0,
            msgIndex: slice[slice.length - 1].msgIndex ?? 0,
            timestamp: Date.now(),
            pinned: false,
            manualEdited: false,
        });
        mem.tiers.recaps = mem.tiers.recaps.filter(r => !sliceIds.has(r.id));
        mem.stats.done = (mem.stats.done || 0) + 1;
        if (!s.cacheLockMode) invalidateCacheLock();
        await saveChatMemory();
        buildInjectionPrompts();
        if (s.lorebook?.enabled) await syncLorebook({ silent: true });
        if (manual) showSuccessBanner(`Merged Chapter ${chapterNum}: ${ch.title || ''}`);
        return true;
    } finally {
        runtime.busy = false;
        runtime.statusText = 'Idle';
        updateStatusPill();
    }
}

async function clipMemory(clipText) {
    const s = getSettings();
    const text = String(clipText || '').trim();
    if (!text) throw new Error('Provide text to /nm-clip <text>.'); 

    runtime.busy = true;
    runtime.statusText = 'Clipping Fact';
    updateStatusPill();
    try {
        const prompt = renderPromptTemplate(s.templates.clip, {
            CHARACTERS: getKnownChatCharacters().join(', ') || 'Unknown',
            CLIP_TEXT: stripThinkingAndRegex(text),
        });
        const raw = await invokeBackend('clip', [
            { role: 'system', content: 'Extract structured JSON memory from the provided clip.' },
            { role: 'user', content: prompt },
        ], { jsonMode: true });
        const parsed = parseStructuredMemoryOutput(raw);
        if (!parsed.ok) throw new Error('Clip output could not be parsed.');

        const msgIdx = Math.max(0, (Array.isArray(chat) ? chat.length : 1) - 1);
        const { presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);
        const diffItems = computeDiffItems(parsed.data, msgIdx, presentChars);
        if (!s.autoApply && diffItems.length) {
            openDiffReviewModal(diffItems, async (edited) => {
                await applyDiffItems(edited, msgIdx, 'Clip Review');
            });
            return 'Opened Diff Review for /nm-clip.';
        }
        const res = await applyDiffItems(diffItems, msgIdx, 'Clip Apply');
        return `Clipped ${res.applied} entry/entries.`;
    } finally {
        runtime.busy = false;
        runtime.statusText = 'Idle';
        updateStatusPill();
    }
}

async function syncLorebook({ silent = false } = {}) {
    const s = getSettings();
    const lb = s.lorebook || {};
    const ctx = getContext();
    const activeGroup = getActiveGroup(ctx);
    const charName = ctx?.name2 || activeGroup?.name || 'Chat';
    const bookName = String(lb.targetName || '<Char> - Nexus Memory')
        .replace(/<Char>|\{\{char\}\}/gi, charName)
        .trim() || `${charName} - Nexus Memory`;

    const exists = Array.isArray(world_names) && world_names.includes(bookName);
    if (!exists) {
        await createNewWorldInfo(bookName, { interactive: false });
    }
    let wiData = await loadWorldInfo(bookName);
    if (!isPlainObj(wiData)) wiData = { entries: {} };
    if (!isPlainObj(wiData.entries)) wiData.entries = {};

    const mem = getChatMemory();
    const scanDepth = Math.max(0, Number(lb.scanDepth ?? 4));
    const useTierMap = Boolean(s.lorebookPerTierMapping);

    const upsertEntry = (nmId, tierKey, comment, keys, content) => {
        const entriesArr = Object.values(wiData.entries);
        const existing = entriesArr.find(e => e?.extensions?.nexusMemoryId === nmId || String(e?.comment || '').startsWith(`[NM:${nmId}]`));
        if (existing && !lb.overwriteExisting) return false;

        const uidNum = existing
            ? existing.uid
            : Math.max(-1, ...Object.keys(wiData.entries).map(Number).filter(Number.isFinite)) + 1;
        const tierCfg = useTierMap ? (lb.perTier?.[tierKey] || {}) : {};

        wiData.entries[String(uidNum)] = {
            ...(existing || {}),
            uid: uidNum,
            key: keys.length ? keys : [comment],
            keysecondary: existing?.keysecondary || [],
            comment: `[${tierKey.toUpperCase()}] ${comment}`,
            content,
            constant: Boolean(tierCfg.constant ?? false),
            vectorized: false,
            selective: true,
            selectiveLogic: 0,
            addMemo: true,
            order: Number(tierCfg.order ?? 50),
            position: useTierMap ? Number(tierCfg.position ?? 0) : 0,
            depth: Number(tierCfg.depth ?? 4),
            disable: false,
            scanDepth,
            probability: 100,
            useProbability: true,
            extensions: { ...(existing?.extensions || {}), nexusMemoryId: nmId, tier: tierKey },
        };
        return true;
    };

    let synced = 0;
    if (lb.syncWiki) {
        for (const w of mem.tiers.wiki) {
            const keys = [w.name, ...(w.aliases || []), ...(w.keywords || [])].filter(Boolean);
            if (upsertEntry(w.id, 'wiki', w.name, keys, w.content)) synced++;
        }
    }
    if (lb.syncStates) {
        for (const st of mem.tiers.states) {
            if (upsertEntry(st.id, 'states', `${st.character} State`, [st.character], st.content)) synced++;
        }
    }
    if (lb.syncChapters) {
        for (const ch of mem.tiers.chapters) {
            const keys = [ch.title, `Chapter ${ch.chapterNum || ''}`, ...(ch.tags || [])].filter(Boolean);
            if (upsertEntry(ch.id, 'chapters', ch.title, keys, ch.content)) synced++;
        }
    }
    for (const p of mem.tiers.pinned) {
        if (upsertEntry(p.id, 'pinned', p.title, [p.title, p.category || 'Canon'], p.content)) synced++;
    }
    if (lb.syncSecrets) {
        for (const sc of mem.tiers.secrets) {
            const keys = [sc.title, ...(sc.keywords || []), ...(sc.knownBy || [])].filter(Boolean);
            const body = `${sc.secret}\n[KnownBy: ${(sc.knownBy || []).join(', ') || 'None'} | UnknownTo: ${(sc.unknownTo || []).join(', ') || 'Others'}]`;
            if (upsertEntry(sc.id, 'secrets', sc.title, keys, body)) synced++;
        }
    }
    if (lb.syncIndexTimeline) {
        const timelineLines = [
            ...mem.tiers.chapters.map(c => `Chapter ${c.chapterNum || ''}: ${c.title} — ${c.content}`),
            ...mem.tiers.recaps.map(r => `Recap (${r.title}): ${r.content}`),
        ];
        if (timelineLines.length) {
            if (upsertEntry('nm_timeline_index', 'timeline', 'Index & Timeline', ['timeline', 'history', 'index', charName], timelineLines.join('\n'))) {
                synced++;
            }
        }
    }

    if (synced > 0) {
        await saveWorldInfo(bookName, wiData, true);
    }
    if (!silent) {
        showSuccessBanner(synced > 0
            ? `Synced ${synced} entries to Lorebook "${bookName}".`
            : `Lorebook "${bookName}" is already up to date.`);
    }
    return { bookName, synced };
}

function runTriggerRadar() {
    const s = getSettings();
    const mem = getChatMemory();
    const { combined, presentChars, maxIdx } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);
    const active = [];
    const filtered = [];

    for (const w of mem.tiers.wiki) {
        if (s.spoilerGuard && typeof w.msgIndex === 'number' && w.msgIndex > maxIdx) {
            filtered.push({ tier: 'wiki', name: w.name, reason: 'Spoiler Guard' });
            continue;
        }
        const terms = [w.name, ...(w.aliases || []), ...(w.keywords || [])].filter(Boolean);
        const hits = terms.filter(t => combined.includes(String(t).toLowerCase()));
        if (hits.length || w.pinned || !s.filterWikiByRecentMention) {
            active.push({ tier: 'wiki', name: w.name, hits: hits.length ? hits : ['Pinned/Unfiltered'] });
        } else {
            filtered.push({ tier: 'wiki', name: w.name, reason: 'No recent keyword match' });
        }
    }

    for (const sec of mem.tiers.secrets) {
        const kb = sec.knownBy || [];
        const ut = sec.unknownTo || [];
        const matchesChar = !s.filterSecretsByPresentChars || !presentChars.length
            || presentChars.some(c => kb.some(k => k.toLowerCase() === c.toLowerCase()) || ut.some(u => u.toLowerCase() === c.toLowerCase()));
        if (matchesChar) active.push({ tier: 'secrets', name: sec.title, hits: presentChars });
        else filtered.push({ tier: 'secrets', name: sec.title, reason: 'No relevant characters in scene' });
    }

    for (const st of mem.tiers.states) {
        const present = presentChars.some(c => c.toLowerCase() === String(st.character || '').toLowerCase());
        active.push({ tier: 'states', name: st.character, hits: [present ? 'Present in scene' : 'Background state'] });
    }
    return { active, filtered, presentChars };
}

function runDeterministicContradictionCheck() {
    const mem = getChatMemory();
    const s = getSettings();
    const conflicts = [];
    const { combined, presentChars } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);

    // Duplicate conflicting character states
    const byChar = {};
    for (const st of mem.tiers.states) {
        const key = String(st.character || '').toLowerCase();
        if (!key) continue;
        byChar[key] = byChar[key] || [];
        byChar[key].push(st);
    }
    for (const [charKey, list] of Object.entries(byChar)) {
        if (list.length > 1) {
            conflicts.push({ severity: 'medium', message: `Multiple state records (${list.length}) exist for "${list[0].character}". Consider merging.` });
        }
        const latest = list[list.length - 1];
        if (/\b(dead|deceased|killed|unconscious|imprisoned)\b/i.test(latest.status || latest.content || '') && presentChars.some(c => c.toLowerCase() === charKey)) {
            if (/\bsays|speaks|walks|attacks|smiles\b/i.test(combined)) {
                conflicts.push({ severity: 'high', message: `State conflict: "${latest.character}" is marked "${latest.status || 'incapacitated'}" yet appears active in recent messages.` });
            }
        }
    }

    // Secret epistemic overlap or leak
    for (const sec of mem.tiers.secrets) {
        const kb = (sec.knownBy || []).map(x => x.toLowerCase());
        const ut = (sec.unknownTo || []).map(x => x.toLowerCase());
        const overlap = kb.filter(x => ut.includes(x));
        if (overlap.length) {
            conflicts.push({ severity: 'high', message: `Secret "${sec.title}" lists ${overlap.join(', ')} in BOTH knownBy and unknownTo.` });
        }
        const kws = (sec.keywords || []).filter(k => k.length > 3);
        for (const u of ut) {
            if (presentChars.some(p => p.toLowerCase() === u) && kws.some(k => combined.includes(k.toLowerCase()))) {
                conflicts.push({ severity: 'medium', message: `Potential epistemic leak: secret "${sec.title}" keyword appeared while "${u}" (unknownTo) is present.` });
            }
        }
    }
    return conflicts;
}

async function runAiContradictionAudit() {
    const mem = getChatMemory();
    const s = getSettings();
    const { combined } = getRecentChatWindow(Number(s.lookbackWindowMsgs) || 10);
    const snapshot = [
        'PINNED:', ...mem.tiers.pinned.map(p => `${p.title}: ${p.content}`),
        'STATES:', ...mem.tiers.states.map(st => `${st.character}: ${st.content}`),
        'SECRETS:', ...mem.tiers.secrets.map(sc => `${sc.title} (KnownBy:${(sc.knownBy || []).join(',')}; UnknownTo:${(sc.unknownTo || []).join(',')}): ${sc.secret}`),
        'RECENT SCENE:', combined.slice(-2500),
    ].join('\n');

    const reply = await invokeBackend('heavy', [
        { role: 'system', content: 'Audit for continuity contradictions, impossible character actions, or epistemic secret leaks. Return JSON: {"conflicts":[{"severity":"high|medium","message":"..."}]}' },
        { role: 'user', content: snapshot },
    ], { jsonMode: true });
    const cleaned = reply.replace(new RegExp('\\x60\\x60\\x60(?:json)?', 'gi'), '').replace(/\x60\x60\x60/g, '').trim();
    const b1 = cleaned.indexOf('{');
    const b2 = cleaned.lastIndexOf('}');
    if (b1 >= 0 && b2 > b1) {
        try {
            const j = JSON.parse(cleaned.slice(b1, b2 + 1));
            if (Array.isArray(j.conflicts)) {
                runtime.aiConflicts = j.conflicts;
                return j.conflicts;
            }
        } catch { /* fallback */ }
    }
    runtime.aiConflicts = [{ severity: 'medium', message: cleaned.slice(0, 500) }];
    return runtime.aiConflicts;
}

function ensureModalsMounted() {
    if (!document.getElementById('nm-inspector-modal')) {
        const el = document.createElement('div');
        el.id = 'nm-inspector-modal';
        el.className = 'nm-modal-overlay';
        el.style.display = 'none';
        el.innerHTML = [
            '<div class="nm-modal-box">',
            '  <div class="nm-modal-header"><span class="nm-modal-title">Nexus Memory — Inspector &amp; Wiki</span><button type="button" class="nm-modal-close" data-nm-close="nm-inspector-modal">×</button></div>',
            '  <div id="nm-inspector-tabs" class="nm-tabs"></div>',
            '  <div id="nm-inspector-body" class="nm-modal-body"></div>',
            '  <div class="nm-modal-footer"><button type="button" class="menu_button" data-nm-close="nm-inspector-modal">Close</button></div>',
            '</div>',
        ].join('\n');
        document.body.appendChild(el);
    }

    if (!document.getElementById('nm-diff-modal')) {
        const el = document.createElement('div');
        el.id = 'nm-diff-modal';
        el.className = 'nm-modal-overlay';
        el.style.display = 'none';
        el.innerHTML = [
            '<div class="nm-modal-box">',
            '  <div class="nm-modal-header"><span class="nm-modal-title">Diff Review — Approve &amp; Edit Memory Updates</span><button type="button" class="nm-modal-close" data-nm-close="nm-diff-modal">×</button></div>',
            '  <div id="nm-diff-body" class="nm-modal-body"></div>',
            '  <div class="nm-modal-footer">',
            '    <button type="button" id="nm-diff-discard" class="menu_button">Discard All</button>',
            '    <button type="button" id="nm-diff-apply" class="menu_button nm-btn-save">Apply Selected</button>',
            '  </div>',
            '</div>',
        ].join('\n');
        document.body.appendChild(el);
    }

    if (!document.getElementById('nm-preview-modal')) {
        const el = document.createElement('div');
        el.id = 'nm-preview-modal';
        el.className = 'nm-modal-overlay';
        el.style.display = 'none';
        el.innerHTML = [
            '<div class="nm-modal-box">',
            '  <div class="nm-modal-header"><span class="nm-modal-title">Injected Prompt Preview (Cache-Safe Split)</span><button type="button" class="nm-modal-close" data-nm-close="nm-preview-modal">×</button></div>',
            '  <div id="nm-preview-body" class="nm-modal-body"></div>',
            '  <div class="nm-modal-footer"><button type="button" class="menu_button" data-nm-close="nm-preview-modal">Close</button></div>',
            '</div>',
        ].join('\n');
        document.body.appendChild(el);
    }
}

function openPromptPreviewModal() {
    ensureModalsMounted();
    const { staticText, dynamicText } = buildInjectionPrompts();
    const mem = getChatMemory();
    const body = document.getElementById('nm-preview-body');
    if (body) {
        body.innerHTML = [
            `<div class="nm-hint">Static Hash: <b>${escapeHtml(mem.cacheLock?.snapshotHash || hashString(staticText))}</b> • Static Tokens: <b>${estimateTokens(staticText)}</b> • Dynamic Tokens: <b>${estimateTokens(dynamicText)}</b></div>`,
            '<div class="nm-subhead">NEXUS_MEMORY_STATIC (Byte-identical across Cache-Lock turns)</div>',
            `<pre class="nm-preview-pre">${escapeHtml(staticText || '(empty)')}</pre>`,
            '<div class="nm-subhead">NEXUS_MEMORY_DYNAMIC (Live IN_CHAT Depth 1–4)</div>',
            `<pre class="nm-preview-pre">${escapeHtml(dynamicText || '(empty)')}</pre>`,
        ].join('');
    }
    document.getElementById('nm-preview-modal').style.display = 'flex';
}

function openDiffReviewModal(diffItems, onApply) {
    ensureModalsMounted();
    runtime.pendingDiff = { items: deepClone(diffItems), onApply };
    const body = document.getElementById('nm-diff-body');
    if (!body) return;

    if (!diffItems.length) {
        body.innerHTML = '<div class="nm-hint">No memory changes proposed.</div>';
    } else {
        body.innerHTML = diffItems.map((it, idx) => {
            const badgeCls = it.protectedSkip ? 'nm-pill-warn' : it.action === 'add' ? 'nm-pill-ok' : 'nm-pill-muted';
            const badgeText = it.protectedSkip ? 'PROTECTED SKIP' : it.action.toUpperCase();
            const extraKnown = it.tier === 'secrets' || it.tier === 'wiki'
                ? `<label class="nm-field"><span>KnownBy (comma-separated)</span><input type="text" class="text_pole nm-diff-known" data-idx="${idx}" value="${escapeHtml((it.meta?.knownBy || []).join(', '))}"></label>`
                : '';
            return [
                `<div class="nm-diff-item" data-idx="${idx}">`,
                `  <div class="nm-row-between">`,
                `    <label class="nm-inline-check"><input type="checkbox" class="nm-diff-check" data-idx="${idx}" ${it.checked ? 'checked' : ''}><b>${escapeHtml(TIER_LABELS[it.tier] || it.tier)}</b></label>`,
                `    <span class="nm-pill ${badgeCls}">${badgeText}</span>`,
                '  </div>',
                `  <input type="text" class="text_pole nm-diff-title" data-idx="${idx}" value="${escapeHtml(it.title)}">`,
                `  <textarea rows="3" class="text_pole nm-diff-content" data-idx="${idx}">${escapeHtml(it.content)}</textarea>`,
                extraKnown,
                '</div>',
            ].join('\n');
        }).join('\n');
    }
    document.getElementById('nm-diff-modal').style.display = 'flex';
}

function exportMemoryJson() {
    const payload = {
        exportedAt: new Date().toISOString(),
        version: 1,
        settings: getSettings(),
        chatMemory: getChatMemory(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-memory-export-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showSuccessBanner('Exported Nexus Memory JSON.');
}

async function importMemoryJson(file) {
    if (!file) return;
    const text = await file.text();
    const data = JSON.parse(text);
    // FIX: Allow settings to be undefined, null, or a non-empty plain object
    if (data.settings !== undefined && data.settings !== null && isPlainObj(data.settings) && Object.keys(data.settings).length > 0) {
        extension_settings[MODULE_NAME] = deepMerge(DEFAULT_SETTINGS, data.settings);
        await persistSettings(false);
    }
    if (isPlainObj(data.chatMemory)) {
        createCheckpoint('Pre-JSON Import');
        const def = getDefaultChatMemory();
        chat_metadata[MODULE_NAME] = deepMerge(def, data.chatMemory);
        await saveChatMemory();
    }
    syncSettingsToUI();
    buildInjectionPrompts({ forceRefreshStatic: true });
    showSuccessBanner('Imported Nexus Memory JSON.');
}

function getEntryTitle(tier, e) {
    if (tier === 'wiki') return e.name || 'Entity';
    if (tier === 'states') return e.character || 'Character';
    return e.title || 'Entry';
}

function getEntryText(tier, e) {
    if (tier === 'secrets') return e.secret || '';
    return e.content || '';
}

function scanTierDuplicates(tier) {
    const mem = getChatMemory();
    const list = mem.tiers[tier] || [];
    const thresh = Number(runtime.dupThreshold || 0.65);
    const pairs = [];
    for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
            const aText = `${getEntryTitle(tier, list[i])} ${getEntryText(tier, list[i])}`;
            const bText = `${getEntryTitle(tier, list[j])} ${getEntryText(tier, list[j])}`;
            const sim = jaccardSim(aText, bText);
            if (sim >= thresh) {
                pairs.push({ idA: list[i].id, idB: list[j].id, sim });
            }
        }
    }
    runtime.dupCandidates = pairs.sort((a, b) => b.sim - a.sim);
    return runtime.dupCandidates;
}

async function dedupAllCandidates(tier) {
    const mem = getChatMemory();
    const list = mem.tiers[tier];
    if (!Array.isArray(list) || !runtime.dupCandidates.length) return 0;

    createCheckpoint(`Dedup All ${tier}`);
    const redirect = new Map();
    const resolveId = (id) => {
        let cur = id;
        const seen = new Set();
        while (redirect.has(cur) && !seen.has(cur)) {
            seen.add(cur);
            cur = redirect.get(cur);
        }
        return cur;
    };

    let mergedCount = 0;
    for (const p of [...runtime.dupCandidates]) {
        const keepId = resolveId(p.idA);
        const dropId = resolveId(p.idB);
        if (keepId === dropId) continue;
        const keepIdx = list.findIndex(e => e.id === keepId);
        const dropIdx = list.findIndex(e => e.id === dropId);
        if (keepIdx < 0 || dropIdx < 0) continue;

        const a = list[keepIdx];
        const b = list[dropIdx];
        const aBody = getEntryText(tier, a);
        const bBody = getEntryText(tier, b);
        if (bBody.length > aBody.length && !a.manualEdited) {
            if (tier === 'secrets') a.secret = bBody;
            else a.content = bBody;
        }
        if (tier === 'wiki') {
            a.aliases = [...new Set([...(a.aliases || []), ...(b.aliases || [])])];
            a.keywords = [...new Set([...(a.keywords || []), ...(b.keywords || [])])];
            a.knownBy = [...new Set([...(a.knownBy || []), ...(b.knownBy || [])])];
        } else if (tier === 'secrets') {
            a.knownBy = [...new Set([...(a.knownBy || []), ...(b.knownBy || [])])];
            a.unknownTo = [...new Set([...(a.unknownTo || []), ...(b.unknownTo || [])])];
        }
        list.splice(dropIdx, 1);
        redirect.set(dropId, keepId);
        mergedCount++;
    }

    if (mergedCount > 0) {
        mem.stats.dedup = (mem.stats.dedup || 0) + mergedCount;
        await saveChatMemory();
        buildInjectionPrompts();
        updateStatusPill();
    }
    runtime.dupCandidates = [];
    return mergedCount;
}

async function resetChatMemory() {
    const mem = getChatMemory();
    createCheckpoint('Pre-Reset Chat Memory');
    const keptCheckpoints = mem.checkpoints;
    chat_metadata[MODULE_NAME] = {
        ...getDefaultChatMemory(),
        checkpoints: keptCheckpoints,
    };
    runtime.editingItem = null;
    runtime.dupCandidates = [];
    runtime.aiConflicts = [];
    runtime.pendingDiff = null;
    await saveChatMemory();
    buildInjectionPrompts({ forceRefreshStatic: true });
    updateStatusPill();
    if (document.getElementById('nm-inspector-modal')?.style.display === 'flex') {
        renderInspectorTabs();
        renderInspectorBody();
    }
    showSuccessBanner('Chat memory reset (checkpoint saved).');
}

// ... rest of the file continues with UI handlers, command registration, etc.

// Boot & Event Registration
globalThis.nexusMemoryGenerateInterceptor = async function (_chat, _contextSize, _abort, type) {
    try {
        const s = getSettings();
        if (!s.enabled || !s.enableInjection) return;
        buildInjectionPrompts({ countCacheTurn: type !== 'quiet' });
    } catch (err) {
        debugLog('Interceptor error:', err?.message || err);
    }
};

function renderInspectorTabs() {
    const tabsEl = document.getElementById('nm-inspector-tabs');
    if (!tabsEl) return;
    const mem = getChatMemory();
    const tierTabs = ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned'].map(k => ({
        id: k,
        label: `${TIER_LABELS[k] || k} (${mem.tiers[k]?.length || 0})`,
    }));
    const utilTabs = [
        { id: 'checkpoints', label: `Checkpoints (${mem.checkpoints?.length || 0})` },
        { id: 'radar', label: 'Trigger Radar' },
        { id: 'conflicts', label: 'Conflicts' },
        { id: 'dedup', label: 'Dedup' },
    ];
    tabsEl.innerHTML = [...tierTabs, ...utilTabs].map(t =>
        `<button type="button" class="menu_button nm-tab-btn ${runtime.inspectorTab === t.id ? 'active' : ''}" data-nm-tab="${t.id}">${escapeHtml(t.label)}</button>`
    ).join('');
}

function renderInspectorBody() {
    const body = document.getElementById('nm-inspector-body');
    if (!body) return;
    const mem = getChatMemory();
    const tab = runtime.inspectorTab || 'recaps';

    if (tab === 'checkpoints') {
        const rows = (mem.checkpoints || []).map(cp => `
            <div class="nm-entry-card">
                <div class="nm-row-between">
                    <b>${escapeHtml(cp.label || 'Checkpoint')}</b>
                    <button type="button" class="menu_button" data-nm-restore-cp="${escapeHtml(cp.id)}">Restore</button>
                </div>
                <div class="nm-hint">${new Date(cp.timestamp).toLocaleString()} • Processed idx: ${cp.lastProcessedMsgIdx}</div>
            </div>`).join('');
        body.innerHTML = `
            <div class="nm-row-between" style="margin-bottom:8px;">
                <span class="nm-hint">Snapshots allow safe rollback on edits or deletes.</span>
                <button type="button" id="nm-ins-new-cp" class="menu_button nm-btn-primary">+ Create Checkpoint</button>
            </div>
            ${rows || '<div class="nm-hint">No checkpoints yet.</div>'}`;
        return;
    }

    if (tab === 'radar') {
        const res = runTriggerRadar();
        const activeHtml = res.active.map(a => `<div class="nm-entry-card"><b>[${escapeHtml(a.tier)}] ${escapeHtml(a.name)}</b><div class="nm-hint">Matched: ${escapeHtml((a.hits || []).join(', '))}</div></div>`).join('');
        const filteredHtml = res.filtered.map(f => `<div class="nm-entry-card"><b>[${escapeHtml(f.tier)}] ${escapeHtml(f.name)}</b><div class="nm-hint">Filtered: ${escapeHtml(f.reason)}</div></div>`).join('');
        body.innerHTML = `
            <div class="nm-hint" style="margin-bottom:8px;">Present characters in lookback: <b>${escapeHtml((res.presentChars || []).join(', ') || 'None')}</b></div>
            <div class="nm-subhead">Active / Eligible (${res.active.length})</div>${activeHtml || '<div class="nm-hint">None</div>'}
            <div class="nm-subhead" style="margin-top:10px;">Filtered Out (${res.filtered.length})</div>${filteredHtml || '<div class="nm-hint">None</div>'}`;
        return;
    }

    if (tab === 'conflicts') {
        const det = runDeterministicContradictionCheck();
        const all = [...det, ...(runtime.aiConflicts || [])];
        const rows = all.map(c => `<div class="nm-entry-card"><span class="nm-pill ${c.severity === 'high' ? 'nm-pill-warn' : 'nm-pill-muted'}">${escapeHtml((c.severity || 'medium').toUpperCase())}</span> ${escapeHtml(c.message)}</div>`).join('');
        body.innerHTML = `
            <div class="nm-row-between" style="margin-bottom:8px;">
                <span class="nm-hint">Deterministic checks + optional Heavy LLM audit.</span>
                <button type="button" id="nm-ins-ai-audit" class="menu_button nm-btn-primary">Run AI Audit</button>
            </div>
            ${rows || '<div class="nm-hint">No contradictions detected.</div>'}`;
        return;
    }

    if (tab === 'dedup') {
        const dedupTier = runtime.dedupTier || 'wiki';
        const pairs = runtime.dupCandidates || [];
        const tierOpts = ['recaps', 'chapters', 'wiki', 'states', 'secrets', 'pinned'].map(k =>
            `<option value="${k}" ${dedupTier === k ? 'selected' : ''}>${escapeHtml(TIER_LABELS[k])}</option>`
        ).join('');
        const list = mem.tiers[dedupTier] || [];
        const pairRows = pairs.map(p => {
            const a = list.find(x => x.id === p.idA);
            const b = list.find(x => x.id === p.idB);
            if (!a || !b) return '';
            return `<div class="nm-entry-card"><b>${(p.sim * 100).toFixed(0)}% match:</b> "${escapeHtml(getEntryTitle(dedupTier, a))}" vs "${escapeHtml(getEntryTitle(dedupTier, b))}"</div>`;
        }).join('');
        body.innerHTML = `
            <div class="nm-row-between" style="gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                <select id="nm-dedup-tier" class="text_pole" style="width:auto;">${tierOpts}</select>
                <label class="nm-hint">Threshold: <input id="nm-dedup-thresh" type="number" step="0.05" min="0.3" max="0.95" class="text_pole" style="width:75px;display:inline-block;" value="${runtime.dupThreshold}"></label>
                <button type="button" id="nm-dedup-scan" class="menu_button nm-btn-primary">Scan</button>
                <button type="button" id="nm-dedup-apply" class="menu_button nm-btn-save">Merge All (${pairs.length})</button>
            </div>
            ${pairRows || '<div class="nm-hint">Click Scan to find duplicate entries in the selected tier.</div>'}`;
        return;
    }

    const list = mem.tiers[tab] || [];
    const q = (runtime.inspectorSearch || '').trim().toLowerCase();
    const filtered = list.filter(item => {
        if (!q) return true;
        return `${getEntryTitle(tab, item)} ${getEntryText(tab, item)}`.toLowerCase().includes(q);
    });

    let editorHtml = '';
    if (runtime.editingItem && runtime.editingItem.tier === tab) {
        const ed = runtime.editingItem;
        editorHtml = `
            <div class="nm-entry-card" style="border:1px solid var(--SmartThemeQuoteColor, #38bdf8);margin-bottom:10px;">
                <div class="nm-subhead">${ed.id ? 'Edit Entry' : 'New Entry'} (${escapeHtml(TIER_LABELS[tab])})</div>
                <input id="nm-ed-title" type="text" class="text_pole" placeholder="Title / Name / Character" value="${escapeHtml(ed.title || '')}" style="margin-bottom:6px;">
                <textarea id="nm-ed-body" rows="3" class="text_pole" placeholder="Content / Secret" style="margin-bottom:6px;">${escapeHtml(ed.content || '')}</textarea>
                ${tab === 'wiki' || tab === 'secrets' ? `<input id="nm-ed-known" type="text" class="text_pole" placeholder="KnownBy (comma-separated)" value="${escapeHtml(ed.knownBy || '')}" style="margin-bottom:6px;">` : ''}
                ${tab === 'secrets' ? `<input id="nm-ed-unknown" type="text" class="text_pole" placeholder="UnknownTo (comma-separated)" value="${escapeHtml(ed.unknownTo || '')}" style="margin-bottom:6px;">` : ''}
                <div class="nm-row-between">
                    <button type="button" id="nm-ed-cancel" class="menu_button">Cancel</button>
                    <button type="button" id="nm-ed-save" class="menu_button nm-btn-save">Save Entry</button>
                </div>
            </div>`;
    }

    const rowsHtml = filtered.map(item => `
        <div class="nm-entry-card">
            <div class="nm-row-between">
                <b>${escapeHtml(getEntryTitle(tab, item))}</b>
                <div style="display:flex;gap:4px;">
                    <button type="button" class="menu_button" data-nm-pin="${escapeHtml(item.id)}" title="Pin/Protect">${item.pinned ? 'Unpin' : 'Pin'}</button>
                    <button type="button" class="menu_button" data-nm-edit="${escapeHtml(item.id)}">Edit</button>
                    <button type="button" class="menu_button" data-nm-del="${escapeHtml(item.id)}">Del</button>
                </div>
            </div>
            <div style="white-space:pre-wrap;margin-top:4px;">${escapeHtml(getEntryText(tab, item))}</div>
            ${item.knownBy?.length ? `<div class="nm-hint">KnownBy: ${escapeHtml(item.knownBy.join(', '))}</div>` : ''}
            ${item.unknownTo?.length ? `<div class="nm-hint">UnknownTo: ${escapeHtml(item.unknownTo.join(', '))}</div>` : ''}
        </div>`).join('');

    body.innerHTML = `
        <div class="nm-row-between" style="gap:8px;margin-bottom:8px;">
            <input id="nm-ins-search" type="search" class="text_pole" placeholder="Search ${escapeHtml(TIER_LABELS[tab] || tab)}..." value="${escapeHtml(runtime.inspectorSearch || '')}">
            <button type="button" id="nm-ins-add" class="menu_button nm-btn-primary">+ Add</button>
        </div>
        ${editorHtml}
        ${rowsHtml || '<div class="nm-hint">No entries in this tier yet.</div>'}`;
}

function openInspectorModal(tab) {
    ensureModalsMounted();
    if (tab) runtime.inspectorTab = tab;
    renderInspectorTabs();
    renderInspectorBody();
    document.getElementById('nm-inspector-modal').style.display = 'flex';
}

function showTriggerRadar() {
    openInspectorModal('radar');
}

function openDedupModal() {
    openInspectorModal('dedup');
}

function bindDocumentDelegatedEvents() {
    if (globalThis.__nmDocDelegatedBound) return;
    globalThis.__nmDocDelegatedBound = true;

    document.addEventListener('click', async (e) => {
        const target = e.target;
        if (!target) return;

        // Close modals via [data-nm-close] or backdrop click
        const closeBtn = target.closest?.('[data-nm-close]');
        if (closeBtn) {
            const m = document.getElementById(closeBtn.dataset.nmClose);
            if (m) m.style.display = 'none';
            return;
        }
        if (target.classList?.contains('nm-modal-overlay')) {
            target.style.display = 'none';
            return;
        }

        // Diff modal buttons
        if (target.closest?.('#nm-diff-discard')) {
            runtime.pendingDiff = null;
            const m = document.getElementById('nm-diff-modal');
            if (m) m.style.display = 'none';
            return;
        }
        if (target.closest?.('#nm-diff-apply')) {
            const pending = runtime.pendingDiff;
            const m = document.getElementById('nm-diff-modal');
            if (pending) {
                pending.items.forEach((it, idx) => {
                    const chk = document.querySelector(`.nm-diff-check[data-idx="${idx}"]`);
                    const ttl = document.querySelector(`.nm-diff-title[data-idx="${idx}"]`);
                    const cnt = document.querySelector(`.nm-diff-content[data-idx="${idx}"]`);
                    const knw = document.querySelector(`.nm-diff-known[data-idx="${idx}"]`);
                    if (chk) it.checked = chk.checked;
                    if (ttl) it.title = ttl.value;
                    if (cnt) it.content = cnt.value;
                    if (knw) {
                        it.meta = it.meta || {};
                        it.meta.knownBy = normalizeStringArray(knw.value);
                    }
                });
                runtime.pendingDiff = null;
                if (m) m.style.display = 'none';
                try {
                    await pending.onApply(pending.items);
                } catch (err) {
                    showErrorBanner(err?.message || err);
                }
            } else if (m) {
                m.style.display = 'none';
            }
            return;
        }

        // Inspector tabs & actions
        const tabBtn = target.closest?.('[data-nm-tab]');
        if (tabBtn) {
            runtime.inspectorTab = tabBtn.dataset.nmTab;
            runtime.editingItem = null;
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        if (target.closest?.('#nm-ins-add')) {
            runtime.editingItem = { tier: runtime.inspectorTab, id: null, title: '', content: '', knownBy: '', unknownTo: '' };
            renderInspectorBody();
            return;
        }
        if (target.closest?.('#nm-ed-cancel')) {
            runtime.editingItem = null;
            renderInspectorBody();
            return;
        }
        if (target.closest?.('#nm-ed-save') && runtime.editingItem) {
            const ed = runtime.editingItem;
            const tier = ed.tier;
            const mem = getChatMemory();
            const title = document.getElementById('nm-ed-title')?.value?.trim() || 'Untitled';
            const content = document.getElementById('nm-ed-body')?.value?.trim() || '';
            const knownBy = normalizeStringArray(document.getElementById('nm-ed-known')?.value || '');
            const unknownTo = normalizeStringArray(document.getElementById('nm-ed-unknown')?.value || '');
            if (ed.id) {
                const item = mem.tiers[tier]?.find(x => x.id === ed.id);
                if (item) {
                    if (tier === 'wiki') { item.name = title; item.content = content; item.knownBy = knownBy; }
                    else if (tier === 'states') { item.character = title; item.content = content; }
                    else if (tier === 'secrets') { item.title = title; item.secret = content; item.knownBy = knownBy; item.unknownTo = unknownTo; }
                    else { item.title = title; item.content = content; }
                    item.manualEdited = true;
                }
            } else {
                const idx = Math.max(0, (Array.isArray(chat) ? chat.length : 1) - 1);
                if (tier === 'wiki') mem.tiers.wiki.push({ id: uid('wik'), name: title, category: 'Lore', aliases: [], keywords: [title], content, knownBy, msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                else if (tier === 'states') mem.tiers.states.push({ id: uid('sta'), character: title, content, msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                else if (tier === 'secrets') mem.tiers.secrets.push({ id: uid('sec'), title, secret: content, knownBy, unknownTo, severity: 'medium', keywords: [], msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                else if (tier === 'pinned') mem.tiers.pinned.push({ id: uid('pin'), title, content, category: 'Canon', msgIndex: idx, timestamp: Date.now(), pinned: true, manualEdited: true });
                else if (tier === 'chapters') mem.tiers.chapters.push({ id: uid('chap'), chapterNum: mem.tiers.chapters.length + 1, title, content, tags: [], msgIndex: idx, timestamp: Date.now(), manualEdited: true });
                else mem.tiers.recaps.push({ id: uid('rec'), title, content, actors: [], msgIndex: idx, timestamp: Date.now(), manualEdited: true });
            }
            runtime.editingItem = null;
            await saveChatMemory();
            buildInjectionPrompts({ forceRefreshStatic: true });
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        const editBtn = target.closest?.('[data-nm-edit]');
        if (editBtn) {
            const tier = runtime.inspectorTab;
            const item = getChatMemory().tiers[tier]?.find(x => x.id === editBtn.dataset.nmEdit);
            if (item) {
                runtime.editingItem = {
                    tier,
                    id: item.id,
                    title: getEntryTitle(tier, item),
                    content: getEntryText(tier, item),
                    knownBy: (item.knownBy || []).join(', '),
                    unknownTo: (item.unknownTo || []).join(', '),
                };
                renderInspectorBody();
            }
            return;
        }

        const pinBtn = target.closest?.('[data-nm-pin]');
        if (pinBtn) {
            const tier = runtime.inspectorTab;
            const item = getChatMemory().tiers[tier]?.find(x => x.id === pinBtn.dataset.nmPin);
            if (item) {
                item.pinned = !item.pinned;
                item.manualEdited = true;
                await saveChatMemory();
                buildInjectionPrompts({ forceRefreshStatic: true });
                renderInspectorBody();
            }
            return;
        }

        const delBtn = target.closest?.('[data-nm-del]');
        if (delBtn) {
            const tier = runtime.inspectorTab;
            const mem = getChatMemory();
            mem.tiers[tier] = (mem.tiers[tier] || []).filter(x => x.id !== delBtn.dataset.nmDel);
            await saveChatMemory();
            buildInjectionPrompts({ forceRefreshStatic: true });
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        if (target.closest?.('#nm-ins-new-cp')) {
            createCheckpoint('Manual Checkpoint');
            await saveChatMemory();
            renderInspectorTabs();
            renderInspectorBody();
            return;
        }

        const cpBtn = target.closest?.('[data-nm-restore-cp]');
        if (cpBtn) {
            await restoreCheckpoint(cpBtn.dataset.nmRestoreCp);
            renderInspectorTabs();
            renderInspectorBody();
            showSuccessBanner('Checkpoint restored.');
            return;
        }

        if (target.closest?.('#nm-ins-ai-audit')) {
            try {
                await runAiContradictionAudit();
                renderInspectorBody();
            } catch (err) {
                showErrorBanner(err?.message || err);
            }
            return;
        }

        if (target.closest?.('#nm-dedup-scan')) {
            const tierEl = document.getElementById('nm-dedup-tier');
            const thEl = document.getElementById('nm-dedup-thresh');
            if (tierEl) runtime.dedupTier = tierEl.value;
            if (thEl) runtime.dupThreshold = Number(thEl.value) || 0.65;
            scanTierDuplicates(runtime.dedupTier || 'wiki');
            renderInspectorBody();
            return;
        }

        if (target.closest?.('#nm-dedup-apply')) {
            const count = await dedupAllCandidates(runtime.dedupTier || 'wiki');
            renderInspectorTabs();
            renderInspectorBody();
            showSuccessBanner(`Merged ${count} duplicate(s).`);
            return;
        }
    });

    document.addEventListener('input', (e) => {
        if (e.target?.id === 'nm-ins-search') {
            runtime.inspectorSearch = e.target.value || '';
            renderInspectorBody();
            const el = document.getElementById('nm-ins-search');
            if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
        }
    });
}

function bindSettingsUIEvents() {
    const root = document.getElementById('nexus-memory-settings');
    if (!root || root.dataset.nmBound) return;
    root.dataset.nmBound = '1';

    root.addEventListener('change', async (e) => {
        const el = e.target?.closest?.('[data-nm-setting]');
        if (el) {
            const s = getSettings();
            let val;
            if (el.type === 'checkbox') val = el.checked;
            else if (el.type === 'number' || el.type === 'range') val = el.value === '' ? 0 : Number(el.value);
            else val = el.value;
            setByPath(s, el.dataset.nmSetting, val);
            syncSettingsToUI();
            await persistSettings(false);
            buildInjectionPrompts();
            return;
        }
        if (e.target?.id === 'nm-import-file') {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
                try {
                    await importMemoryJson(file);
                } catch (err) {
                    showErrorBanner('Import failed: ' + (err?.message || err));
                }
            }
        }
    });

    root.addEventListener('click', async (e) => {
        const t = e.target;
        if (!t) return;

        const testBtn = t.closest?.('.nm-btn-test-backend');
        if (testBtn) {
            const roleKey = testBtn.dataset.backend || testBtn.closest?.('[data-backend]')?.dataset?.backend;
            if (roleKey) await testBackendConnection(roleKey);
            return;
        }

        const btn = t.closest?.('button');
        if (!btn) return;
        try {
            switch (btn.id) {
                case 'nm-btn-scan':
                    await scanAndExtract({ manual: true });
                    break;
                case 'nm-btn-merge':
                    await mergeChapters({ manual: true });
                    break;
                case 'nm-btn-inspector':
                    openInspectorModal();
                    break;
                case 'nm-btn-preview-prompt':
                    openPromptPreviewModal();
                    break;
                case 'nm-btn-sync-lore':
                    await syncLorebook({ silent: false });
                    break;
                case 'nm-btn-pause-queue':
                    runtime.paused = !runtime.paused;
                    updateStatusPill();
                    break;
                case 'nm-btn-stop-queue':
                    runtime.stopRequested = true;
                    runtime.paused = false;
                    updateStatusPill();
                    break;
                case 'nm-btn-refresh-cache':
                    buildInjectionPrompts({ forceRefreshStatic: true });
                    await saveChatMemory();
                    showSuccessBanner('Cache-Lock refreshed.');
                    break;
                case 'nm-btn-unhide-all':
                    await unhideAllMessages();
                    break;
                case 'nm-btn-save-settings':
                    await persistSettings(true);
                    buildInjectionPrompts();
                    break;
                case 'nm-btn-apply-preset': {
                    const s = getSettings();
                    const key = document.getElementById('nm-detail-preset')?.value || s.detailPreset || 'balanced';
                    const tpl = PRESET_TEMPLATES[key];
                    if (tpl) {
                        s.detailPreset = key;
                        s.templates = { ...s.templates, ...deepClone(tpl) };
                        syncSettingsToUI();
                        await persistSettings(true);
                    }
                    break;
                }
                case 'nm-btn-refresh-profiles':
                    populateProfileDropdowns();
                    showSuccessBanner('Connection profiles refreshed.');
                    break;
                case 'nm-btn-export-json':
                    exportMemoryJson();
                    break;
                case 'nm-btn-import-json':
                    document.getElementById('nm-import-file')?.click();
                    break;
                case 'nm-btn-reset-chat':
                    if (confirm('Reset Nexus Memory for this chat? (A checkpoint will be saved first.)')) {
                        await resetChatMemory();
                    }
                    break;
                case 'nm-clear-error':
                    clearErrorBanner();
                    break;
            }
        } catch (err) {
            showErrorBanner(err?.message || err);
        }
    });
}

function syncSettingsToUI() {
    const s = getSettings();
    const root = document.getElementById('nexus-memory-settings');
    if (!root) return;
    for (const el of root.querySelectorAll('[data-nm-setting]')) {
        const path = el.dataset.nmSetting;
        const val = getByPath(s, path);
        if (el.type === 'checkbox') {
            el.checked = Boolean(val);
        } else {
            el.value = val ?? '';
        }
    }
    for (const backendKey of ['fast', 'heavy', 'clip', 'fallback']) {
        const modeSel = root.querySelector(`.nm-mode-select[data-nm-setting="backends.${backendKey}.mode"]`);
        const card = root.querySelector(`.nm-backend-card[data-backend="${backendKey}"]`);
        const modeA = card?.querySelector('.nm-mode-a');
        const modeB = card?.querySelector('.nm-mode-b');
        if (modeSel && modeA && modeB) {
            const v = modeSel.value;
            modeA.style.display = v === 'A' ? 'flex' : 'none';
            modeB.style.display = (v === 'B_OAI' || v === 'B_GEMINI') ? 'flex' : 'none';
        }
    }
}

function registerSettingsUI() {
    bindDocumentDelegatedEvents();
    bindSettingsUIEvents();
    syncSettingsToUI();
    populateProfileDropdowns();
    updateTokenBarUI();
    updateStatusPill();
}

async function handleNmSlashCommand(rawArgs = '') {
    const parts = String(rawArgs || '').trim().split(/\s+/);
    const sub = (parts[0] || 'help').toLowerCase();
    const arg = parts.slice(1).join(' ');
    try {
        switch (sub) {
            case 'scan':
            case 'extract':
                await scanAndExtract({ manual: true });
                break;
            case 'merge':
                await mergeChapters({ manual: true });
                break;
            case 'clip':
                showSuccessBanner(await clipMemory(arg));
                break;
            case 'sync':
            case 'lorebook':
                await syncLorebook();
                break;
            case 'pause':
                runtime.paused = true;
                updateStatusPill();
                showSuccessBanner('Queue paused.');
                break;
            case 'resume':
                runtime.paused = false;
                updateStatusPill();
                showSuccessBanner('Queue resumed.');
                break;
            case 'stop':
                runtime.stopRequested = true;
                runtime.paused = false;
                updateStatusPill();
                showSuccessBanner('Queue stopped.');
                break;
            case 'reset':
                await resetChatMemory();
                break;
            case 'unhide':
                await unhideAllMessages();
                break;
            case 'preview':
                openPromptPreviewModal();
                break;
            case 'inspector':
                openInspectorModal();
                break;
            case 'radar':
                showTriggerRadar();
                break;
            case 'audit':
                await runAiContradictionAudit();
                openInspectorModal('conflicts');
                break;
            case 'dedup':
                openDedupModal();
                break;
            case 'export':
                exportMemoryJson();
                break;
            case 'import':
                document.getElementById('nm-import-file')?.click();
                break;
            case 'help':
            default:
                showSuccessBanner('Commands: /nm scan | merge | clip | sync | pause | resume | stop | reset | unhide | preview | inspector | radar | audit | dedup | export | import');
        }
    } catch (err) {
        showErrorBanner(err?.message || err);
    }
}

function registerCommands() {
    if (__nmCommandsRegistered) return;
    __nmCommandsRegistered = true;
    const ctx = getContext();
    if (ctx?.SlashCommandParser && ctx?.SlashCommand) {
        const argList = ctx.SlashCommandArgument && ctx.ARGUMENT_TYPE ? [
            ctx.SlashCommandArgument.fromProps({
                description: 'Subcommand and arguments (scan, merge, clip, sync, pause, resume, stop, reset, unhide, preview, inspector, radar, audit, dedup, export, import)',
                typeList: [ctx.ARGUMENT_TYPE.STRING],
                isRequired: false,
            }),
        ] : [];
        ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
            name: 'nm',
            callback: async (_named, value) => {
                await handleNmSlashCommand(String(value || ''));
                return '';
            },
            unnamedArgumentList: argList,
            helpString: 'Nexus Memory commands. Run /nm help for options.',
        }));
    } else if (typeof ctx?.registerSlashCommand === 'function') {
        ctx.registerSlashCommand('nm', async (_args, value) => {
            await handleNmSlashCommand(String(value || ''));
            return '';
        }, [], 'Nexus Memory commands (/nm help)', true, true);
    }
}

function registerEvents() {
    if (__nmEventsRegistered) return;
    __nmEventsRegistered = true;
    eventSource.on(event_types.MESSAGE_RECEIVED, async () => {
        const s = getSettings();
        if (!s.enabled || !s.autoExtract || !s.autoRunOnAi) return;
        if (runtime.busy) { runtime.rescanQueued = true; return; }
        await scanAndExtract({ manual: false });
    });
    eventSource.on(event_types.MESSAGE_SENT, async () => {
        const s = getSettings();
        if (!s.enabled || !s.autoExtract || !s.autoRunOnUser) return;
        if (runtime.busy) { runtime.rescanQueued = true; return; }
        await scanAndExtract({ manual: false });
    });
    eventSource.on(event_types.MESSAGE_DELETED, async () => {
        await handleMessageDeleted();
    });
    eventSource.on(event_types.MESSAGE_SWIPED, async (idx) => {
        await handleMessageSwiped(idx);
    });
    eventSource.on(event_types.CHAT_CHANGED, () => {
        buildInjectionPrompts();
        updateStatusPill();
        updateTokenBarUI();
        if (document.getElementById('nm-inspector-modal')?.style.display === 'flex') {
            renderInspectorTabs();
            renderInspectorBody();
        }
    });
}

async function bootExtension() {
    if (__nmBooted) return;
    __nmBooted = true;
    hydrateSettings();
    getChatMemory();
    try {
        if (!document.getElementById('nexus-memory-settings')) {
            const settingsHtml = await renderExtensionTemplateAsync(EXT_FOLDER, 'settings');
            const target = jQuery('#extensions_settings2').length ? jQuery('#extensions_settings2') : jQuery('#extensions_settings');
            target.append(settingsHtml);
        }
    } catch (err) {
        console.error('[NexusMemory] Failed to render settings template:', err);
    }
    buildInjectionPrompts();
    registerSettingsUI();
    registerCommands();
    registerEvents();
    showSuccessBanner('Nexus Memory v1.0.1 loaded.');
}

jQuery(async () => {
    await bootExtension();
});
