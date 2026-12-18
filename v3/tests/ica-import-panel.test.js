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

test('Portraits tab offers the same master importer instead of a second file picker', async () => {
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'ica-panel-master-' + (++sequence) });
    const registry = new AvatarRegistry({ assetStore: store });
    let calls = 0;
    const dom = new JSDOM('<div id="portraits"></div>');
    const panel = new IcaImportPanel({
        document: dom.window.document,
        container: dom.window.document.getElementById('portraits'),
        importer: new IcaAssetPackageImporter({ avatarRegistry: registry }),
        getScope: () => 'story-a',
        getCharacters: () => [],
        onMasterImport: () => { calls += 1; },
    });
    panel.mount();
    await panel.ready;
    assert.equal(panel.root.querySelector('input[type="file"]').hidden, true);
    assert.equal(panel.root.querySelector('button.nm-next-ica-master-import').textContent, 'Import package / backup');
    panel.root.querySelector('button.nm-next-ica-master-import').click();
    assert.equal(calls, 1);
    panel.unmount();
    await store.close();
    dom.window.close();
});

test('ZIP preview rows can be unchecked or removed before import', async () => {
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'ica-panel-selection-' + (++sequence) });
    const registry = new AvatarRegistry({ assetStore: store });
    const dom = new JSDOM('<div id="portraits"></div>');
    const panel = new IcaImportPanel({
        document: dom.window.document,
        container: dom.window.document.getElementById('portraits'),
        importer: new IcaAssetPackageImporter({ avatarRegistry: registry }),
        getScope: () => 'story-a',
        getCharacters: () => [],
        settingsRepository: makeRepository(),
    });
    panel.mount();
    await panel.ready;
    panel.pending = { kind: 'zip', rows: [] };
    const webp = new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);
    panel._renderZipPreview([
        { name: 'ica/assets/characters/celeste.webp', data: webp, defaultIncluded: true, suggestedCharacterName: 'Celeste', inferredCharacterName: 'Celeste', suggestedVariant: 'default' },
        { name: 'ica/assets/characters/arjun.webp', data: webp, defaultIncluded: true, suggestedCharacterName: 'Arjun', inferredCharacterName: 'Arjun', suggestedVariant: 'default' },
        { name: 'ica/assets/dom/scene.webp', data: webp, defaultIncluded: false, suggestedCharacterName: 'Scene', inferredCharacterName: 'Scene', suggestedVariant: 'default' },
    ], []);
    const rows = [...panel.previewElement.querySelectorAll('.nm-next-ica-import-row')];
    assert.equal(rows.length, 3);
    const checkboxes = rows.map(row => row.querySelector('input[type="checkbox"]'));
    assert.deepEqual(checkboxes.map(input => input.checked), [true, true, false]);
    const bulkButtons = [...panel.previewElement.querySelectorAll('.nm-next-ica-selection-actions button')];
    assert.equal(bulkButtons.length, 2);
    bulkButtons[0].click();
    assert.deepEqual(checkboxes.map(input => input.checked), [true, true, true]);
    bulkButtons[1].click();
    assert.deepEqual(checkboxes.map(input => input.checked), [false, false, false]);
    checkboxes[1].checked = true;
    checkboxes[1].dispatchEvent(new dom.window.Event('change'));
    checkboxes[0].checked = false;
    checkboxes[0].dispatchEvent(new dom.window.Event('change'));
    assert.equal(panel.pending.rows[0].selected, false);
    assert.equal(panel.pending.rows[1].selected, true);
    rows[1].querySelector('.nm-next-ica-remove-row').click();
    assert.equal(panel.pending.rows[1].selected, false);
    assert.equal(panel.importButton.disabled, true);
    panel.unmount();
    await store.close();
    dom.window.close();
});


test('master ZIP preview exposes a top-level package commit beside portrait selection controls', async () => {
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'ica-panel-master-commit-' + (++sequence) });
    const registry = new AvatarRegistry({ assetStore: store });
    const dom = new JSDOM('<div id="portraits"></div>');
    let receivedAssignments = null;
    let commits = 0;
    const panel = new IcaImportPanel({
        document: dom.window.document,
        container: dom.window.document.getElementById('portraits'),
        importer: new IcaAssetPackageImporter({ avatarRegistry: registry }),
        getScope: () => 'story-a',
        getCharacters: () => [],
        onMasterImport: () => {},
    });
    panel.mount();
    await panel.ready;
    const webp = new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);
    const entries = [
        { name: 'ica/assets/characters/celeste.webp', data: webp, defaultIncluded: true, suggestedCharacterName: 'Celeste', inferredCharacterName: 'Celeste', suggestedVariant: 'default' },
        { name: 'ica/assets/characters/arjun.webp', data: webp, defaultIncluded: false, suggestedCharacterName: 'Arjun', inferredCharacterName: 'Arjun', suggestedVariant: 'alternate' },
    ];
    await panel.openMasterZipPreview({
        bytes: new Uint8Array([1]),
        entries,
        memorySummary: 'Records in file: 279',
        onImport: async assignments => {
            commits += 1;
            receivedAssignments = assignments;
            return { summary: 'Imported 279 memory records and 1 character portrait.' };
        },
    });
    const actionRow = panel.previewElement.querySelector('.nm-next-ica-selection-actions');
    const topCommit = actionRow.querySelector('.nm-next-ica-import-selected-package');
    assert.ok(topCommit);
    assert.equal(topCommit.textContent, 'Import selected package');
    assert.equal(actionRow.querySelectorAll('button').length, 3);
    assert.equal(panel.importButton.hidden, true);
    assert.equal(topCommit.disabled, false);
    const checkboxes = [...panel.previewElement.querySelectorAll('input[type="checkbox"]')];
    checkboxes[1].checked = true;
    checkboxes[1].dispatchEvent(new dom.window.Event('change'));
    topCommit.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(commits, 1);
    assert.deepEqual(receivedAssignments.map(item => item.characterName).sort(), ['Arjun', 'Celeste']);
    assert.equal(receivedAssignments.length, 2);
    assert.equal(panel.pending, null);
    panel.unmount();
    await store.close();
    dom.window.close();
});


test('Portraits master import reports asynchronous picker/import errors visibly', async () => {
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'ica-panel-master-error-' + (++sequence) });
    const registry = new AvatarRegistry({ assetStore: store });
    const dom = new JSDOM('<div id="portraits"></div>');
    const panel = new IcaImportPanel({
        document: dom.window.document,
        container: dom.window.document.getElementById('portraits'),
        importer: new IcaAssetPackageImporter({ avatarRegistry: registry }),
        getScope: () => 'story-a',
        getCharacters: () => [],
        onMasterImport: async () => { throw new Error('file selection failed'); },
    });
    panel.mount();
    await panel.ready;
    panel.root.querySelector('button.nm-next-ica-master-import').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(panel.statusElement.textContent, /Package import failed: file selection failed/);
    panel.unmount();
    await store.close();
    dom.window.close();
});


test('ICA portrait imports publish running and completed shared progress states', async () => {
    const store = new IndexedDbMemoryStore({ indexedDB, dbName: 'ica-progress-' + (++sequence) });
    const dom = new JSDOM('<div id="portraits"></div>');
    const progress = [];
    const importer = {
        avatarRegistry: { assetStore: store },
        inspectZip() {},
        inspectPngCard() {},
        async importStandaloneImage() { return { status: 'imported' }; },
    };
    const panel = new IcaImportPanel({
        document: dom.window.document,
        container: dom.window.document.getElementById('portraits'),
        importer,
        getScope: () => 'story-a',
        getCharacters: () => [],
        onProgress: value => progress.push(value),
    });
    panel.mount();
    await panel.ready;
    panel.importButton = dom.window.document.createElement('button');
    panel.pending = {
        kind: 'image', scopeId: 'story-a', bytes: new Uint8Array([1]),
        name: { value: 'Ari' }, variant: { value: 'default' }, filename: 'ari.png',
    };
    await panel._import();
    assert.deepEqual(progress.map(item => item.state), ['running', 'completed']);
    assert.equal(progress[0].operation, 'ICA portrait import');
    panel.unmount();
    await store.close();
    dom.window.close();
});
