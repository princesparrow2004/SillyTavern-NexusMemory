import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createMemoryDocument, createMemoryRecord } from '../../src/domain/memory-document.js';
import { exportScenarioNif } from '../../src/application/interchange/memory-package.js';

const root = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = createServer(async (request, response) => {
    try {
        const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        const file = resolve(root, '.' + pathname);
        if (file !== root && !file.startsWith(root + sep)) throw new Error('Invalid path');
        const data = await readFile(file);
        response.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        response.end(data);
    } catch {
        response.writeHead(404); response.end('Not found');
    }
});

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function storedZip(entries) {
    const local = []; const central = []; let offset = 0;
    for (const [name, value] of entries) {
        const filename = Buffer.from(name, 'utf8');
        const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
        const crc = crc32(data);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
        header.writeUInt16LE(0x0800, 6); header.writeUInt16LE(0, 8);
        header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22);
        header.writeUInt16LE(filename.length, 26);
        local.push(header, filename, data);
        const directory = Buffer.alloc(46);
        directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
        directory.writeUInt16LE(0x0800, 8); directory.writeUInt16LE(0, 10);
        directory.writeUInt32LE(crc, 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24);
        directory.writeUInt16LE(filename.length, 28); directory.writeUInt32LE(offset, 42);
        central.push(directory, filename);
        offset += header.length + filename.length + data.length;
    }
    const centralBytes = Buffer.concat(central);
    const localBytes = Buffer.concat(local);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(localBytes.length, 16);
    return Buffer.concat([localBytes, centralBytes, end]);
}
function makeNif(count, prefix) {
    const document = createMemoryDocument({ kind: 'chat', id: prefix }, { now: () => 100 });
    for (let i = 0; i < count; i += 1) {
        document.records.push(createMemoryRecord({
            id: prefix + '-record-' + i,
            type: ['fact', 'entity', 'event', 'rule', 'state'][i % 5],
            title: prefix + ' ' + ['fact', 'entity', 'event', 'rule', 'state'][i % 5] + ' ' + i,
            content: 'A portable fixture memory record number ' + i + '.',
            confidence: 0.9,
            sourceEvidence: [{ kind: 'direct_statement', messageId: 'fixture-message-' + i }],
            knowledge: { visibility: 'public' },
        }, document.scope, { now: () => 100 }));
    }
    return exportScenarioNif(document, { now: 200 });
}

const zipNif = makeNif(279, 'zip-fixture');
const standaloneNif = makeNif(1, 'nif-fixture');
const v1 = {
    chatId: 'v1-fixture',
    chatMemory: { tiers: {
        wiki: [{ id: 'v1-wiki-1', name: 'Old tower', content: 'The old tower stands.' }],
        states: [{ id: 'v1-state-1', character: 'Ari', mood: 'calm', content: 'Ari is calm.' }],
        secrets: [{ id: 'v1-secret-1', content: 'The vault is sealed.', knownBy: ['Ari'] }],
        pinned: [{ id: 'v1-pin-1', title: 'No entry', content: 'The vault is sealed.' }],
        recaps: [{ id: 'v1-recap-1', title: 'Arrival', summary: 'Ari arrives.' }],
        chapters: [
            { id: 'v1-chapter-1', title: 'Chapter one', content: 'Ari arrives.', sequence: 1 },
            { id: 'v1-chapter-2', title: 'Chapter two', content: 'Ari enters the archive.', sequence: 2 },
        ],
    }, checkpoints: [] },
    wkwData: { items: [{ id: 'v1-wkw-1', fact: 'Ari knows the vault is sealed.', knownBy: ['Ari'], unknownTo: ['Mira'] }] },
    settings: { enabled: true },
    lorebook: { entries: {} },
};
const nifPath = 'scenario/Generic_Fixture_NexusMemory_v2.nif.json';
const portraitPath = 'ica/assets/characters/Ari.png';
const icaManifest = {
    format: 'nexus-memory-ica-package', formatVersion: 2,
    scenario: { name: 'Generic fixture' },
    files: { nexusMemoryNif: nifPath, characterPortrait: portraitPath },
    assets: [{ id: 'mobile-ari-portrait', path: portraitPath, category: 'character',
        assetType: 'character_avatar', characterName: 'Ari', mimeType: 'image/png' }],
};
const packageManifest = {
    format: 'scenario-importer-package', formatVersion: 2,
    scenario: { name: 'Generic fixture' },
    files: [
        { path: nifPath, kind: 'nexus-memory-v2-nif' },
        { path: 'ica/manifest.json', kind: 'nexus-memory-ica-manifest' },
        { path: portraitPath, kind: 'character_avatar', assetId: 'mobile-ari-portrait' },
    ],
    icaManifest: 'ica/manifest.json',
};
const zip = storedZip([
    [nifPath, JSON.stringify(zipNif)],
    [portraitPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6WQAAAAASUVORK5CYII=', 'base64')],
    ['ica/manifest.json', JSON.stringify(icaManifest)],
    ['manifest.json', JSON.stringify(packageManifest)],
]);

let browser;
let page;
let exitCode = 0;
let passMessage = '';
const consoleErrors = [];
try {
    await new Promise(resolveListen => server.listen(4173, '127.0.0.1', resolveListen));
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', error => consoleErrors.push(error.message));
    await page.goto('http://127.0.0.1:4173/next/tests/e2e/harness.html', { waitUntil: 'networkidle' });
    await page.waitForSelector('#nexus-memory-next-extension');
    await page.locator('.nm-next-drawer-header').click();
    assert.equal(await page.locator('.nm-next-extraction-progress').isVisible(), false,
        'idle progress must stay hidden and must not occupy mobile header space');
    const mobileHeaderOrder = await page.evaluate(() => {
        const header = document.querySelector('.nm-next-app-header')?.getBoundingClientRect();
        const sidebar = document.querySelector('.nm-next-sidebar')?.getBoundingClientRect();
        return { headerBottom: header?.bottom ?? 0, sidebarTop: sidebar?.top ?? 0 };
    });
    assert.ok(mobileHeaderOrder.sidebarTop >= mobileHeaderOrder.headerBottom - 1,
        'mobile navigation must not overlap the status/progress header');

    // Exercise both SillyTavern raw-generation signatures through the real extractor
    // using a multi-turn transcript, not just a one-message adapter unit fixture.
    const generationCompatibility = await page.evaluate(async () => {
        const context = window.__nmContext;
        const app = window.__nmApp;
        const messages = [
            { id: 'compat-1', name: 'User', text: 'I enter the archive.', isUser: true },
            { id: 'compat-2', name: 'Ari', text: 'The archive door is sealed.', isUser: false },
            { id: 'compat-3', name: 'User', text: 'I ask who sealed it.', isUser: true },
        ];
        let positionalArgs = null;
        context.generateRaw = async function(prompt, api, instruct, quietToLoud, systemPrompt, responseLength) {
            positionalArgs = { prompt, api, instruct, quietToLoud, systemPrompt, responseLength };
            return JSON.stringify({ records: [] });
        };
        await app.extractor.extract(messages, { scopeId: 'mobile-e2e-chat', selectedMessageIds: messages.map(item => item.id) });
        let objectArgs = null;
        context.generateRaw = async args => {
            objectArgs = args;
            return JSON.stringify({ records: [] });
        };
        await app.extractor.extract(messages, { scopeId: 'mobile-e2e-chat', selectedMessageIds: messages.map(item => item.id) });
        return {
            positional: Boolean(positionalArgs?.prompt && positionalArgs?.systemPrompt)
                && positionalArgs.api === null && positionalArgs.instruct === false
                && positionalArgs.quietToLoud === false && positionalArgs.responseLength > 0,
            object: Boolean(objectArgs?.prompt && objectArgs?.systemPrompt)
                && objectArgs.quietToLoud === false && objectArgs.responseLength > 0,
        };
    });
    assert.deepEqual(generationCompatibility, { positional: true, object: true },
        'both SillyTavern generateRaw signatures must work with a multi-turn extraction');

    // Select and test a real SillyTavern Connection Manager profile through the Next UI.
    const profileSelection = await page.evaluate(async () => {
        const mode = document.querySelector('[data-setting-path="extraction.connectionMode"]');
        if (!mode) throw new Error('AI connection mode selector is missing');
        mode.value = 'connection-manager';
        mode.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 25));
        const select = document.querySelector('[data-setting-path="extraction.connectionProfileId"]');
        if (!select) throw new Error('Connection profile selector is missing');
        select.closest('details').open = true;
        select.value = 'e2e-profile';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
        document.querySelector('.nm-next-test-connection').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        return { value: select.value, calls: window.__nmContext.__connectionManagerCalls };
    });
    assert.equal(profileSelection.value, 'e2e-profile');
    await page.locator('.nm-next-settings-status').filter({ hasText: /Connection successful: E2E Connection/ }).waitFor();
    const profileGenerationCalls = await page.evaluate(async () => {
        const messages = window.__nmApp.platform.getTranscriptSnapshot().messages.slice(0, 2);
        await window.__nmApp.extractor.extract(messages, {
            scopeId: window.__nmApp.platform.getActiveScope().id,
            selectedMessageIds: messages.map(message => message.id),
        });
        return window.__nmContext.__connectionManagerCalls;
    });
    assert.ok(profileGenerationCalls >= 2, 'selected Connection Manager profile must handle extraction generation');

    // Exercise the V1-style direct OpenAI-compatible mode through the new V2-owned profile UI.
    const directModeSetup = await page.evaluate(async () => {
        const setField = (path, value) => {
            const field = document.querySelector('[data-setting-path="' + path + '"]');
            field.value = value;
            field.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setField('extraction.connectionMode', 'openai-compatible');
        setField('extraction.endpointUrl', 'https://api.example.test/v1');
        setField('extraction.model', 'fixture-model');
        setField('extraction.apiKey', 'fixture-key');
        await new Promise(resolve => setTimeout(resolve, 20));
        document.querySelector('.nm-next-test-connection').click();
        return window.__nmDirectApiCalls;
    });
    await page.locator('.nm-next-settings-status')
        .filter({ hasText: /Connection successful: openai-compatible/ }).waitFor();
    const directGenerationCalls = await page.evaluate(async () => {
        const messages = window.__nmApp.platform.getTranscriptSnapshot().messages.slice(0, 2);
        await window.__nmApp.extractor.extract(messages, {
            scopeId: window.__nmApp.platform.getActiveScope().id,
            selectedMessageIds: messages.map(message => message.id),
        });
        return window.__nmDirectApiCalls;
    });
    assert.ok(directGenerationCalls > directModeSetup,
        'manual extraction generation must route through the configured direct API endpoint');

    const icaAcceptance = await page.evaluate(async () => {
        const renderer = window.__nmApp.renderer;
        const originalResolve = window.__nmApp.avatarRegistry.resolve;
        window.__nmApp.avatarRegistry.resolve = async (_scope, _character, variant) => ({
            assetId: 'mobile-e2e-' + variant,
            url: '/fixture-' + variant + '.png',
        });
        const host = document.createElement('div');
        host.innerHTML = '<div class="mes"><div class="mes_text">Ari draws her sword before entering.</div></div>';
        document.body.appendChild(host);
        const messageElement = host.querySelector('.mes');
        const message = { id: 'ica-e2e', mes: 'Ari draws her sword before entering.', isUser: false };
        const args = {
            scopeId: 'mobile-e2e-chat',
            messageElement,
            message,
            characters: [{
                id: 'ari', name: 'Ari Voss', avatarMode: 'mapped', variantStrategy: 'triggered',
                imageMappings: [{ label: 'alternate', triggers: ['draws her sword'], priority: 10 }],
            }],
            settings: {
                enabled: true, messageScope: 'both', nameMatch: 'first-and-full',
                avatarMode: 'mapped', variantStrategy: 'triggered',
            },
        };
        const changed = await renderer.renderMessage(args);
        const image = messageElement.querySelector('.nm-next-ica-avatar');
        const unchanged = await renderer.renderMessage(args);
        const result = {
            changed,
            src: image?.getAttribute('src') || '',
            wrappers: messageElement.querySelectorAll('.nm-next-ica-wrap').length,
            unchanged,
            originalMessage: message.mes,
        };
        window.__nmApp.avatarRegistry.resolve = originalResolve;
        host.remove();
        return result;
    });
    assert.equal(icaAcceptance.changed, true);
    assert.equal(icaAcceptance.src, '/fixture-alternate.png');
    assert.equal(icaAcceptance.wrappers, 1);
    assert.equal(icaAcceptance.unchanged, false);
    assert.equal(icaAcceptance.originalMessage, 'Ari draws her sword before entering.');

    await page.evaluate(() => window.__nmApp.panel.setExtractionProgress({
        state: 'completed-with-errors', completed: 1, attempted: 2, total: 2, failed: 1,
        failureReasons: [{ engine: 'Dynamic Wiki', messageId: 'compat-2', stage: 'extract-or-apply', reason: 'No message generated' }],
    }));
    await page.getByText(/Failure details: Dynamic Wiki \/ message compat-2 \/ extract-or-apply \/ No message generated/).waitFor();

    for (const tab of ['overview', 'memories', 'settings', 'portraits']) {
        await page.locator('#nm-next-tab-button-' + tab).click();
        assert.equal(await page.locator('#nm-next-tab-' + tab).isVisible(), true, tab + ' tab should be visible');
        assert.equal(await page.locator('.nm-next-extraction-progress').isVisible(), true, 'global progress must remain visible on ' + tab);
        const width = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
        assert.ok(width.document <= width.viewport, 'horizontal overflow after opening ' + tab + ': ' + JSON.stringify(width));
    }

    await page.locator('#nm-next-tab-button-portraits').click();
    const [zipChooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.locator('.nm-next-ica-master-import').click(),
    ]);
    await zipChooser.setFiles({ name: 'memory-and-portraits.zip', mimeType: 'application/zip', buffer: zip });
    await page.getByText('Package import preview', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Select all', exact: true }).click();
    await page.locator('.nm-next-ica-import-selected-package').waitFor({ state: 'visible' });
    await page.locator('.nm-next-ica-import-selected-package').click();
    await page.locator('.nm-next-settings-status').filter({ hasText: 'Imported 279 memory records' }).waitFor({ timeout: 15000 });
    assert.match(await page.locator('.nm-next-settings-status').innerText(), /1 character portraits?/i);
    const mixedZipImport = await page.evaluate(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return {
            types: [...new Set(doc.records.filter(record => record.metadata?.importedFrom === 'Scenario Importer v2').map(record => record.type))].sort(),
            active: doc.records.filter(record => record.metadata?.importedFrom === 'Scenario Importer v2' && record.lifecycle === 'active').length,
        };
    });
    assert.deepEqual(mixedZipImport.types, ['entity', 'event', 'fact', 'rule', 'state']);
    assert.equal(mixedZipImport.active, 279);

    await page.locator('#nm-next-tab-button-overview').click();
    const importButton = page.locator('#nm-next-tab-overview button', { hasText: 'Import package / backup' });
    const [nifChooser] = await Promise.all([page.waitForEvent('filechooser'), importButton.click()]);
    await nifChooser.setFiles({ name: 'standalone.nif.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(standaloneNif)) });
    await page.locator('.nm-next-settings-status').filter({ hasText: 'Imported 1 memory records' }).waitFor({ timeout: 15000 });

    const [v1Chooser] = await Promise.all([page.waitForEvent('filechooser'), importButton.click()]);
    await v1Chooser.setFiles({ name: 'legacy-v1.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(v1)) });
    await page.locator('.nm-next-settings-status').filter({ hasText: 'Imported 8 memory records' }).waitFor({ timeout: 15000 });

    // Exercise durable recap generation and chapter merging against the imported V1 fixture.
    await page.locator('#nm-next-tab-button-overview').click();
    await page.getByRole('button', { name: 'Generate recap' }).click();
    await page.locator('.nm-next-settings-status').filter({ hasText: 'Generate recap completed' }).waitFor({ timeout: 15000 });
    const chapterIds = await page.evaluate(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return doc.records.filter(record => record.type === 'chapter' && record.lifecycle === 'active').map(record => record.id);
    });
    assert.equal(chapterIds.length, 2, 'V1 fixture should import two active chapters');
    await page.evaluate(ids => { window.prompt = () => ids.join(','); }, chapterIds);
    await page.getByRole('button', { name: 'Merge chapters by record ID' }).click();
    await page.locator('.nm-next-settings-status').filter({ hasText: 'Merge chapters by record ID completed' }).waitFor({ timeout: 15000 });
    const mergedChapters = await page.evaluate(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return {
            active: doc.records.filter(record => record.type === 'chapter' && record.lifecycle === 'active').length,
            archived: doc.records.filter(record => record.type === 'chapter' && record.lifecycle === 'archived').length,
            mergedContent: doc.records.find(record => record.type === 'chapter' && record.lifecycle === 'active')?.content || '',
        };
    });
    assert.equal(mergedChapters.active, 1);
    assert.equal(mergedChapters.archived, 1);
    assert.match(mergedChapters.mergedContent, /Ari arrives/);
    assert.match(mergedChapters.mergedContent, /Ari enters the archive/);
    await page.getByRole('button', { name: 'Inspect background jobs' }).click();
    await page.locator('.nm-next-settings-status').filter({ hasText: /recap: completed/ }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'Rebuild memory search index' }).click();
    await page.locator('.nm-next-settings-status').filter({ hasText: /Search index rebuilt:/ }).waitFor({ timeout: 15000 });

    // Bidirectional Lorebook preview/apply writes memory records to World Info and imports a reverse entry.
    await page.evaluate(async () => {
        const context = window.__nmContext;
        context.__worldInfo['E2E World'] = { entries: {
            99: { uid: 99, key: ['Lorebook-only'], comment: 'Lorebook-only note', content: 'A reverse-synced note.', enabled: true },
        } };
        await window.__nmApp.settingsRepository.update({ lorebook: {
            enabled: true, syncDirection: 'bidirectional', syncCategories: ['facts','recaps','chapters'],
            overwriteExisting: true, autoSync: false,
        } });
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        const preview = await window.__nmApp.lorebook.preview(doc, { scopeId: 'mobile-e2e-chat' });
        const result = await window.__nmApp.lorebook.apply(preview, { confirmed: true });
        if (!result.written) throw new Error('Bidirectional Lorebook sync wrote no changes');
    });
    const reverseLorebook = await page.evaluate(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return {
            imported: doc.records.some(record => record.title === 'Lorebook-only note' && record.content === 'A reverse-synced note.'),
            worldInfoEntries: Object.keys(window.__nmContext.__worldInfo['E2E World'].entries).length,
        };
    });
    assert.equal(reverseLorebook.imported, true);
    assert.ok(reverseLorebook.worldInfoEntries > 1);

    // Invalid portrait bytes must be rejected cleanly rather than persisted as an asset.
    const invalidPortraitRejected = await page.evaluate(async () => {
        try {
            await window.__nmApp.icaImporter.importStandaloneImage(
                'mobile-e2e-chat', new Uint8Array([1,2,3]), 'ari.png',
                [{ id: 'ari.png', name: 'Ari' }], 'default', 'invalid.png',
            );
            return false;
        } catch { return true; }
    });
    assert.equal(invalidPortraitRejected, true, 'invalid portrait bytes should be rejected');

    await page.locator('#nm-next-tab-button-memories').click();
    assert.equal(await page.getByLabel('Memory projection view').locator('option').first().innerText(), 'All views');
    const projection = page.getByLabel('Memory projection view');
    for (const view of ['rolling_recaps','chapter_archives','dynamic_wiki','character_states','secrets','pinned_canon']) {
        await projection.selectOption(view);
        assert.equal(await projection.inputValue(), view, 'projection view should be selectable: ' + view);
    }
    await projection.selectOption('all');
    const mobileWkwRecord = createMemoryRecord({
        id: 'mobile-wkw-claim', type: 'knowledge_claim', title: 'The archive key is hidden',
        content: 'Mira keeps the archive key.', confidence: 0.9,
        sourceEvidence: [{ kind: 'direct_statement', messageId: 'mobile-wkw-source' }],
        knowledge: { visibility: 'unknown', knownBy: [], notKnownBy: [], evidenceIds: [] },
        extensions: { wkw: { fact: 'Mira keeps the archive key.', knownBy: ['Mira'], unknownTo: ['Ari'],
            suspectedBy: [], hidingFrom: ['Ari'], falseBeliefs: [], characterStates: [], publicStatus: 'Unconfirmed' } },
    }, { kind: 'chat', id: 'mobile-e2e-chat' });
    await page.evaluate(async record => {
        const app = window.__nmApp;
        const doc = await app.store.loadDocument('mobile-e2e-chat');
        doc.records.push(record);
        doc.revision += 1;
        await app.store.saveDocument('mobile-e2e-chat', doc, { revision: doc.revision, snapshot: true });
        await app.dashboard.refresh();
    }, mobileWkwRecord);
    const categoryFilter = page.getByLabel('Filter by memory category');
    // Earlier mobile steps leave a search term in the Library; clear it so
    // the newly inserted WKW fixture is not hidden by unrelated search state.
    await page.getByLabel('Search memory records').fill('');
    await categoryFilter.selectOption('wkw');
    const wkwCard = page.locator('.nm-next-dashboard-record').filter({ hasText: 'The archive key is hidden' });
    await wkwCard.locator('summary').click();
    await wkwCard.getByRole('button', { name: 'Edit WKW knowledge' }).click();
    const wkwEditor = page.locator('.nm-next-dashboard-wkw-editor');
    await wkwEditor.locator('[aria-label="WKW fact"]').fill('Mira protects the archive key.');
    await wkwEditor.locator('[aria-label="Known by"]').fill('Mira, Celeste');
    await wkwEditor.locator('[aria-label="False beliefs JSON"]').fill('[{"character":"Ari","belief":"The key was lost."}]');
    const wkwEditorBox = await wkwEditor.boundingBox();
    assert.ok(wkwEditorBox && wkwEditorBox.x >= 0 && wkwEditorBox.width <= 390
        && wkwEditorBox.x + wkwEditorBox.width <= 390,
    'WKW editor must fit the 390px mobile viewport width');
    const mobileWidth = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
    assert.ok(mobileWidth.document <= mobileWidth.viewport, 'WKW editor must not introduce horizontal overflow');
    const toolbar = await wkwCard.locator('.nm-next-dashboard-actions').boundingBox();
    const inspect = await wkwCard.getByRole('button', { name: 'Inspect JSON' }).boundingBox();
    assert.ok(toolbar && inspect && inspect.x >= toolbar.x && inspect.x + inspect.width <= toolbar.x + toolbar.width,
        'Inspect JSON must fit inside the wrapped mobile toolbar');
    await wkwEditor.getByRole('button', { name: 'Save WKW knowledge' }).click();
    await page.waitForFunction(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return doc.records.find(record => record.id === 'mobile-wkw-claim')?.extensions?.wkw?.fact === 'Mira protects the archive key.';
    });
    await categoryFilter.selectOption('entity');
    const entityScope = { kind: 'chat', id: 'mobile-e2e-chat' };
    const makeMobileEntity = (id, title, excerpt) => createMemoryRecord({
        id, type: 'entity', title, content: { kind: 'person' },
        sourceEvidence: [{ kind: 'direct_statement', messageId: id, excerpt }],
        knowledge: { visibility: 'public', knownBy: [], notKnownBy: [], evidenceIds: [] },
        confidence: 1,
    }, entityScope);
    const mobileIdentityRecords = [
        makeMobileEntity('mobile-celeste-short', 'Celeste', 'Celeste Rothwell unlocks the archive.'),
        makeMobileEntity('mobile-celeste-full', 'Celeste Rothwell', 'Celeste Rothwell guards the archive.'),
        makeMobileEntity('mobile-mira-short', 'Mira', 'Mira Sol visits the archive.'),
        makeMobileEntity('mobile-mira-sol', 'Mira Sol', 'Mira Sol guards the archive.'),
        makeMobileEntity('mobile-mira-vale', 'Mira Vale', 'Mira Vale guards the archive.'),
    ];
    await page.evaluate(async records => {
        const app = window.__nmApp;
        const doc = await app.store.loadDocument('mobile-e2e-chat');
        doc.records.push(...records);
        doc.revision += 1;
        await app.store.saveDocument('mobile-e2e-chat', doc, { revision: doc.revision, snapshot: true });
        await app.dashboard.refresh();
    }, mobileIdentityRecords);
    const identityPreflight = await page.evaluate(async () => {
        const app = window.__nmApp;
        const doc = await app.store.loadDocument('mobile-e2e-chat');
        return app.dashboard.identityResolver.findUnambiguousDuplicates(doc)
            .map(pair => ({ canonicalId: pair.canonicalId, duplicateId: pair.duplicateId }));
    });
    assert.ok(identityPreflight.some(pair => pair.canonicalId === 'mobile-celeste-full'
        && pair.duplicateId === 'mobile-celeste-short'),
    'the Next resolver must identify the evidence-backed Celeste pair before the job runs');
    await page.getByRole('button', { name: 'Reconcile duplicate entities' }).click();
    await page.locator('.nm-next-dashboard-action-status').filter({ hasText: '1 duplicate entities merged' }).waitFor();
    const mobileIdentity = await page.evaluate(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return {
            celesteShort: doc.records.find(record => record.id === 'mobile-celeste-short')?.lifecycle,
            celesteFullAliases: doc.records.find(record => record.id === 'mobile-celeste-full')?.metadata?.aliases || [],
            miraShort: doc.records.find(record => record.id === 'mobile-mira-short')?.lifecycle,
        };
    });
    assert.equal(mobileIdentity.celesteShort, 'superseded');
    assert.ok(mobileIdentity.celesteFullAliases.includes('Celeste'));
    assert.equal(mobileIdentity.miraShort, 'active', 'ambiguous first-name match must remain separate');

    await page.locator('#nm-next-tab-button-overview').click();
    await page.getByRole('button', { name: 'Manual Memory Extraction' }).click();
    const manualDialog = page.locator('.nm-next-manual-extraction-dialog');
    const manualDialogBox = await manualDialog.boundingBox();
    assert.ok(manualDialogBox, 'manual extraction dialog must be visible after tap');
    assert.ok(manualDialogBox.x >= 0 && manualDialogBox.y >= 0
        && manualDialogBox.x + manualDialogBox.width <= 390
        && manualDialogBox.y + manualDialogBox.height <= 844
        && Math.abs(manualDialogBox.y - (844 - manualDialogBox.height) / 2) <= 16,
    'manual extraction dialog must fit inside the 390x844 mobile viewport');
    await page.getByRole('button', { name: 'Start Extraction' }).click();
    await page.locator('.nm-next-extraction-progress-bar').waitFor();
    await page.waitForFunction(() => {
        const label = document.querySelector('.nm-next-extraction-progress-label')?.textContent || '';
        return /completed|failed|running/i.test(label);
    }, { timeout: 15000 });
    await page.locator('.nm-next-extraction-progress-detail').filter({ hasText: /0 records returned/ }).waitFor({ timeout: 15000 });

    await page.locator('#nm-next-tab-button-settings').click();
    const setting = page.locator('[data-setting-path="general.debugLogging"]');
    if (await setting.count()) {
        const settingGroup = page.locator('.nm-next-settings-group').filter({ has: setting });
        await settingGroup.locator('summary').click();
        const lagSetting = page.locator('[data-setting-path="ingestion.autoExtractLagMessages"]');
        const lagGroup = page.locator('.nm-next-settings-group').filter({ has: lagSetting });
        if (!(await lagGroup.evaluate(element => element.open))) await lagGroup.locator('summary').click();
        assert.equal(await lagSetting.inputValue(), '4', 'automatic raw-message safety lag defaults to four turns');
        await lagSetting.fill('2');
        await lagSetting.dispatchEvent('change');
        await setting.check();
        await page.waitForFunction(() => {
            const saved = JSON.parse(localStorage.getItem('nm-e2e-extension-settings') || '{}');
            return saved.nexus_memory_next?.general?.debugLogging === true && saved.nexus_memory_next?.ingestion?.autoExtractLagMessages === 2;
        });
    }
    await page.evaluate(() => window.__nmContext.SlashCommandParser.commands.get('nm').callback({}, 'status'));
    const clipResult = await page.evaluate(() => window.__nmContext.SlashCommandParser.commands.get('nm-clip').callback({}, 'Ari remembers that the archive is sealed.'));
    assert.ok(String(clipResult).includes('extracted'), 'slash clip command should return extraction summary');

    const beforeReload = await page.evaluate(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return { records: doc?.records?.length || 0, portraits: (await window.__nmApp.store.listAssets('mobile-e2e-chat')).length };
    });
    assert.ok(beforeReload.records >= 287, 'all archive records should persist before reload: ' + JSON.stringify(beforeReload));
    assert.ok(beforeReload.portraits >= 1, 'selected portrait should persist before reload');
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('#nexus-memory-next-extension');
    await page.locator('.nm-next-drawer-header').click();
    await page.locator('#nm-next-tab-button-settings').click();
    const persistedSetting = page.locator('[data-setting-path="general.debugLogging"]');
    await page.locator('.nm-next-settings-group').filter({ has: persistedSetting }).locator('summary').click();
    assert.equal(await persistedSetting.isChecked(), true, 'Settings value must survive page reload');
    assert.equal(await page.locator('[data-setting-path="ingestion.autoExtractLagMessages"]').inputValue(), '2', 'raw-message lag setting must survive reload');
    const afterReload = await page.evaluate(async () => {
        const doc = await window.__nmApp.store.loadDocument('mobile-e2e-chat');
        return { records: doc?.records?.length || 0, portraits: (await window.__nmApp.store.listAssets('mobile-e2e-chat')).length };
    });
    assert.deepEqual(afterReload, beforeReload, 'IndexedDB data must survive page reload');
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
    assert.ok(dimensions.document <= dimensions.viewport, 'horizontal overflow after reload: ' + JSON.stringify(dimensions));
    assert.deepEqual(consoleErrors, [], 'browser console/page errors must remain empty');
    passMessage = 'PASS: 390x844 mobile E2E; dual-manifest ZIP with 279 mixed records and portrait, standalone NIF, V1 migration, evidence-backed/ambiguous identity reconciliation, WKW editor, manual extraction progress, dual generateRaw signatures, failure details, raw-message lag, settings, slash commands, reload persistence, no console errors or horizontal overflow.';
} catch (error) {
    exitCode = 1;
    console.error(error);
    if (page) {
        try { console.error('E2E diagnostics:', await page.locator('body').innerText(), consoleErrors); } catch { /* browser may already be closed */ }
    }
} finally {
    if (browser) {
        try { await browser.close(); }
        catch (error) { exitCode = 1; console.error('Browser cleanup failed:', error); }
    }
    try {
        await new Promise((resolveClose, rejectClose) => server.close(error => error ? rejectClose(error) : resolveClose()));
    } catch (error) {
        exitCode = 1;
        console.error('E2E server cleanup failed:', error);
    }
}
if (exitCode === 0) console.log(passMessage);
process.exitCode = exitCode;
