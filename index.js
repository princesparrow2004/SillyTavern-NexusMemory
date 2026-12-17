import { eventSource, event_types, chat, chat_metadata, saveChatConditional, saveSettingsDebounced, setExtensionPrompt, extension_prompt_types } from '../../../../script.js';
import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../../extensions.js';
import { loadWorldInfo, saveWorldInfo, createNewWorldInfo, world_names } from '../../../world-info.js';
import { createNexusV2 } from './v2/bootstrap.js';
import { createSillyTavernPlatform, createSillyTavernSettingsStorage, createSillyTavernChatAdapter } from './v2/compatibility/sillytavern.js';
import { IndexedDBAdapter } from './v2/persistence/indexeddb.js';
import { renderV2Template } from './v2/ui/template.js';

function detectExtFolder() {
    try {
        const url = new URL(import.meta.url);
        const marker = '/scripts/extensions/';
        const idx = url.pathname.indexOf(marker);
        if (idx >= 0) {
            return decodeURIComponent(url.pathname.slice(idx + marker.length)).replace(/\/[^/]+$/, '');
        }
    } catch {
        /* fallback */
    }
    return 'third-party/SillyTavern-NexusMemory';
}

const EXT_FOLDER = detectExtFolder();
const platform = createSillyTavernPlatform({
    eventSource,
    event_types,
    chat,
    chat_metadata,
    saveChatConditional,
    saveSettingsDebounced,
    setExtensionPrompt,
    extension_prompt_types,
    extension_settings,
    getContext,
    renderExtensionTemplateAsync,
    worldInfo: { loadWorldInfo, saveWorldInfo, createNewWorldInfo, world_names },
    extFolder: EXT_FOLDER,
});
platform.settingsStorage = createSillyTavernSettingsStorage(platform, { namespace: 'nexusMemoryV2' });
platform.chatStorage = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2' });
const indexedDBAdapter = new IndexedDBAdapter({ dbName: 'nexusMemoryV2', version: 1, indexedDB: globalThis.indexedDB });
platform.indexedDB = indexedDBAdapter;
platform.canonicalStorage = createSillyTavernChatAdapter(platform, { namespace: 'nexusMemoryV2Canonical' });
platform.jobStorage = indexedDBAdapter;
const baseRenderTemplate = platform.renderTemplate.bind(platform);
platform.renderTemplate = async templateName => {
    if (templateName === 'settings' || templateName === 'v2-settings') return renderV2Template();
    return baseRenderTemplate(templateName);
};

const app = createNexusV2({
    platform,
    storage: platform.settingsStorage,
    chatAdapter: platform.chatStorage,
    autoMount: true,
});

let booted = false;

export async function bootNexusV2() {
    if (booted) return app;
    booted = true;
    try {
        await app.boot();
        globalThis.nexusMemoryV2 = app;
        const interceptor = async (_chat, _contextSize, _abort, type) => {
            try {
                const integration = app.getService('integration.sillytavern');
                await integration.handleGeneration({ type });
            } catch (error) {
                console.error('[NexusMemoryV2] Generation interceptor failed:', error);
            }
        };
        globalThis.nexusMemoryGenerateInterceptor = interceptor;
        globalThis.nexusMemoryV2GenerateInterceptor = interceptor;
        return app;
    } catch (error) {
        booted = false;
        throw error;
    }
}

export async function onDisable() {
    booted = false;
    if (globalThis.nexusMemoryV2 === app) delete globalThis.nexusMemoryV2;
    if (globalThis.nexusMemoryGenerateInterceptor) delete globalThis.nexusMemoryGenerateInterceptor;
    if (globalThis.nexusMemoryV2GenerateInterceptor) delete globalThis.nexusMemoryV2GenerateInterceptor;
    const report = await app.shutdown();
    await app.reset();
    return report;
}

if (typeof jQuery === 'function') {
    jQuery(async () => {
        try {
            await bootNexusV2();
        } catch (error) {
            console.error('[NexusMemoryV2] Boot failed:', error);
        }
    });
}

export { app };
