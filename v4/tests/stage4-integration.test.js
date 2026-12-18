import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../settings.html', import.meta.url), 'utf8');
const storage = await readFile(new URL('../scoped-storage.js', import.meta.url), 'utf8');

test('master import is integrated into the main Tools action strip and supports ZIP/NIF/JSON selection', () => {
    assert.match(html, /nm-btn-master-import/);
    assert.match(html, /Master Import Package \(ZIP \/ NIF \/ Backup\)/);
    assert.match(html, /nm-master-import-file/);
    assert.match(source, /readZipArchiveEntries\(bytes\)/);
    assert.match(source, /inspectMasterImport\(entries, file\.name\)/);
});

test('preview confirms one scoped import and preserves destination ingestion cursor fields', () => {
    assert.match(source, /openMasterImportPreview\(preview\)/);
    assert.match(source, /saveStoryData\(scopeKey, patch\)/);
    assert.match(source, /lastProcessedMsgIdx', 'lastProcessedMsgHash', 'lastContentHash', 'cacheLock'/);
    assert.match(source, /importedRecords: merged\.records/);
    assert.match(source, /icaAssets: nextAssets/);
    assert.match(source, /importedPackages,/);
    assert.match(source, /importedLorebooks,/);
    assert.doesNotMatch(source, /activeChat\.(?:push|splice|pop|shift)\s*\(/);
    assert.doesNotMatch(source, /saveChatConditional/);
});

test('NIF record metadata and per-character portrait bytes are stored in scoped story data', () => {
    assert.match(source, /sourceFileName: preview\.fileName/);
    assert.match(source, /characterKey \|\| ''\).*path/);
    assert.match(source, /nextAssets\.push\(\{ \.\.\.asset, \.\.\.\(asset\.data \? \{ data: new Uint8Array\(asset\.data\) \} : \{\}\) \}\)/);
    assert.match(storage, /store\.put\(next\)/);
});

