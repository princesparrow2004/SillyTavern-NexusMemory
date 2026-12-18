function humanizeFilename(value) {
    return String(value || '').split('/').pop().replace(/\.[^.]+$/, '')
        .replace(/^(?:intimacy|intimate|alternate|alternative|alt|default|normal|portrait)[_-]+/i, '')
        .replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
        .replace(/\b\p{L}/gu, letter => letter.toLocaleUpperCase());
}

function slug(value) {
    return String(value || '').normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
}

export class IcaImportPanel {
    constructor({ document = globalThis.document, container, importer, getScope, getCharacters, settingsRepository = null, onStatus = () => {}, onProgress = () => {}, onMasterImport = null } = {}) {
        if (!document || !container) throw new TypeError('ICA import panel requires a document and container');
        if (!importer || typeof importer.inspectZip !== 'function' || typeof importer.inspectPngCard !== 'function'
            || typeof importer.importStandaloneImage !== 'function') throw new TypeError('ICA import panel requires an asset package importer');
        this.document = document;
        this.container = container;
        this.importer = importer;
        this.getScope = getScope;
        this.getCharacters = getCharacters;
        this.settingsRepository = settingsRepository;
        this.onStatus = onStatus;
        this.onProgress = onProgress;
        this.onMasterImport = onMasterImport;
        this.listeners = [];
        this.savedListeners = [];
        this.objectUrls = new Set();
        this.savedObjectUrls = new Set();
        this.pending = null;
        this.root = null;
    }

    _listen(element, event, callback) {
        const guarded = (...args) => {
            try {
                const result = callback(...args);
                if (result && typeof result.then === 'function') {
                    result.catch(error => this._status('Portrait action failed: ' + String(error?.message || error)));
                }
            } catch (error) {
                this._status('Portrait action failed: ' + String(error?.message || error));
            }
        };
        element.addEventListener(event, guarded);
        this.listeners.push(() => element.removeEventListener(event, guarded));
    }

    _listenSaved(element, event, callback) {
        const guarded = (...args) => {
            try {
                const result = callback(...args);
                if (result && typeof result.then === 'function') {
                    result.catch(error => this._status('Portrait action failed: ' + String(error?.message || error)));
                }
            } catch (error) {
                this._status('Portrait action failed: ' + String(error?.message || error));
            }
        };
        element.addEventListener(event, guarded);
        this.savedListeners.push(() => element.removeEventListener(event, guarded));
    }

    _element(tag, text = '', className = '') {
        const element = this.document.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    mount() {
        if (this.root?.isConnected) return this.root;
        const root = this._element('section', '', 'nm-next-ica-import');
        root.append(this._element('h4', 'Character portraits'));
        root.append(this._element('p', 'Preview imported photos, assign them to story characters by name, and configure global or per-character display rules.'));
        const input = this._element('input');
        input.type = 'file';
        input.accept = '.png,.jpg,.jpeg,.webp,.gif,.zip,image/png,image/jpeg,image/webp,image/gif,application/zip';
        input.multiple = false;
        input.className = 'nm-next-file-input';
        input.setAttribute('aria-label', 'Choose PNG card, image or ZIP pack');
        input.hidden = true;
        root.append(input);
        const masterImportButton = this._element('button', 'Import package / backup');
        masterImportButton.type = 'button';
        masterImportButton.className = 'nm-next-ica-master-import';
        this._listen(masterImportButton, 'click', () => {
            try {
                const result = this.onMasterImport?.();
                if (result && typeof result.then === 'function') {
                    result.catch(error => this._status('Package import failed: ' + String(error?.message || error)));
                }
            } catch (error) {
                this._status('Package import failed: ' + String(error?.message || error));
            }
        });
        root.append(masterImportButton);
        const preview = this._element('div', '', 'nm-next-ica-import-preview');
        preview.setAttribute('aria-live', 'polite');
        root.append(preview);
        const importButton = this._element('button', 'Import selected photos');
        importButton.type = 'button';
        importButton.disabled = true;
        importButton.hidden = true;
        root.append(importButton);
        const status = this._element('p', '', 'nm-next-ica-import-status');
        status.setAttribute('role', 'status');
        root.append(status);
        const config = this._buildCharacterSettings();
        root.append(config);
        const saved = this._element('section', '', 'nm-next-ica-saved');
        saved.append(this._element('h4', 'Saved character portraits'));
        saved.append(this._element('p', 'Portraits already stored for this chat. Edit display rules or remove individual images here.'));
        const savedList = this._element('div', '', 'nm-next-ica-saved-list');
        saved.append(savedList);
        root.append(saved);
        this.savedListElement = savedList;
        this.container.appendChild(root);
        this.root = root;
        this.previewElement = preview;
        this.importButton = importButton;
        this.statusElement = status;
        this._listen(input, 'change', () => void this._inspect(input.files?.[0]).catch(error => this._status('Could not inspect file: ' + String(error?.message || error))));
        this._listen(importButton, 'click', () => void this._import().catch(error => this._status('Import failed: ' + String(error?.message || error))));
        this.ready = this.refreshSavedPortraits().catch(error => { this._status('Could not load saved portraits: ' + String(error?.message || error)); throw error; });
        return root;
    }

    _makeNameInput(value, label) {
        const input = this._element('input');
        input.type = 'text';
        input.value = value || '';
        input.placeholder = 'Enter character name';
        input.setAttribute('aria-label', label || 'Character name');
        input.autocomplete = 'off';
        return input;
    }

    _buildCharacterSettings() {
        const section = this._element('div', '', 'nm-next-ica-character-settings');
        section.append(this._element('h4', 'ICA display settings'));
        const globalRow = this._element('label', 'Global name matching');
        const globalMode = this._element('select');
        globalMode.setAttribute('aria-label', 'Global ICA name matching');
        for (const [value, label] of [['first-and-full', 'First name + full name'], ['first-only', 'First name only'], ['full', 'Full name only'], ['last-only', 'Last name only'], ['custom', 'Custom names / aliases only']]) {
            const option = this._element('option', label); option.value = value; globalMode.appendChild(option);
        }
        globalMode.value = this.settingsRepository?.get('ica.nameMatch') || 'first-and-full';
        globalRow.appendChild(globalMode);
        section.appendChild(globalRow);
        const name = this._makeNameInput('', 'Character name for individual ICA settings');
        const mode = this._element('select');
        mode.setAttribute('aria-label', 'Individual character name matching');
        for (const [value, label] of [['inherit', 'Use global setting'], ['first-and-full', 'First name + full name'], ['first-only', 'First name only'], ['full', 'Full name only'], ['last-only', 'Last name only'], ['custom', 'Custom names / aliases only']]) {
            const option = this._element('option', label); option.value = value; mode.appendChild(option);
        }
        const aliases = this._element('input');
        aliases.type = 'text'; aliases.placeholder = 'Custom names / aliases, comma separated';
        const variant = this._element('input');
        variant.type = 'text'; variant.placeholder = 'Default portrait variant (e.g. default, intimacy, alternate)';
        variant.setAttribute('aria-label', 'Default portrait variant for character');
        aliases.setAttribute('aria-label', 'Custom character names and aliases');
        const enabledLabel = this._element('label', 'ICA enabled for this character');
        const enabled = this._element('input'); enabled.type = 'checkbox'; enabled.checked = true;
        enabledLabel.prepend(enabled);
        const save = this._element('button', 'Save character settings'); save.type = 'button';
        const disable = this._element('button', 'Disable ICA for this character'); disable.type = 'button';
        const load = () => {
            const key = slug(name.value);
            const existing = this.settingsRepository?.get('ica.characters')?.[key] || {};
            mode.value = existing.nameMatch || 'inherit';
            aliases.value = Array.isArray(existing.customNames) ? existing.customNames.join(', ') : '';
            variant.value = String(existing.variantMode || 'default');
            enabled.checked = existing.enabled !== false;
        };
        this._listen(name, 'change', load);
        this._listen(save, 'click', () => this._saveCharacterSettings({ name: name.value, mode: mode.value, aliases: aliases.value, variant: variant.value, enabled: enabled.checked, globalMode: globalMode.value }));
        this._listen(disable, 'click', () => this._saveCharacterSettings({ name: name.value, mode: mode.value, aliases: aliases.value, variant: variant.value, enabled: false, globalMode: globalMode.value }));
        this._listen(globalMode, 'change', () => this._saveGlobalMode(globalMode.value));
        section.append(name, mode, aliases, variant, enabledLabel, save, disable);
        this.characterSettingsControls = { name, mode, aliases, variant, enabled, globalMode };
        return section;
    }

    async _saveGlobalMode(value) {
        if (!this.settingsRepository) return;
        await this.settingsRepository.update({ ica: { nameMatch: value } });
        this._status('Global ICA name matching saved.');
    }

    async _saveCharacterSettings({ name, mode, aliases, variant, enabled, globalMode }) {
        const cleanName = String(name || '').trim();
        if (!cleanName) { this._status('Enter a character name first.'); return; }
        const key = slug(cleanName);
        const current = this.settingsRepository?.get('ica.characters') || {};
        const customNames = String(aliases || '').split(/[,;\n]/).map(item => item.trim()).filter(Boolean);
        const next = {
            ...current,
            [key]: { ...(current[key] || {}), id: 'story:' + key, name: cleanName, enabled: enabled !== false,
                nameMatch: mode === 'inherit' ? '' : mode, customNames,
                variantMode: String(variant || 'default').trim() || 'default', avatarMode: 'mapped' },
        };
        await this.settingsRepository?.update({ ica: { nameMatch: globalMode, characters: next } });
        this._status((enabled === false ? 'ICA disabled for ' : 'ICA settings saved for ') + cleanName + '.');
    }

    async _inspect(file) {
        this._clearPreview();
        this.pending = null;
        this.importButton.disabled = true;
        if (!file) return;
        const scope = this.getScope?.();
        if (!scope) throw new Error('Open a chat before importing character photos');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const characters = this.getCharacters?.() || [];
        if (/\.zip$/i.test(file.name) || file.type === 'application/zip') {
            const entries = await this.importer.previewZip(bytes, characters);
            this.pending = { kind: 'zip', bytes, entries, scopeId: scope };
            this._renderZipPreview(entries, characters);
            this.importButton.disabled = entries.length === 0;
            this._status('Found ' + entries.length + ' image(s). Character names and variants were inferred where possible; review before importing.');
            return;
        }
        if (/\.png$/i.test(file.name) || file.type === 'image/png') {
            try {
                const card = await this.importer.inspectPngCard(bytes);
                this.pending = { kind: 'png', bytes, card, scopeId: scope, filename: file.name };
                this._renderSinglePreview(file, card.name, 'default');
                this._status('PNG character card detected. Confirm or edit the character name.');
                return;
            } catch (error) {
                if (!String(error?.message || '').includes('PNG')) throw error;
            }
        }
        this.pending = { kind: 'image', bytes, scopeId: scope, filename: file.name };
        this._renderSinglePreview(file, humanizeFilename(file.name), 'default');
        this._status('Image ready. Assign any story character by typing their name.');
    }

    _previewImage(data, mimeType = 'image/webp', urlSet = this.objectUrls) {
        const url = URL.createObjectURL(new Blob([data], { type: mimeType }));
        urlSet.add(url);
        const image = this._element('img', '', 'nm-next-ica-preview-image');
        image.src = url; image.alt = 'Portrait preview'; image.loading = 'lazy';
        return image;
    }

    async openMasterZipPreview({ bytes, entries, memorySummary = null, onImport } = {}) {
        this._clearPreview();
        this.pending = { kind: 'zip', bytes, entries, scopeId: this.getScope?.(), masterImport: onImport, canImportWithoutPortraits: Boolean(memorySummary) };
        this.importButton.textContent = 'Import package';
        this.importButton.hidden = true;
        this.packageImportButton = null;
        this.previewElement.append(this._element('h4', 'Package import preview'));
        if (memorySummary) {
            const summary = this._element('section', '', 'nm-next-master-memory-summary');
            summary.append(this._element('strong', 'Memory backup'));
            summary.append(this._element('p', memorySummary));
            this.previewElement.append(summary);
        } else {
            this.previewElement.append(this._element('p', 'No memory records detected. This archive contains character portrait assets only.'));
        }
        this._renderZipPreview(entries, this.getCharacters?.() || []);
        this.importButton.disabled = entries.length === 0 && !memorySummary;
        this._status('Review memory contents and selected character portraits, then import the package.');
        return this.pending;
    }

    _renderZipPreview(entries, characters) {
        this.previewElement.appendChild(this._element('strong', 'ZIP image preview'));
        this.pending.rows = [];
        const selectionActions = this._element('div', '', 'nm-next-ica-selection-actions');
        const selectAll = this._element('button', 'Select all');
        selectAll.type = 'button';
        const deselectAll = this._element('button', 'Deselect all');
        deselectAll.type = 'button';
        if (typeof this.pending?.masterImport === 'function') {
            const importPackage = this._element('button', 'Import selected package', 'nm-next-ica-import-selected-package');
            importPackage.type = 'button';
            importPackage.disabled = true;
            this.packageImportButton = importPackage;
            this._listen(importPackage, 'click', () => {
                importPackage.disabled = true;
                void this._import().catch(error => {
                    this._status('Import failed: ' + String(error?.message || error));
                    this._updateImportAvailability();
                });
            });
            selectionActions.append(importPackage);
        }
        selectionActions.append(selectAll, deselectAll);
        this.previewElement.appendChild(selectionActions);
        const setSelection = selected => {
            for (const item of this.pending?.rows || []) {
                item.selected = selected;
                item.include.checked = selected;
            }
            this._updateImportAvailability();
        };
        this._listen(selectAll, 'click', () => setSelection(true));
        this._listen(deselectAll, 'click', () => setSelection(false));
        for (const entry of entries) {
            const row = this._element('div', '', 'nm-next-ica-import-row');
            const mime = entry.name.toLowerCase().endsWith('.png') ? 'image/png'
                : entry.name.toLowerCase().endsWith('.gif') ? 'image/gif'
                    : entry.name.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/jpeg';
            const preview = this._previewImage(entry.data, mime);
            const details = this._element('div', '', 'nm-next-ica-file-details');
            const filename = this._element('strong', humanizeFilename(entry.name), 'nm-next-ica-file-title');
            const name = this._makeNameInput(entry.suggestedCharacterName || entry.inferredCharacterName, 'Character name for ' + humanizeFilename(entry.name));
            const identityWarning = entry.identityConflict
                ? this._element('small', 'Filename identifies ' + entry.inferredCharacterName
                    + ', but the manifest says ' + entry.manifestCharacterName
                    + '. The filename identity is used; verify before importing.', 'nm-next-ica-identity-warning')
                : null;
            const variant = this._element('input'); variant.type = 'text'; variant.value = entry.suggestedVariant || 'default';
            variant.placeholder = 'Portrait variant (default, intimacy, alternate…)'; variant.setAttribute('aria-label', 'Portrait variant');
            const includeLabel = this._element('label', 'Include');
            includeLabel.className = 'nm-next-ica-include-label';
            const include = this._element('input'); include.type = 'checkbox';
            include.className = 'nm-next-ica-include-checkbox';
            include.checked = entry.defaultIncluded !== false;
            includeLabel.prepend(include);
            const remove = this._element('button', 'Remove'); remove.type = 'button'; remove.className = 'nm-next-ica-remove-row';
            this._listen(remove, 'click', () => {
                row.remove();
                const item = this.pending?.rows?.find(candidate => candidate.entryName === entry.name);
                if (item) item.selected = false;
                this._updateImportAvailability();
            });
            details.append(filename, name);
            if (identityWarning) details.appendChild(identityWarning);
            details.append(variant, includeLabel, remove);
            row.append(preview, details);
            this.previewElement.appendChild(row);
            this.pending.rows.push({ entryName: entry.name, name, variant, include, selected: include.checked, suggestedCharacterId: entry.suggestedCharacterId, suggestedCharacterName: entry.suggestedCharacterName });
            this._listen(include, 'change', () => { const item = this.pending?.rows?.find(candidate => candidate.entryName === entry.name); if (item) item.selected = include.checked; this._updateImportAvailability(); });
        }
        this._updateImportAvailability();
    }

    _updateImportAvailability() {
        const canImport = Boolean(this.pending?.canImportWithoutPortraits || this.pending?.rows?.some(row => row.selected && row.name.value.trim()));
        if (this.importButton) this.importButton.disabled = !canImport;
        if (this.packageImportButton) this.packageImportButton.disabled = !canImport;
    }

    _renderSinglePreview(file, suggestedName, suggestedVariant) {
        const row = this._element('div', '', 'nm-next-ica-import-row');
        const preview = this._previewImage(this.pending.bytes, file.type || 'image/png');
        const details = this._element('div', '', 'nm-next-ica-file-details');
        details.append(this._element('strong', humanizeFilename(file.name), 'nm-next-ica-file-title'));
        const name = this._makeNameInput(suggestedName, 'Character name');
        const variant = this._element('input'); variant.type = 'text'; variant.value = suggestedVariant;
        variant.placeholder = 'Portrait variant'; variant.setAttribute('aria-label', 'Portrait variant');
        details.append(name, variant);
        row.append(preview, details);
        this.previewElement.appendChild(row);
        this.pending.name = name;
        this.pending.variant = variant;
    }

    async _import() {
        const pending = this.pending;
        if (!pending) return;
        const scope = this.getScope?.();
        if (!scope || scope !== pending.scopeId) throw new Error('Active chat changed; no images were imported');
        this.onProgress({
            state: 'running', operation: 'ICA portrait import', completed: 0, attempted: 0,
            total: 1, unit: 'steps', detail: 'Importing portrait assets…',
        });
        try {
            const characters = this.getCharacters?.() || [];
            let result;
            if (pending.kind === 'zip') {
                const assignments = pending.rows.map(row => ({
                    entryName: row.entryName,
                    characterId: row.name.value.trim().toLocaleLowerCase() === String(row.suggestedCharacterName || '').trim().toLocaleLowerCase() ? (row.suggestedCharacterId || '') : '',
                    characterName: row.name.value.trim(),
                    variant: row.variant.value.trim() || 'default',
                })).filter((item, index) => pending.rows[index]?.selected && item.characterName);
                if (typeof pending.masterImport === 'function') {
                    result = await pending.masterImport(assignments);
                    this._status(result.summary || 'Package import completed.');
                } else {
                    result = await this.importer.importZip(scope, pending.bytes, assignments, characters);
                    this._status('Imported ' + result.imported + ' photo(s); ' + result.results.filter(item => item.status !== 'imported').length + ' skipped or rejected.');
                }
            } else if (pending.kind === 'png') {
                const character = pending.name.value.trim();
                if (!character) throw new Error('Enter a character name for this card');
                result = await this.importer.importPngCard(scope, pending.bytes, null, characters, character);
                if (result.status !== 'imported') throw new Error('Could not import PNG card: ' + result.status);
                this._status('Imported portrait for ' + character + '.');
            } else {
                const character = pending.name.value.trim();
                if (!character) throw new Error('Enter a character name for this image');
                result = await this.importer.importStandaloneImage(scope, pending.bytes, null, characters, pending.variant.value || 'default', pending.filename, character);
                this._status('Imported portrait for ' + character + '.');
            }
            this.onStatus(result);
            this.importButton.disabled = true;
            this.importButton.hidden = true;
            if (this.packageImportButton) this.packageImportButton.disabled = true;
            this.importButton.textContent = 'Import selected photos';
            this.pending = null;
            await this.refreshSavedPortraits();
            this.onProgress({
                state: 'completed', operation: 'ICA portrait import', completed: 1, attempted: 1,
                total: 1, unit: 'steps', detail: 'Portrait import completed.',
            });
            return result;
        } catch (error) {
            this.onProgress({
                state: 'failed', operation: 'ICA portrait import', completed: 0, attempted: 1,
                total: 1, failed: 1, unit: 'steps', detail: 'Portrait import failed: ' + String(error?.message || error),
            });
            throw error;
        }
    }

    _clearPreview() {
        this.previewElement?.replaceChildren();
        this.packageImportButton = null;
        for (const url of this.objectUrls) URL.revokeObjectURL(url);
        this.objectUrls.clear();
    }


    async refreshSavedPortraits() {
        if (!this.savedListElement) return [];
        const scope = this.getScope?.();
        for (const remove of this.savedListeners.splice(0)) { try { remove(); } catch { /* refresh cleanup */ } }
        this.savedListElement.replaceChildren();
        for (const url of this.savedObjectUrls) URL.revokeObjectURL(url);
        this.savedObjectUrls.clear();
        if (!scope) {
            this.savedListElement.append(this._element('p', 'Open a chat to view its saved portraits.', 'nm-next-ica-saved-empty'));
            return [];
        }
        const assetStore = this.importer?.avatarRegistry?.assetStore;
        if (!assetStore || typeof assetStore.listAssets !== 'function') {
            this.savedListElement.append(this._element('p', 'Portrait storage is unavailable.', 'nm-next-ica-saved-empty'));
            return [];
        }
        const assets = (await assetStore.listAssets(scope))
            .filter(asset => ['avatar', 'ica-image'].includes(asset?.kind) && asset.data);
        const groups = new Map();
        for (const asset of assets) {
            const key = String(asset.characterId || slug(asset.characterName));
            if (!groups.has(key)) groups.set(key, { id: asset.characterId, name: asset.characterName || 'Unnamed character', assets: [] });
            groups.get(key).assets.push(asset);
        }
        if (!groups.size) {
            this.savedListElement.append(this._element('p', 'No saved character portraits in this chat yet.', 'nm-next-ica-saved-empty'));
            return assets;
        }
        for (const character of groups.values()) {
            const card = this._element('article', '', 'nm-next-ica-saved-character');
            const heading = this._element('strong', character.name, 'nm-next-ica-saved-name');
            card.append(heading);
            const settings = this.settingsRepository?.get('ica.characters') || {};
            const characterSettings = settings[slug(character.name)] || {};
            const enabledLabel = this._element('label', 'ICA enabled');
            const enabled = this._element('input');
            enabled.type = 'checkbox'; enabled.checked = characterSettings.enabled !== false;
            enabledLabel.prepend(enabled);
            this._listenSaved(enabled, 'change', async () => {
                const current = this.settingsRepository?.get('ica.characters') || {};
                await this.settingsRepository?.update({ ica: { characters: {
                    ...current,
                    [slug(character.name)]: { ...(current[slug(character.name)] || {}), id: character.id || ('story:' + slug(character.name)), name: character.name, enabled: enabled.checked, avatarMode: 'mapped' },
                } } });
                this._status('ICA ' + (enabled.checked ? 'enabled' : 'disabled') + ' for ' + character.name + '.');
            });
            card.append(enabledLabel);
            const variants = this._element('div', '', 'nm-next-ica-saved-variants');
            for (const asset of character.assets) {
                const variantRow = this._element('div', '', 'nm-next-ica-saved-variant');
                const mime = asset.mimeType || 'image/webp';
                if (asset.data) variantRow.append(this._previewImage(asset.data, mime, this.savedObjectUrls));
                const detail = this._element('span', String(asset.variant || 'default').replace(/^mapped:/, '') + (asset.filename ? ' · ' + asset.filename.split('/').pop() : ''));
                variantRow.append(detail);
                const remove = this._element('button', 'Delete'); remove.type = 'button';
                this._listenSaved(remove, 'click', async () => {
                    const confirmed = typeof globalThis.confirm !== 'function' || globalThis.confirm('Delete the ' + (asset.variant || 'default') + ' portrait for ' + character.name + '?');
                    if (!confirmed) return;
                    await assetStore.deleteAsset(scope, asset.assetId);
                    this._status('Deleted portrait for ' + character.name + '.');
                    await this.refreshSavedPortraits();
                });
                variantRow.append(remove);
                variants.append(variantRow);
            }
            card.append(variants);
            const edit = this._element('button', 'Edit display settings'); edit.type = 'button';
            this._listenSaved(edit, 'click', () => {
                const controls = this.characterSettingsControls;
                controls.name.value = character.name;
                controls.name.dispatchEvent(new this.document.defaultView.Event('change'));
                controls.name.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                controls.mode.value = characterSettings.nameMatch || 'inherit';
                controls.aliases.value = Array.isArray(characterSettings.customNames) ? characterSettings.customNames.join(', ') : '';
                controls.variant.value = characterSettings.variantMode || 'default';
                controls.enabled.checked = characterSettings.enabled !== false;
            });
            card.append(edit);
            this.savedListElement.append(card);
        }
        return assets;
    }

    _status(message) { if (this.statusElement) this.statusElement.textContent = String(message); }

    unmount() {
        for (const remove of this.listeners.splice(0)) { try { remove(); } catch { /* cleanup */ } }
        for (const remove of this.savedListeners.splice(0)) { try { remove(); } catch { /* cleanup */ } }
        this._clearPreview();
        for (const url of this.savedObjectUrls) URL.revokeObjectURL(url);
        this.savedObjectUrls.clear();
        this.root?.remove();
        this.root = null;
        this.pending = null;
    }
}
