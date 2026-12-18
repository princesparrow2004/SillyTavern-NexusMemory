function textNode(document, tag, text, className = '') {
    const node = document.createElement(tag);
    node.textContent = String(text ?? '');
    if (className) node.className = className;
    return node;
}

function normalize(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase();
}

function recordText(record) {
    return typeof record.content === 'string' ? record.content : JSON.stringify(record.content ?? {}, null, 2);
}

export class MemoryDashboard {
    constructor({
        document = globalThis.document,
        container,
        store,
        getScope,
        getSettings = () => ({}),
        identityResolver = null,
        onStatus = () => {},
        onStats = () => {},
    } = {}) {
        if (!document || !container || !store || typeof store.loadDocument !== 'function') {
            throw new TypeError('MemoryDashboard requires document, container and memory store');
        }
        this.document = document;
        this.container = container;
        this.store = store;
        this.getScope = getScope;
        this.getSettings = getSettings;
        this.identityResolver = identityResolver;
        this.onStatus = onStatus;
        this.onStats = onStats;
        this.listeners = [];
        this.renderListeners = [];
        this.currentDocument = null;
        this.filter = '';
        this.typeFilter = 'all';
        this.page = 0;
        this.root = null;
    }

    mount() {
        if (this.root?.isConnected) return this.root;
        const root = this.document.createElement('section');
        root.className = 'nm-next-dashboard';
        const header = textNode(this.document, 'h3', 'Memory Library', 'nm-next-dashboard-title');
        const summary = textNode(this.document, 'p', 'Browse and protect story memory without touching the chat transcript.', 'nm-next-dashboard-intro');
        const health = textNode(this.document, 'div', 'Loading memory…', 'nm-next-dashboard-health');
        const controls = this.document.createElement('div');
        controls.className = 'nm-next-dashboard-controls';
        const search = this.document.createElement('input');
        search.type = 'search';
        search.placeholder = 'Search memory…';
        search.setAttribute('aria-label', 'Search memory records');
        const type = this.document.createElement('select');
        type.setAttribute('aria-label', 'Filter by memory category');
        for (const value of ['all', 'entity', 'fact', 'event', 'relationship', 'wkw', 'tiered', 'knowledge_claim', 'state', 'rule', 'recap', 'chapter']) {
            const labels = { all: 'All memories', wkw: 'WKW entries', tiered: 'Tiered entries' };
            const option = textNode(this.document, 'option', labels[value] || value.replace(/_/g, ' '));
            option.value = value;
            type.appendChild(option);
        }
        controls.append(search, type);
        const list = this.document.createElement('div');
        list.className = 'nm-next-dashboard-list';
        const pagination = this.document.createElement('div');
        pagination.className = 'nm-next-dashboard-pagination';
        const previous = textNode(this.document, 'button', 'Previous');
        const pageLabel = textNode(this.document, 'span', 'Page 1');
        const next = textNode(this.document, 'button', 'Next');
        previous.type = next.type = 'button';
        pagination.append(previous, pageLabel, next);
        root.append(header, summary, health, controls, list, pagination);
        this.container.appendChild(root);
        this.root = root;
        this.healthElement = health;
        this.listElement = list;
        this.pageLabel = pageLabel;
        this.previousButton = previous;
        this.nextButton = next;
        const onSearch = () => { this.filter = search.value; this.page = 0; this.render(); };
        const onType = () => { this.typeFilter = type.value; this.page = 0; this.render(); };
        const onPrevious = () => { this.page = Math.max(0, this.page - 1); this.render(); };
        const onNext = () => { this.page += 1; this.render(); };
        search.addEventListener('input', onSearch);
        type.addEventListener('change', onType);
        previous.addEventListener('click', onPrevious);
        next.addEventListener('click', onNext);
        this.listeners.push(() => search.removeEventListener('input', onSearch));
        this.listeners.push(() => type.removeEventListener('change', onType));
        this.listeners.push(() => previous.removeEventListener('click', onPrevious));
        this.listeners.push(() => next.removeEventListener('click', onNext));
        void this.refresh();
        return root;
    }

    async refresh() {
        const scopeId = this.getScope?.();
        if (!scopeId) {
            this.currentDocument = null;
            this.healthElement.textContent = 'Open a chat to view its memory.';
            this.listElement.replaceChildren();
            return null;
        }
        this.currentDocument = await this.store.loadDocument(scopeId);
        this.render();
        return this.currentDocument;
    }

    _visibleRecords() {
        const records = Array.isArray(this.currentDocument?.records) ? this.currentDocument.records : [];
        const query = normalize(this.filter);
        return records.filter(record => {
            if (this.typeFilter === 'wkw' && record.type !== 'knowledge_claim') return false;
            if (this.typeFilter === 'tiered' && !(record.tier || record.metadata?.tier)) return false;
            if (!['all', 'wkw', 'tiered'].includes(this.typeFilter) && record.type !== this.typeFilter) return false;
            if (!query) return true;
            return normalize([record.title, recordText(record), ...(record.tags || [])].join(' ')).includes(query);
        }).sort((a, b) => Number(b.protection?.pinned) - Number(a.protection?.pinned)
            || Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    }

    render() {
        if (!this.root) return;
        const records = Array.isArray(this.currentDocument?.records) ? this.currentDocument.records : [];
        const active = records.filter(record => record.lifecycle === 'active').length;
        const pinned = records.filter(record => record.protection?.pinned).length;
        const conflicts = Array.isArray(this.currentDocument?.metadata?.conflicts)
            ? this.currentDocument.metadata.conflicts.length : 0;
        this.healthElement.textContent = records.length + ' records · ' + active + ' active · ' + pinned
            + ' pinned · ' + conflicts + ' conflicts';
        this.onStats({ records: records.length, active, pinned, conflicts });
        for (const remove of this.renderListeners.splice(0)) {
            try { remove(); } catch { /* detach old record actions */ }
        }
        const visible = this._visibleRecords();
        const pageSize = Math.max(5, Math.min(200, Number(this.getSettings().ui?.pageSize) || 50));
        const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
        this.page = Math.min(this.page, pageCount - 1);
        const pageRecords = visible.slice(this.page * pageSize, (this.page + 1) * pageSize);
        this.listElement.replaceChildren();
        this._renderIdentityHistory();
        if (!pageRecords.length) {
            this.listElement.appendChild(textNode(this.document, 'p', 'No matching memory records.', 'nm-next-dashboard-empty'));
        }
        for (const record of pageRecords) this.listElement.appendChild(this._recordCard(record));
        this.pageLabel.textContent = 'Page ' + (this.page + 1) + ' of ' + pageCount + ' · ' + visible.length + ' shown';
        this.previousButton.disabled = this.page <= 0;
        this.nextButton.disabled = this.page >= pageCount - 1;
    }

    _recordCard(record) {
        const card = this.document.createElement('details');
        card.className = 'nm-next-dashboard-record';
        const summary = this.document.createElement('summary');
        summary.className = 'nm-next-dashboard-record-summary';
        const heading = this.document.createElement('div');
        heading.className = 'nm-next-dashboard-record-heading';
        const title = textNode(this.document, 'strong', record.title || record.id);
        const type = textNode(this.document, 'span', record.type.replace(/_/g, ' '), 'nm-next-dashboard-type');
        heading.append(title, type);
        const tier = record.tier || record.metadata?.tier;
        if (tier) heading.appendChild(textNode(this.document, 'span', 'Tier: ' + tier, 'nm-next-dashboard-tag'));
        if (record.type === 'knowledge_claim') heading.appendChild(textNode(this.document, 'span', 'WKW', 'nm-next-dashboard-tag'));
        if (record.protection?.pinned) heading.appendChild(textNode(this.document, 'span', 'Pinned', 'nm-next-dashboard-tag'));
        if (record.lifecycle !== 'active') heading.appendChild(textNode(this.document, 'span', record.lifecycle, 'nm-next-dashboard-tag'));
        const content = textNode(this.document, 'p', recordText(record), 'nm-next-dashboard-content');
        const evidence = textNode(this.document, 'small',
            'Evidence: ' + (record.sourceEvidence || []).map(item => item.messageId).filter(Boolean).join(', '),
            'nm-next-dashboard-evidence');
        const actions = this.document.createElement('div');
        actions.className = 'nm-next-dashboard-actions';
        const inspect = textNode(this.document, 'button', 'Inspect');
        const edit = textNode(this.document, 'button', 'Edit');
        const pin = textNode(this.document, 'button', record.protection?.pinned ? 'Unpin' : 'Pin');
        const archive = textNode(this.document, 'button', record.lifecycle === 'active' ? 'Archive' : 'Restore');
        for (const button of [inspect, edit, pin, archive]) button.type = 'button';
        const onInspect = () => {
            const detail = this.document.createElement('pre');
            detail.className = 'nm-next-dashboard-detail';
            detail.textContent = JSON.stringify({
                id: record.id,
                confidence: record.confidence,
                knowledge: record.knowledge,
                temporalValidity: record.temporalValidity,
                sourceEvidence: record.sourceEvidence,
                metadata: record.metadata,
                protection: record.protection,
            }, null, 2);
            card.querySelector('.nm-next-dashboard-detail')?.remove();
            card.appendChild(detail);
        };
        const onEdit = () => this._editRecord(record, card);
        const onPin = () => this._mutate(record.id, draft => {
            const item = draft.records.find(entry => entry.id === record.id);
            item.protection.pinned = !item.protection.pinned;
            item.updatedAt = Date.now();
            item.revision += 1;
        });
        const onArchive = () => this._mutate(record.id, draft => {
            const item = draft.records.find(entry => entry.id === record.id);
            item.lifecycle = item.lifecycle === 'active' ? 'archived' : 'active';
            item.updatedAt = Date.now();
            item.revision += 1;
        });
        inspect.addEventListener('click', onInspect);
        edit.addEventListener('click', onEdit);
        pin.addEventListener('click', onPin);
        archive.addEventListener('click', onArchive);
        this.renderListeners.push(() => inspect.removeEventListener('click', onInspect));
        this.renderListeners.push(() => edit.removeEventListener('click', onEdit));
        this.renderListeners.push(() => pin.removeEventListener('click', onPin));
        this.renderListeners.push(() => archive.removeEventListener('click', onArchive));
        actions.append(inspect, edit, pin, archive);
        if (record.type === 'entity' && this.identityResolver) {
            const matches = textNode(this.document, 'button', 'Find identity matches');
            matches.type = 'button';
            const onMatches = () => void this._showIdentityMatches(record, card);
            matches.addEventListener('click', onMatches);
            this.renderListeners.push(() => matches.removeEventListener('click', onMatches));
            actions.appendChild(matches);
        }
        summary.appendChild(heading);
        card.append(summary, content, evidence, actions);
        return card;
    }

    _editRecord(record, card) {
        card.querySelector('.nm-next-dashboard-editor')?.remove();
        const editor = this.document.createElement('div');
        editor.className = 'nm-next-dashboard-editor';
        const title = this.document.createElement('input');
        title.value = record.title || '';
        title.setAttribute('aria-label', 'Memory record title');
        const tier = this.document.createElement('input');
        tier.value = String(record.tier || record.metadata?.tier || '');
        tier.placeholder = 'Tier (optional)';
        tier.setAttribute('aria-label', 'Memory tier');
        const content = this.document.createElement('textarea');
        content.value = recordText(record);
        content.rows = 4;
        content.setAttribute('aria-label', 'Memory record content');
        const save = textNode(this.document, 'button', 'Save edit');
        const cancel = textNode(this.document, 'button', 'Cancel');
        save.type = cancel.type = 'button';
        const onSave = () => void this._mutate(record.id, draft => {
            const item = draft.records.find(entry => entry.id === record.id);
            item.title = title.value.trim().slice(0, 500);
            item.content = content.value;
            if (tier.value.trim()) {
                if (Object.hasOwn(item, 'tier')) item.tier = tier.value.trim();
                else item.metadata = { ...(item.metadata || {}), tier: tier.value.trim() };
            }
            item.protection.manual = true;
            item.updatedAt = Date.now();
            item.revision += 1;
        });
        const onCancel = () => editor.remove();
        save.addEventListener('click', onSave);
        cancel.addEventListener('click', onCancel);
        this.renderListeners.push(() => save.removeEventListener('click', onSave));
        this.renderListeners.push(() => cancel.removeEventListener('click', onCancel));
        editor.append(title, tier, content, save, cancel);
        card.appendChild(editor);
    }

    async _showIdentityMatches(record, card) {
        card.querySelector('.nm-next-dashboard-identity-matches')?.remove();
        const panel = this.document.createElement('div');
        panel.className = 'nm-next-dashboard-identity-matches';
        const matches = this.identityResolver.suggest(this.currentDocument, record.id, {
            threshold: this.getSettings().reconciliation?.duplicateThreshold ?? 0.35,
        });
        panel.appendChild(textNode(this.document, 'strong', 'Possible matches (review before merging)'));
        if (!matches.length) panel.appendChild(textNode(this.document, 'p', 'No likely matches found.'));
        for (const match of matches) {
            const row = this.document.createElement('div');
            row.className = 'nm-next-dashboard-identity-row';
            const description = textNode(this.document, 'span', match.title + ' · ' + Math.round(match.score * 100) + '% match');
            const merge = textNode(this.document, 'button', 'Merge into ' + record.title);
            merge.type = 'button';
            const onMerge = () => void this._mergeEntity(record.id, match.entityId);
            merge.addEventListener('click', onMerge);
            this.renderListeners.push(() => merge.removeEventListener('click', onMerge));
            row.append(description, merge);
            panel.appendChild(row);
        }
        card.appendChild(panel);
    }

    async _mergeEntity(canonicalId, duplicateId) {
        const scopeId = this.getScope?.();
        if (!scopeId || scopeId !== this.currentDocument?.scope?.id) throw new Error('Active chat changed; no entity was merged');
        if (typeof globalThis.confirm !== 'function'
            || !globalThis.confirm('Merge entity ' + duplicateId + ' into ' + canonicalId + '? This can be undone from the merge history.')) return;
        const latest = await this.store.loadDocument(scopeId);
        const result = this.identityResolver.merge(latest, canonicalId, duplicateId, { confirmed: true });
        await this.store.saveDocument(scopeId, result.document, { revision: result.document.revision, snapshot: true });
        this.onStatus({ action: 'entity-merged', canonicalId, duplicateId });
        await this.refresh();
    }

    async _undoIdentityMerge(historyId) {
        const scopeId = this.getScope?.();
        if (!scopeId || scopeId !== this.currentDocument?.scope?.id) throw new Error('Active chat changed; no entity merge was undone');
        if (typeof globalThis.confirm !== 'function' || !globalThis.confirm('Undo this entity merge?')) return;
        const latest = await this.store.loadDocument(scopeId);
        const restored = this.identityResolver.undoMerge(latest, historyId);
        await this.store.saveDocument(scopeId, restored, { revision: restored.revision, snapshot: true });
        this.onStatus({ action: 'entity-merge-undone', historyId });
        await this.refresh();
    }

    _renderIdentityHistory() {
        this.root?.querySelector('.nm-next-dashboard-identity-history')?.remove();
        if (!this.identityResolver) return;
        const history = Array.isArray(this.currentDocument?.metadata?.identityMerges)
            ? this.currentDocument.metadata.identityMerges : [];
        if (!history.length) return;
        const section = this.document.createElement('div');
        section.className = 'nm-next-dashboard-identity-history';
        section.appendChild(textNode(this.document, 'strong', 'Recent entity merges'));
        for (const item of history) {
            const row = this.document.createElement('div');
            row.className = 'nm-next-dashboard-identity-row';
            const label = textNode(this.document, 'span', item.duplicateId + ' → ' + item.canonicalId);
            const undo = textNode(this.document, 'button', 'Undo');
            undo.type = 'button';
            const onUndo = () => void this._undoIdentityMerge(item.id);
            undo.addEventListener('click', onUndo);
            this.renderListeners.push(() => undo.removeEventListener('click', onUndo));
            row.append(label, undo);
            section.appendChild(row);
        }
        this.listElement.before(section);
    }

    async _mutate(recordId, change) {
        const scopeId = this.getScope?.();
        if (!scopeId || scopeId !== this.currentDocument?.scope?.id) throw new Error('Active chat changed; no memory was changed');
        const latest = await this.store.loadDocument(scopeId);
        if (!latest) return;
        change(latest);
        latest.revision += 1;
        latest.updatedAt = Date.now();
        await this.store.saveDocument(scopeId, latest, { revision: latest.revision, snapshot: true });
        this.onStatus({ action: 'record-updated', recordId });
        await this.refresh();
    }

    unmount() {
        for (const remove of this.renderListeners.splice(0)) {
            try { remove(); } catch { /* cleanup */ }
        }
        for (const remove of this.listeners.splice(0)) {
            try { remove(); } catch { /* cleanup */ }
        }
        this.root?.remove();
        this.root = null;
        this.currentDocument = null;
    }
}
