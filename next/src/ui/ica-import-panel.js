export class IcaImportPanel {
    constructor({ document = globalThis.document, container, importer, getScope, getCharacters, onStatus = () => {} } = {}) {
        if (!document || !container) throw new TypeError('ICA import panel requires a document and container');
        if (!importer || typeof importer.inspectZip !== 'function' || typeof importer.inspectPngCard !== 'function'
            || typeof importer.importStandaloneImage !== 'function') {
            throw new TypeError('ICA import panel requires an asset package importer');
        }
        this.document = document;
        this.container = container;
        this.importer = importer;
        this.getScope = getScope;
        this.getCharacters = getCharacters;
        this.onStatus = onStatus;
        this.listeners = [];
        this.pending = null;
        this.root = null;
    }

    mount() {
        if (this.root?.isConnected) return this.root;
        const root = this.document.createElement('section');
        root.className = 'nm-next-ica-import';
        const heading = this.document.createElement('h4');
        heading.textContent = 'Character photo import';
        const description = this.document.createElement('p');
        description.textContent = 'Import PNG character cards or ZIP image packs. Review character matches before saving images locally to this chat.';
        const input = this.document.createElement('input');
        input.type = 'file';
        input.accept = '.png,.jpg,.jpeg,.webp,.gif,.zip,image/png,image/jpeg,image/webp,image/gif,application/zip';
        input.multiple = false;
        input.setAttribute('aria-label', 'Choose a PNG character card or ZIP image pack');
        input.className = 'nm-next-file-input';
        input.title = 'Choose PNG, JPG, WebP, GIF or ZIP';
        const preview = this.document.createElement('div');
        preview.className = 'nm-next-ica-import-preview';
        preview.setAttribute('aria-live', 'polite');
        const importButton = this.document.createElement('button');
        importButton.type = 'button';
        importButton.textContent = 'Import selected photos';
        importButton.disabled = true;
        const status = this.document.createElement('p');
        status.className = 'nm-next-ica-import-status';
        status.setAttribute('role', 'status');
        root.append(heading, description, input, preview, importButton, status);
        this.container.appendChild(root);
        this.root = root;
        this.previewElement = preview;
        this.statusElement = status;
        this.importButton = importButton;

        const onFile = () => void this._inspect(input.files?.[0]).catch(error => this._status('Could not inspect file: ' + String(error?.message || error)));
        const onImport = () => void this._import().catch(error => this._status('Import failed: ' + String(error?.message || error)));
        input.addEventListener('change', onFile);
        importButton.addEventListener('click', onImport);
        this.listeners.push(() => input.removeEventListener('change', onFile));
        this.listeners.push(() => importButton.removeEventListener('click', onImport));
        return root;
    }

    async _inspect(file) {
        this.pending = null;
        this.previewElement.replaceChildren();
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
            this.importButton.disabled = !entries.some(entry => entry.suggestedCharacterId || entry.ambiguous || entry.unmatched);
            this._status('Reviewed ' + entries.length + ' supported image file(s). Choose a character for each image.');
            return;
        }
        let card = null;
        if (/\.png$/i.test(file.name) || file.type === 'image/png') {
            try { card = await this.importer.inspectPngCard(bytes); }
            catch (error) {
                if (String(error?.message || '').includes('PNG')) this._status('No readable character-card metadata; treating this as a normal image.');
                else throw error;
            }
        }
        if (card) {
            const matches = characters.filter(character => String(character.name || '').normalize('NFKC').toLocaleLowerCase()
                === card.name.normalize('NFKC').toLocaleLowerCase());
            this.pending = { kind: 'png', bytes, card, matches, scopeId: scope, filename: file.name };
            this._renderPngPreview(card, matches, characters);
            this.importButton.disabled = characters.length === 0;
            this._status('PNG card detected: ' + card.name + '. Confirm its character assignment.');
        } else {
            const stem = String(file.name || '').replace(/\.[^.]+$/, '');
            const matches = characters.filter(character => String(character.name || '').normalize('NFKC').toLocaleLowerCase()
                === stem.normalize('NFKC').toLocaleLowerCase());
            this.pending = { kind: 'image', bytes, matches, scopeId: scope, filename: file.name };
            this._renderImagePreview(file.name, matches, characters);
            this.importButton.disabled = characters.length === 0;
            this._status('Image ready. Choose a character and portrait slot.');
        }
    }

    _renderZipPreview(entries, characters) {
        const heading = this.document.createElement('strong');
        heading.textContent = 'ZIP image preview';
        this.previewElement.appendChild(heading);
        this.pending.rows = [];
        for (const entry of entries) {
            const row = this.document.createElement('label');
            row.className = 'nm-next-ica-import-row';
            const filename = this.document.createElement('span');
            filename.textContent = entry.name + ' (' + entry.size + ' bytes)';
            const select = this._characterSelect(characters, entry.suggestedCharacterId);
            row.append(filename, select);
            this.previewElement.appendChild(row);
            this.pending.rows.push({ entryName: entry.name, select });
        }
    }

    _renderImagePreview(filename, matches, characters) {
        const heading = this.document.createElement('strong');
        heading.textContent = 'Image: ' + filename;
        const row = this.document.createElement('label');
        row.className = 'nm-next-ica-import-row';
        const caption = this.document.createElement('span');
        caption.textContent = 'Assign image to';
        const select = this._characterSelect(characters, matches.length === 1 ? String(matches[0].id) : '');
        row.append(caption, select);
        const variant = this._variantSelect();
        this.previewElement.append(heading, row, variant);
        this.pending.select = select;
        this.pending.variant = variant;
    }

    _variantSelect() {
        const select = this.document.createElement('select');
        select.setAttribute('aria-label', 'Portrait slot');
        for (const [value, label] of [['default', 'Default portrait'], ['alternate', 'Alternate portrait']]) {
            const option = this.document.createElement('option');
            option.value = value;
            option.textContent = label;
            select.appendChild(option);
        }
        return select;
    }

    _renderPngPreview(card, matches, characters) {
        const heading = this.document.createElement('strong');
        heading.textContent = 'PNG card: ' + card.name;
        const select = this._characterSelect(characters, matches.length === 1 ? String(matches[0].id) : '');
        const row = this.document.createElement('label');
        row.className = 'nm-next-ica-import-row';
        const caption = this.document.createElement('span');
        caption.textContent = 'Assign portrait to';
        row.append(caption, select);
        this.previewElement.append(heading, row);
        this.pending.select = select;
    }

    _characterSelect(characters, selectedId = '') {
        const select = this.document.createElement('select');
        select.setAttribute('aria-label', 'Assign image to character');
        const empty = this.document.createElement('option');
        empty.value = '';
        empty.textContent = 'Choose character…';
        select.appendChild(empty);
        for (const character of characters) {
            const option = this.document.createElement('option');
            option.value = String(character.id);
            option.textContent = String(character.name);
            select.appendChild(option);
        }
        select.value = selectedId || '';
        return select;
    }

    async _import() {
        const pending = this.pending;
        if (!pending) return;
        const scope = this.getScope?.();
        if (!scope || scope !== pending.scopeId) throw new Error('Active chat changed; no images were imported');
        const characters = this.getCharacters?.() || [];
        let result;
        if (pending.kind === 'image') {
            const result = await this.importer.importStandaloneImage(scope, pending.bytes, pending.select.value,
                characters, pending.variant.value, pending.filename);
            this._status('Imported ' + pending.filename + ' as ' + pending.variant.value + ' portrait.');
            this.onStatus(result);
            this.importButton.disabled = true;
            this.pending = null;
            return result;
        }
        if (pending.kind === 'png') {
            const characterId = pending.select.value;
            if (!characterId) throw new Error('Select a character for the PNG card');
            result = await this.importer.importPngCard(scope, pending.bytes, characterId, characters);
            if (result.status !== 'imported') throw new Error('PNG card could not be assigned: ' + result.status);
            this._status('Imported portrait for ' + result.cardName + '.');
        } else {
            const assignments = pending.rows.map(row => ({ entryName: row.entryName, characterId: row.select.value })).filter(item => item.characterId);
            result = await this.importer.importZip(scope, pending.bytes, assignments, characters);
            this._status('Imported ' + result.imported + ' photo(s); ' + result.results.filter(item => item.status !== 'imported').length + ' skipped or rejected.');
        }
        this.onStatus(result);
        this.importButton.disabled = true;
        this.pending = null;
        return result;
    }

    _status(message) {
        if (this.statusElement) this.statusElement.textContent = String(message);
    }

    unmount() {
        for (const remove of this.listeners.splice(0)) {
            try { remove(); } catch { /* cleanup */ }
        }
        this.root?.remove();
        this.root = null;
        this.pending = null;
    }
}
