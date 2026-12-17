import { createNexusMemoryNext } from './next/src/bootstrap.js';

let app = null;
let bootPromise = null;

export async function bootNexusMemory() {
    if (app) return app;
    if (bootPromise) return bootPromise;
    bootPromise = createNexusMemoryNext()
        .then(instance => {
            app = instance;
            globalThis.nexusMemoryNext = instance;
            console.info('[Nexus Memory] Clean-room runtime initialized.');
            return instance;
        })
        .catch(error => {
            console.error('[Nexus Memory] Initialization failed:', error);
            throw error;
        })
        .finally(() => {
            bootPromise = null;
        });
    return bootPromise;
}

export async function onDisable() {
    const current = app;
    app = null;
    if (globalThis.nexusMemoryNext === current) delete globalThis.nexusMemoryNext;
    if (current) await current.destroy();
    return true;
}

if (typeof jQuery === 'function') {
    jQuery(async () => {
        try {
            await bootNexusMemory();
        } catch {
            // The error is already reported by bootNexusMemory.
        }
    });
}

export { app };
