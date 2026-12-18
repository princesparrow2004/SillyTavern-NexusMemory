import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { indexedDB } from 'fake-indexeddb';
import { IndexedDbMemoryStore } from '../src/persistence/indexeddb-memory-store.js';
import { AvatarRegistry } from '../src/compatibility/ica/avatar-registry.js';
import { IcaAssetPackageImporter } from '../src/compatibility/ica/asset-package-importer.js';
import { IcaImportPanel } from '../src/ui/ica-import-panel.js';

let sequence = 0;
function makeRepository() {
    let settings = { ica: { characters: {}, nameMatch: 'first-and-full' } };
    return {
        get(path = '') { return path ? path.split('.').reduce((value, key) => value?.[key], settings) : structuredClone(settings); },
        async update(patch) {
            const merge = (target, source) => {
                for (const [key, value] of Object.entries(source)) {
                    if (value && typeof value === 'object' && !Array.isArray(value)) {
                        target[key] ||= {};
                        merge(target[key], value);
                    } else target[key] = value;
                }
            };
            merge(settings, patch);
            return structuredClone(settings);
        },
    };
}

test('Portraits tab loads saved IndexedDB portraits and supports edit, disable and delete', async () => {
    sequence += 1;
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'ica-panel-test-' + sequence });
    const registry = new AvatarRegistry({ assetStore: store });
    const bytes = new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);
    await registry.addImage('story-a', { id: 'story:celeste-rothwell', name: 'Celeste Rothwell' }, 'default', bytes, { filename: 'celeste.webp' });
    await registry.addImage('story-a', { id: 'story:celeste-rothwell', name: 'Celeste Rothwell' }, 'intimacy', bytes, { filename: 'intimacy_celeste.webp' });
    const dom = new JSDOM('<div id="portraits"></div>');
    const repository = makeRepository();
    const panel = new IcaImportPanel({
        document: dom.window.document,
        container: dom.window.document.getElementById('portraits'),
        importer: new IcaAssetPackageImporter({ avatarRegistry: registry }),
        getScope: () => 'story-a',
        getCharacters: () => [],
        settingsRepository: repository,
    });
    panel.mount();
    await panel.ready;
    const card = dom.window.document.querySelector('.nm-next-ica-saved-character');
    assert.ok(card, panel.statusElement.textContent || 'Saved portrait list did not render');
    assert.match(card.textContent, /Celeste Rothwell/);
    assert.equal(card.querySelectorAll('.nm-next-ica-saved-variant').length, 2);
    assert.equal(card.querySelectorAll('img').length, 2);
    [...card.querySelectorAll('button')].find(button => button.textContent.includes('Edit display settings')).click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(panel.characterSettingsControls.name.value, 'Celeste Rothwell');
    const enabled = card.querySelector('input[type="checkbox"]');
    enabled.checked = false;
    enabled.dispatchEvent(new dom.window.Event('change'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(repository.get('ica.characters.celeste-rothwell').enabled, false);
    const deleteButton = card.querySelector('.nm-next-ica-saved-variant button');
    deleteButton.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await store.listAssets('story-a')).length, 1);
    panel.unmount();
    await store.close();
    dom.window.close();
});
