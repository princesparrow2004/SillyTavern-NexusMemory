import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const masterSource = await readFile(new URL('../master-import.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../settings.html', import.meta.url), 'utf8');
const storage = await readFile(new URL('../scoped-storage.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');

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



test('Stage 4 Dynamic Wiki category pills expose the expanded canonical category set', () => {
    assert.match(source, /nm-wiki-category-filters/);
    assert.match(source, /data-nm-wiki-category/);
    assert.match(source, /inspectorWikiCategory/);
    assert.match(source, /classifyImportedWikiCategory\(item\)/);
    assert.match(source, /item\.category \|\| classifyImportedWikiCategory\(item\)/);
    assert.match(source, /wikiCategoryBtn/);
    for (const category of ['Schedule & Routine', 'Culture & Customs', 'Relationship', 'Item & Artifact', 'History', 'Worldbuilding', 'Magic & Tech']) {
        assert.ok(source.includes(category), 'filter/editor exposes ' + category);
    }
    assert.match(source, /normalizeImportedSecretTitle/);
    assert.match(source, /projection\.movedEvents/);
    assert.match(source, /projection\.healedSecrets/);
    assert.match(source, /projection\.healedWikiTitles/);
    assert.match(source, /projection\.reclassifiedWiki/);
    assert.match(source, /projection\.changed/);
    assert.match(css, /\.nm-wiki-category-filters/);
    assert.match(css, /\.nm-wiki-filter-pill\.active/);
});

test('Stage 4 strict tier separation and structured section projection are wired into load-time healing', () => {
    assert.match(masterSource, /splitStructuredSections/);
    assert.ok(masterSource.includes("sectionValue(sections, ['RELATIONSHIPS', 'CONNECTIONS'])"));
    assert.ok(masterSource.includes("sectionValue(sections, ['SECRETS'])"));
    assert.ok(masterSource.includes('sourceRecordKeys'));
    assert.ok(masterSource.includes('stateByCharacter'));
    assert.doesNotMatch(source, /Scenario & Opening/);
    assert.match(source, /History/);
    assert.match(source, /Magic & Tech/);
    assert.match(masterSource, /isNonLoreCardMetadata/);
    assert.match(masterSource, /dedupeImportedEntityBiographies/);
});


test('Stage 4 secret Known by repair and display are wired into projection and inspector', () => {
    assert.match(masterSource, /inferImportedSecretKnownBy/);
    assert.match(masterSource, /healedSecretKnowledge/);
    assert.match(masterSource, /ownerCharacter/);
    assert.match(source, /Known by:/);
    assert.match(source, /item\.knownBy\?\.length/);
});

test('Stage 4 general Dynamic Wiki deduplication and ICA secondary-avatar cleanup are wired', () => {
    assert.match(masterSource, /dedupeImportedWikiEntries/);
    assert.match(masterSource, /dedupedDynamicWikiEntries/);
    assert.match(masterSource, /stripIcaOwnerPrefix/);
    assert.match(source, /pruneIcaSecondaryCharacterDuplicates/);
    assert.match(source, /Alternate \/ Secondary/);
    assert.doesNotMatch(source, /renderSlot\(entry, 'altAvatar', 'Intimacy \/ Alt'/);
    assert.match(source, /stem = stem\.replace\(\/\^\(\?:\(\?:character\|portrait\|avatar\)/);
});


test('Stage 4 classifier gives profile identity and explicit rule framing precedence in import and hydration', () => {
    assert.match(masterSource, /function characterProfileOwner/);
    assert.match(masterSource, /profileOwner \|\| normalizeImportedTitle/);
    assert.match(masterSource, /explicitRuleFrame/);
    assert.match(masterSource, /profileOwner && entry\.name !== profileOwner/);
    assert.ok(masterSource.indexOf("if (explicitRuleFrame || type === 'rule'") < masterSource.indexOf("|| magicSystemCue) return 'Magic & Tech'"));
});
