import {
    LIFECYCLE_STATES,
    LIFECYCLE_TRANSITIONS,
    PROTECTION_LEVELS,
    RECORD_TYPE_LABELS,
    RECORD_TYPES,
} from '../domain/canonical/constants.js';
import { isPlainObject } from '../core/validation.js';
import {
    EDITOR_RECORD_TYPES,
    EDITOR_TYPE_LABELS,
    getEditorFields,
    renderEditorTypeOptions,
    renderRecordEditorFields,
} from './editors.js';
import {
    escapeHtml,
    formatDate,
    formatValue,
    matchesSearch,
    recordText,
    recordTitle,
    safeJson,
    truncate,
} from './utils.js';

export const VIEW_LABELS = Object.freeze({
    rolling_recaps: 'Rolling Recaps',
    chapter_archives: 'Chapter Archives',
    dynamic_wiki: 'Dynamic Wiki',
    character_states: 'Character States',
    secrets: 'Secrets',
    pinned_canon: 'Pinned Canon',
});

export const NAV_ITEMS = Object.freeze([
    { id: 'dashboard', label: 'Overview' },
    { id: 'records', label: 'Records' },
    { id: 'wkw', label: 'WKW' },
    { id: 'ica', label: 'ICA' },
    { id: 'settings', label: 'Settings' },
]);

export const SETTINGS_SECTIONS = Object.freeze([
    {
        title: 'General',
        fields: [
            { path: 'enabled', label: 'Enable Nexus Memory v2', type: 'boolean' },
            { path: 'debugLogging', label: 'Debug logging', type: 'boolean' },
        ],
    },
    {
        title: 'Storage',
        fields: [
            { path: 'storage.maxSnapshots', label: 'Max snapshots', type: 'number', min: 1, max: 100 },
            { path: 'storage.autoSnapshotEvery', label: 'Auto snapshot every N saves', type: 'number', min: 0, max: 1000 },
        ],
    },
    {
        title: 'UI',
        fields: [
            { path: 'ui.autoMount', label: 'Auto-mount UI', type: 'boolean' },
            { path: 'ui.templateName', label: 'Template name', type: 'text' },
            { path: 'ui.targetSelector', label: 'Mount target selector', type: 'text' },
            { path: 'ui.rootId', label: 'Root element id', type: 'text' },
        ],
    },
    {
        title: 'Prompt placement',
        fields: [
            { path: 'prompt.defaultPlacement', label: 'Default placement', type: 'number' },
            { path: 'prompt.defaultDepth', label: 'Default depth', type: 'number', min: 0 },
            { path: 'prompt.defaultRole', label: 'Default role', type: 'number' },
            { path: 'prompt.staticPlacement', label: 'Static placement', type: 'number' },
            { path: 'prompt.staticDepth', label: 'Static depth', type: 'number', min: 0 },
            { path: 'prompt.dynamicPlacement', label: 'Dynamic placement', type: 'number' },
            { path: 'prompt.dynamicDepth', label: 'Dynamic depth', type: 'number', min: 0 },
        ],
    },
    {
        title: 'Retrieval and context budgets',
        fields: [
            { path: 'retrieval.maxTokens', label: 'Max total tokens', type: 'number', min: 0 },
            { path: 'retrieval.staticTokens', label: 'Static tokens', type: 'number', min: 0 },
            { path: 'retrieval.dynamicTokens', label: 'Dynamic tokens', type: 'number', min: 0 },
            { path: 'retrieval.maxRecords', label: 'Max records', type: 'number', min: 0 },
            { path: 'retrieval.maxStaticRecords', label: 'Max static records', type: 'number', min: 0 },
            { path: 'retrieval.maxDynamicRecords', label: 'Max dynamic records', type: 'number', min: 0 },
            { path: 'retrieval.minConfidence', label: 'Minimum confidence', type: 'number', min: 0, max: 1, step: 0.05 },
            { path: 'retrieval.includeGlobal', label: 'Include global canon', type: 'boolean' },
            { path: 'retrieval.includeUncertain', label: 'Include uncertain records', type: 'boolean' },
            { path: 'retrieval.includeObjectiveCanon', label: 'Include objective canon', type: 'boolean' },
            { path: 'retrieval.recentMessageLimit', label: 'Recent message limit', type: 'number', min: 0 },
        ],
    },
    {
        title: 'SillyTavern integration',
        fields: [
            { path: 'integration.enabled', label: 'Integration enabled', type: 'boolean' },
            { path: 'integration.autoIngest', label: 'Auto-ingest messages', type: 'boolean' },
            { path: 'integration.autoWkw', label: 'Auto WKW extraction', type: 'boolean' },
            { path: 'integration.autoContext', label: 'Auto context refresh', type: 'boolean' },
            { path: 'integration.autoLorebook', label: 'Auto lorebook sync', type: 'boolean' },
            { path: 'integration.autoReconcile', label: 'Auto reconciliation', type: 'boolean' },
            { path: 'integration.contextRefreshDebounceMs', label: 'Context refresh debounce (ms)', type: 'number', min: 0, max: 60000 },
            { path: 'integration.maxSeenEvents', label: 'Max seen events', type: 'number', min: 10, max: 100000 },
            { path: 'integration.eventDedupeTtlMs', label: 'Event dedupe TTL (ms)', type: 'number', min: 0, max: 3600000 },
        ],
    },
    {
        title: 'Lorebook & ICA',
        fields: [
            { path: 'integration.enableIca', label: 'Enable v2 ICA compatibility', type: 'boolean' },
            { path: 'lorebook.enabled', label: 'Enable lorebook synchronization', type: 'boolean' },
            { path: 'lorebook.syncWiki', label: 'Sync dynamic wiki', type: 'boolean' },
            { path: 'lorebook.syncIndexTimeline', label: 'Sync index and timeline', type: 'boolean' },
            { path: 'lorebook.syncStates', label: 'Sync character states', type: 'boolean' },
            { path: 'lorebook.syncChapters', label: 'Sync chapters', type: 'boolean' },
            { path: 'lorebook.syncSecrets', label: 'Sync secrets', type: 'boolean' },
            { path: 'lorebook.overwriteExisting', label: 'Update existing owned entries', type: 'boolean' },
            { path: 'lorebook.scanDepth', label: 'Lorebook scan depth', type: 'number', min: 0, max: 1000 },
            { path: 'lorebook.targetName', label: 'Lorebook name template', type: 'text' },
            { path: 'lorebook.lorebookPerTierMapping', label: 'Use separate tier mapping', type: 'boolean' },
        ],
    },
    {
        title: 'Compatibility',
        fields: [
            { path: 'compatibility.preserveV1', label: 'Preserve v1 data (read-only)', type: 'boolean' },
        ],
    },
    {
        title: 'WKW extraction',
        fields: [
            { path: 'wkw.enabled', label: 'WKW enabled', type: 'boolean' },
            { path: 'wkw.autoExtract', label: 'Auto-extract', type: 'boolean' },
            { path: 'wkw.autoExtractOnAi', label: 'Auto-extract on AI message', type: 'boolean' },
            { path: 'wkw.autoExtractOnUser', label: 'Auto-extract on user message', type: 'boolean' },
            { path: 'wkw.messageInterval', label: 'Message interval', type: 'number', min: 1, max: 1000 },
            { path: 'wkw.contextWindow', label: 'Context window', type: 'number', min: 1, max: 100 },
            { path: 'wkw.batchSize', label: 'Batch size', type: 'number', min: 1, max: 100 },
            { path: 'wkw.maxOutputTokens', label: 'Max output tokens', type: 'number', min: 64, max: 65536 },
            { path: 'wkw.maxTokenBudget', label: 'Max token budget', type: 'number', min: 100, max: 200000 },
            { path: 'wkw.maxRetries', label: 'Max retries', type: 'number', min: 0, max: 10 },
            { path: 'wkw.retryDelayMs', label: 'Retry delay (ms)', type: 'number', min: 0, max: 60000 },
            { path: 'wkw.maxCyclesPerRun', label: 'Max cycles per run', type: 'number', min: 1, max: 10000 },
            { path: 'wkw.maxMessagesPerRun', label: 'Max messages per run', type: 'number', min: 1, max: 100000 },
            { path: 'wkw.maxRecordsPerCycle', label: 'Max records per cycle', type: 'number', min: 1, max: 1000 },
            { path: 'wkw.maxRelevantRecords', label: 'Max relevant records', type: 'number', min: 0, max: 200 },
        ],
    },
    {
        title: 'Jobs',
        fields: [
            { path: 'jobs.wkwDebounceMs', label: 'WKW debounce (ms)', type: 'number', min: 0, max: 600000 },
            { path: 'jobs.concurrency', label: 'Concurrency', type: 'number', min: 1, max: 16 },
            { path: 'jobs.maxRetries', label: 'Max retries', type: 'number', min: 0, max: 20 },
            { path: 'jobs.retryDelayMs', label: 'Retry delay (ms)', type: 'number', min: 0, max: 600000 },
            { path: 'jobs.maxBackoffMs', label: 'Max backoff (ms)', type: 'number', min: 0, max: 3600000 },
            { path: 'jobs.jobTimeoutMs', label: 'Job timeout (ms)', type: 'number', min: 0, max: 3600000 },
            { path: 'jobs.maxCompletedJobs', label: 'Max completed jobs', type: 'number', min: 1, max: 10000 },
        ],
    },
]);

function badge(text, variant = 'muted') {
    return `<span class="nmv2-pill nmv2-pill-${variant}">${escapeHtml(text)}</span>`;
}

function renderKv(pairs) {
    const rows = pairs
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(formatValue(value))}</dd>`)
        .join('');
    return rows ? `<dl class="nmv2-kv">${rows}</dl>` : '<div class="nmv2-hint">No data.</div>';
}

function renderList(items, renderItem, emptyText = 'No entries.') {
    if (!Array.isArray(items) || !items.length) return `<div class="nmv2-empty">${escapeHtml(emptyText)}</div>`;
    return `<div class="nmv2-list">${items.map(renderItem).join('')}</div>`;
}

function entryTitle(entry) {
    if (!isPlainObject(entry)) return '';
    return String(
        entry.title
        || entry.name
        || entry.fact
        || entry.statement
        || entry.claim
        || entry.summary
        || entry.text
        || entry.recordId
        || '',
    );
}

function entryText(entry) {
    if (!isPlainObject(entry)) return '';
    return String(
        entry.text
        || entry.summary
        || entry.description
        || entry.statement
        || entry.fact
        || entry.claim
        || entry.title
        || entry.name
        || '',
    );
}

function entryMatches(entry, search) {
    const needle = String(search ?? '').trim().toLowerCase();
    if (!needle) return true;
    if (matchesSearch(entry, needle)) return true;
    const haystack = [
        entry.recordId,
        entry.title,
        entry.name,
        entry.text,
        entry.summary,
        entry.description,
        entry.statement,
        entry.fact,
        entry.claim,
        entry.subjectName,
        entry.fromName,
        entry.toName,
        entry.characterName,
        entry.relationshipType,
        entry.stateType,
        entry.knownBy?.join?.(' '),
        entry.unknownTo?.join?.(' '),
        entry.suspectedBy?.join?.(' '),
        entry.tags?.join?.(' '),
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(needle);
}

function renderEntryCard(entry, { viewName = '' } = {}) {
    if (!isPlainObject(entry)) return '';
    const recordId = entry.recordId || entry.id || '';
    const title = entryTitle(entry);
    const text = entryText(entry);
    const badges = [];
    if (entry.type) badges.push(badge(entry.type, entry.type));
    if (entry.certainty) badges.push(badge(entry.certainty, entry.certainty === 'confirmed' ? 'ok' : entry.certainty === 'disputed' ? 'danger' : 'warn'));
    if (entry.awareness) badges.push(badge(entry.awareness, entry.awareness === 'character_knowledge' ? 'warn' : 'muted'));
    if (entry.lifecycle && entry.lifecycle !== 'active') badges.push(badge(entry.lifecycle, 'warn'));
    if (entry.historical) badges.push(badge('historical', 'muted'));
    if (entry.revision) badges.push(badge(`rev ${entry.revision}`, 'muted'));
    if (entry.characterKnowledge) badges.push(badge('character knowledge', 'warn'));
    if (entry.conflict) badges.push(badge('conflict', 'danger'));
    if (entry.status) badges.push(badge(entry.status, entry.status === 'publicly_revealed' ? 'ok' : 'warn'));
    if (entry.current === true) badges.push(badge('current', 'ok'));
    if (entry.current === false) badges.push(badge('historical', 'muted'));
    if (entry.temporary) badges.push(badge('temporary', 'warn'));
    const evidenceCount = Array.isArray(entry.sourceEvidence) ? entry.sourceEvidence.length : 0;
    const temporal = entry.temporal && typeof entry.temporal === 'object'
        ? [entry.temporal.eventTime?.value, entry.temporal.observationTime?.value].filter(Boolean).join(' / ')
        : '';
    const extra = [];
    if (entry.knownBy?.length) extra.push(`Known by: ${entry.knownBy.join(', ')}`);
    if (entry.unknownTo?.length) extra.push(`Unknown to: ${entry.unknownTo.join(', ')}`);
    if (entry.suspectedBy?.length) extra.push(`Suspected by: ${entry.suspectedBy.join(', ')}`);
    if (entry.hidingFrom?.length) extra.push(`Hiding from: ${entry.hidingFrom.join(', ')}`);
    if (entry.falseBeliefs?.length) extra.push(`False beliefs: ${entry.falseBeliefs.map(item => (typeof item === 'string' ? item : `${item.character}: ${item.belief}`)).join('; ')}`);
    if (entry.subjectName) extra.push(`Subject: ${entry.subjectName}`);
    if (entry.fromName || entry.toName) extra.push(`${entry.fromName || entry.fromId || ''} → ${entry.toName || entry.toId || ''}`);
    if (entry.relationshipType) extra.push(`Relationship: ${entry.relationshipType}`);
    if (entry.stateType) extra.push(`State: ${entry.stateType}`);
    if (entry.tags?.length) extra.push(`Tags: ${entry.tags.join(', ')}`);
    if (entry.coverage?.missingReferences?.length) extra.push(`Missing refs: ${entry.coverage.missingReferences.join(', ')}`);
    if (entry.protection?.level) extra.push(`Protection: ${entry.protection.level}${entry.protection.locked ? ' (locked)' : ''}`);
    if (entry.precedence?.length) extra.push(`Precedence: ${entry.precedence.join(', ')}`);
    if (entry.conflicts?.length) extra.push(`Conflicts: ${entry.conflicts.length}`);
    if (entry.proposedChanges?.length) extra.push(`Proposed changes: ${entry.proposedChanges.length}`);
    if (entry.disclosureHistory?.length) extra.push(`Disclosures: ${entry.disclosureHistory.length}`);
    if (entry.characterKnowledge && typeof entry.characterKnowledge === 'object') {
        const ck = entry.characterKnowledge;
        const flags = ['knows', 'believes', 'suspects', 'conceals', 'partial'].filter(key => ck[key]);
        if (flags.length) extra.push(`Character state: ${flags.join(', ')}`);
    }
    return `
        <div class="nmv2-card nmv2-card-clickable${entry.type ? ` nmv2-type-${escapeHtml(entry.type)}` : ''}" data-action="select-record" data-record-id="${escapeHtml(recordId)}" role="button" tabindex="0">
            <div class="nmv2-row-between">
                <div class="nmv2-card-title">${escapeHtml(title || recordId || 'Untitled')}</div>
                <div class="nmv2-row">${badges.join('')}</div>
            </div>
            ${text ? `<div class="nmv2-card-text">${escapeHtml(truncate(text, 420))}</div>` : ''}
            ${extra.length ? `<div class="nmv2-hint">${escapeHtml(extra.join(' • '))}</div>` : ''}
            ${evidenceCount ? `<div class="nmv2-hint">Evidence: ${evidenceCount}${temporal ? ` • Temporal: ${escapeHtml(temporal)}` : ''}</div>` : (temporal ? `<div class="nmv2-hint">Temporal: ${escapeHtml(temporal)}</div>` : '')}
        </div>`;
}

function renderSectionedEntries(sections, state, { emptyText = 'No entries.' } = {}) {
    const limit = Math.max(1, Number.isInteger(state.viewLimit) ? state.viewLimit : 100);
    let remaining = limit;
    let total = 0;
    const rendered = [];
    for (const section of sections) {
        const entries = (Array.isArray(section.entries) ? section.entries : []).filter(entry => entryMatches(entry, state.viewSearch));
        total += entries.length;
        if (!entries.length) continue;
        const slice = entries.slice(0, Math.max(0, remaining));
        remaining -= slice.length;
        if (!slice.length) continue;
        const body = section.renderer
            ? slice.map(section.renderer).join('')
            : slice.map(entry => renderEntryCard(entry, { viewName: section.viewName })).join('');
        rendered.push(`<div class="nmv2-section"><div class="nmv2-section-title"><span>${escapeHtml(section.title)}</span>${badge(`${entries.length}`, 'muted')}</div><div class="nmv2-list">${body}</div></div>`);
    }
    if (!rendered.length) return `<div class="nmv2-empty">${escapeHtml(emptyText)}</div>`;
    const more = total > limit
        ? `<div class="nmv2-row-between"><span class="nmv2-hint">Showing ${Math.min(limit, total)} of ${total} entries.</span><button type="button" class="nmv2-btn" data-action="view-load-more">Load more</button></div>`
        : `<div class="nmv2-hint">Showing ${total} entr${total === 1 ? 'y' : 'ies'}.</div>`;
    return `${rendered.join('')}${more}`;
}

export function renderNav(state) {
    return NAV_ITEMS.map(item => {
        const active = item.id === 'dashboard' ? (state.nav === 'dashboard' || Boolean(VIEW_LABELS[state.nav])) : state.nav === item.id;
        return `<button type="button" class="nmv2-nav-item${active ? ' active' : ''}" data-action="nav" data-nav="${escapeHtml(item.id)}" aria-current="${active ? 'page' : 'false'}">${escapeHtml(item.label)}</button>`;
    }).join('');
}

export function renderStatus(status = {}) {
    const pills = [];
    pills.push(`<span class="nmv2-pill ${status.healthy ? 'nmv2-pill-ok' : 'nmv2-pill-danger'}">${status.healthy ? 'Healthy' : 'Unhealthy'}</span>`);
    if (status.chatId) pills.push(badge(`Chat: ${status.chatId}`, 'muted'));
    if (Number.isFinite(status.recordCount)) pills.push(badge(`Records: ${status.recordCount}`, 'muted'));
    if (status.viewStatus) pills.push(badge(`Views: ${status.viewStatus}`, status.viewStatus === 'ready' ? 'ok' : 'warn'));
    if (status.jobs) pills.push(badge(`Jobs: ${status.jobs.queued || 0}q/${status.jobs.runningNow || 0}r/${status.jobs.failed || 0}f`, status.jobs.failed ? 'warn' : 'muted'));
    if (status.migrationStatus) pills.push(badge(`Migration: ${status.migrationStatus}`, status.migrationStatus === 'completed' ? 'ok' : 'warn'));
    if (status.hasV1) pills.push(badge('v1 data present', 'info'));
    if (status.busy) pills.push(badge('Working…', 'warn'));
    if (status.lastAction) pills.push(badge(status.lastAction, 'muted'));
    if (status.connectionProfileName) pills.push(badge(`AI: ${status.connectionProfileName}`, 'info'));
    pills.push('<button type="button" class="nmv2-btn nmv2-btn-small" data-action="nav" data-nav="settings">AI Settings</button>');
    return pills.join('');
}

export function renderDashboard(ctx) {
    const { doc, counts, viewCounts, status, migrationState, v1Summary } = ctx;
    const typeCards = RECORD_TYPES.map(type => '<span class="nmv2-type-chip nmv2-type-' + escapeHtml(type) + '"><b>' + escapeHtml(RECORD_TYPE_LABELS[type] || type) + '</b><strong>' + (counts.byType[type] || 0) + '</strong></span>').join('');
    const viewCards = Object.entries(VIEW_LABELS).map(([viewName, label]) => `
        <div class="nmv2-card nmv2-card-clickable" data-action="nav" data-nav="${escapeHtml(viewName)}" role="button" tabindex="0">
            <div class="nmv2-card-title">${escapeHtml(label)}</div>
            <div class="nmv2-hint">${Number.isFinite(viewCounts[viewName]) ? `${viewCounts[viewName]} entries` : 'View available'}</div>
        </div>`).join('');
    const actions = [['run-wkw', 'Run Extraction'], ['migration-preview', 'Migrate v1'], ['sync-lorebook', 'Sync Lorebook']].map(([action, label], index) => '<button type="button" class="nmv2-action-pill' + (index === 0 ? ' nmv2-action-primary' : '') + '" data-action="' + escapeHtml(action) + '">' + escapeHtml(label) + '</button>').join('');
    return `
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Dashboard</span><span class="nmv2-hint">${escapeHtml(status.chatId || '')}</span></div>
            <div class="nmv2-kpi-grid">
                <div class="nmv2-kpi"><span>Total records</span><strong>${counts.total}</strong></div>
                <div class="nmv2-kpi"><span>Active</span><strong>${counts.active}</strong></div>
                <div class="nmv2-kpi nmv2-kpi-protected"><span>Protected / pinned</span><strong>${counts.protected}</strong></div>
                <div class="nmv2-kpi nmv2-kpi-conflict"><span>Conflicts</span><strong>${counts.conflicts}</strong></div>
                <div class="nmv2-kpi"><span>v1 data</span><strong>${v1Summary?.hasV1Data ? 'Present' : 'None'}</strong></div>
                <div class="nmv2-kpi"><span>Migration</span><strong>${escapeHtml(migrationState?.status || 'not started')}</strong></div>
            </div>
            <div class="nmv2-quick-actions">${actions}</div>
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Canonical records by type</span></div>
            <div class="nmv2-type-strip">${typeCards}</div>
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Six memory views</span></div>
            <div class="nmv2-grid">${viewCards}</div>
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Current document</span></div>
            ${renderKv([
                ['Chat id', doc?.metadata?.chatId || status.chatId || ''],
                ['Schema version', doc?.schemaVersion],
                ['Records', doc?.records?.length ?? 0],
                ['Extensions', Object.keys(doc?.extensions || {}).join(', ')],
            ])}
        </div>`;
}

export function renderViewControls(state, view) {
    const viewName = state.viewName;
    const count = Array.isArray(view?.entries) ? view.entries.length : 0;
    return `
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>${escapeHtml(VIEW_LABELS[viewName] || viewName)}</span>${badge(`${count} entries`, 'muted')}</div>
            <div class="nmv2-grid">
                <label class="nmv2-field"><span>Search this view</span><input type="search" class="nmv2-input" data-filter="view-search" value="${escapeHtml(state.viewSearch || '')}" placeholder="Search titles, text, ids, knowledge..."></label>
                <label class="nmv2-field"><span>Character filter</span><input type="text" class="nmv2-input" data-filter="view-character" value="${escapeHtml(state.character || '')}" placeholder="Character name or id"></label>
            </div>
            <div class="nmv2-row">
                <label class="nmv2-check"><input type="checkbox" data-filter="view-include-global" ${state.includeGlobal ? 'checked' : ''}><span>Include explicitly shared global canon</span></label>
                <label class="nmv2-check"><input type="checkbox" data-filter="view-include-historical" ${state.includeHistorical ? 'checked' : ''}><span>Include historical records</span></label>
                <label class="nmv2-check"><input type="checkbox" data-filter="view-include-objective" ${state.includeObjectiveCanon ? 'checked' : ''}><span>Include objective canon</span></label>
            </div>
            ${view?.warnings?.length ? `<div class="nmv2-hint">${escapeHtml(view.warnings.join(' '))}</div>` : ''}
        </div>`;
}

export function renderViewContent(view, state) {
    if (!view) return '<div class="nmv2-empty">No view data.</div>';
    const viewName = view.view || state.viewName;
    if (viewName === 'rolling_recaps') {
        const sections = view.sections || {};
        return renderSectionedEntries([
            { title: 'Recaps', entries: sections.recaps || [] },
            { title: 'Events', entries: sections.events || [] },
            { title: 'Relationships', entries: sections.relationships || [] },
            { title: 'Character developments', entries: sections.characterDevelopments || [] },
            { title: 'Unresolved claims', entries: sections.unresolved || [] },
        ], state, { emptyText: 'No recap entries for this story.' });
    }
    if (viewName === 'chapter_archives') {
        const chapters = (view.chapters || []).map(chapter => renderEntryCard({
            ...chapter,
            type: 'chapter',
            text: chapter.summary,
            certainty: chapter.certainty,
            lifecycle: chapter.lifecycle,
            revision: chapter.revision,
            sourceEvidence: chapter.sourceEvidence,
            temporal: chapter.temporal,
        }));
        const unassigned = (view.unassignedEvents || []).map(event => renderEntryCard({ ...event, type: 'event' }));
        return renderSectionedEntries([
            { title: 'Chapters', entries: view.chapters || [], renderer: chapter => renderEntryCard({ ...chapter, type: 'chapter', text: chapter.summary }) },
            { title: 'Unassigned events', entries: view.unassignedEvents || [], renderer: event => renderEntryCard({ ...event, type: 'event' }) },
        ], state, { emptyText: 'No chapters or unassigned events.' });
    }
    if (viewName === 'dynamic_wiki') {
        const sections = view.sections || {};
        return renderSectionedEntries([
            { title: 'Entities', entries: sections.entities || [] },
            { title: 'Relationships', entries: sections.relationships || [] },
            { title: 'Facts', entries: sections.facts || [] },
            { title: 'Events', entries: sections.events || [] },
            { title: 'Rules', entries: sections.rules || [] },
            { title: 'Custom lore', entries: sections.customLore || [] },
        ], state, { emptyText: 'No wiki entries for this story.' });
    }
    if (viewName === 'character_states') {
        const knowledgeSections = (view.characterKnowledge || []).map(group => ({
            title: `Character knowledge: ${group.characterName || group.characterId || 'Unknown'}`,
            entries: group.entries || [],
            renderer: entry => renderEntryCard({
                ...entry,
                recordId: entry.recordId || entry.id,
                type: entry.type || 'knowledge_claim',
                title: entry.fact || entry.claim || entry.title,
                text: entry.text || entry.fact || entry.claim,
                awareness: 'character_knowledge',
                characterKnowledge: true,
            }),
        }));
        const objective = (view.objectiveCanon || []).map(entry => renderEntryCard({ ...entry, awareness: 'objective_canon' }));
        return renderSectionedEntries([
            { title: 'Current states', entries: view.currentStates || [] },
            { title: 'Historical states', entries: view.historicalStates || [] },
            { title: 'Temporary states', entries: view.temporaryStates || [] },
            ...knowledgeSections,
            { title: 'Objective canon', entries: view.objectiveCanon || [], renderer: entry => renderEntryCard({ ...entry, awareness: 'objective_canon' }) },
        ], state, { emptyText: 'No character states for this story.' });
    }
    if (viewName === 'secrets') {
        const sections = view.sections || {};
        return renderSectionedEntries([
            { title: 'Undisclosed', entries: sections.undisclosed || [] },
            { title: 'Partially disclosed', entries: sections.partiallyDisclosed || [] },
            { title: 'Privately known', entries: sections.privatelyKnown || [] },
            { title: 'Publicly revealed', entries: sections.publiclyRevealed || [] },
        ], state, { emptyText: 'No secrets for this story.' });
    }
    if (viewName === 'pinned_canon') {
        return renderSectionedEntries([
            { title: 'Pinned canon', entries: view.entries || [] },
        ], state, { emptyText: 'No pinned canon records.' });
    }
    return renderSectionedEntries([{ title: VIEW_LABELS[viewName] || viewName, entries: view.entries || [] }], state);
}

export function renderRecordsFilters(state, doc) {
    const typeOptions = ['all', ...RECORD_TYPES].map(type => `<option value="${escapeHtml(type)}"${state.recordType === type ? ' selected' : ''}>${escapeHtml(type === 'all' ? 'All types' : (RECORD_TYPE_LABELS[type] || type))}</option>`).join('');
    const lifecycleOptions = ['all', ...LIFECYCLE_STATES].map(status => `<option value="${escapeHtml(status)}"${state.recordLifecycle === status ? ' selected' : ''}>${escapeHtml(status === 'all' ? 'All lifecycle states' : status)}</option>`).join('');
    const protectionOptions = ['all', ...PROTECTION_LEVELS].map(level => `<option value="${escapeHtml(level)}"${state.recordProtection === level ? ' selected' : ''}>${escapeHtml(level === 'all' ? 'All protection levels' : level)}</option>`).join('');
    const scopeOptions = ['all', 'story', 'global', 'invalid'].map(scope => `<option value="${escapeHtml(scope)}"${state.recordScope === scope ? ' selected' : ''}>${escapeHtml(scope === 'all' ? 'All scopes' : scope)}</option>`).join('');
    const newTypeOptions = renderEditorTypeOptions(state.editingRecordType || 'entity');
    return `
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Canonical records</span><span class="nmv2-hint">${doc?.records?.length ?? 0} total</span></div>
            <div class="nmv2-grid">
                <label class="nmv2-field"><span>Search records</span><input type="search" class="nmv2-input" data-filter="record-search" value="${escapeHtml(state.recordSearch || '')}" placeholder="Search id, title, text, knowledge..."></label>
                <label class="nmv2-field"><span>Type</span><select class="nmv2-select" data-filter="record-type">${typeOptions}</select></label>
                <label class="nmv2-field"><span>Lifecycle</span><select class="nmv2-select" data-filter="record-lifecycle">${lifecycleOptions}</select></label>
                <label class="nmv2-field"><span>Protection</span><select class="nmv2-select" data-filter="record-protection">${protectionOptions}</select></label>
                <label class="nmv2-field"><span>Scope</span><select class="nmv2-select" data-filter="record-scope">${scopeOptions}</select></label>
                <label class="nmv2-field"><span>Character / entity</span><input type="text" class="nmv2-input" data-filter="record-character" value="${escapeHtml(state.recordCharacter || '')}" placeholder="Name or id"></label>
                <label class="nmv2-field"><span>Minimum confidence</span><input type="number" class="nmv2-input" data-filter="record-min-confidence" min="0" max="1" step="0.05" value="${escapeHtml(state.recordMinConfidence ?? '')}"></label>
            </div>
            <div class="nmv2-row-between">
                <div class="nmv2-row">
                    <label class="nmv2-check"><input type="checkbox" data-filter="record-conflicts-only" ${state.recordConflictsOnly ? 'checked' : ''}><span>Conflicts only</span></label>
                    <button type="button" class="nmv2-btn nmv2-btn-small" data-action="clear-record-filters">Clear filters</button>
                </div>
                <div class="nmv2-row">
                    <select class="nmv2-select" data-editor-new-type style="width:auto;">${newTypeOptions}</select>
                    <button type="button" class="nmv2-btn nmv2-btn-primary" data-action="new-record-from-select">New Record</button>
                </div>
            </div>
        </div>`;
}

export function renderRecordsList(records, total, state) {
    const limit = Math.max(1, Number.isInteger(state.recordLimit) ? state.recordLimit : 50);
    const slice = records.slice(0, limit);
    const cards = slice.map(record => {
        const selected = state.selectedRecordId === record.id;
        const badges = [
            badge(RECORD_TYPE_LABELS[record.type] || record.type, record.type),
            badge(record.lifecycle?.status || 'active', record.lifecycle?.status === 'active' ? 'ok' : 'warn'),
        ];
        if (record.protection?.level && record.protection.level !== 'none') badges.push(badge(record.protection.level, 'warn'));
        if (record.protection?.locked) badges.push(badge('locked', 'warn'));
        if (record.protection?.pinned) badges.push(badge('pinned', 'ok'));
        if (record.extensions?.reconciliation?.conflicts?.length) badges.push(badge('conflict', 'danger'));
        const evidenceCount = Array.isArray(record.sourceEvidence) ? record.sourceEvidence.length : 0;
        return `
            <div class="nmv2-card nmv2-card-clickable nmv2-type-${escapeHtml(record.type)}${selected ? ' nmv2-editor' : ''}" data-action="select-record" data-record-id="${escapeHtml(record.id)}" role="button" tabindex="0">
                <div class="nmv2-row-between">
                    <div class="nmv2-card-title">${escapeHtml(recordTitle(record) || record.id)}</div>
                    <div class="nmv2-row">${badges.join('')}</div>
                </div>
                <div class="nmv2-hint">${escapeHtml(record.id)} • ${escapeHtml(record.scope?.kind || 'invalid')}${record.scope?.id ? `:${escapeHtml(record.scope.id)}` : ''} • confidence ${escapeHtml(record.confidence ?? '')} • rev ${escapeHtml(record.revision?.number ?? 1)} • evidence ${evidenceCount}</div>
                ${recordText(record) ? `<div class="nmv2-card-text">${escapeHtml(truncate(recordText(record), 260))}</div>` : ''}
            </div>`;
    }).join('');
    const more = total > limit
        ? `<div class="nmv2-row-between"><span class="nmv2-hint">Showing ${slice.length} of ${total} records.</span><button type="button" class="nmv2-btn" data-action="record-load-more">Load more</button></div>`
        : `<div class="nmv2-hint">Showing ${total} record${total === 1 ? '' : 's'}.</div>`;
    return `${cards ? `<div class="nmv2-list">${cards}</div>` : '<div class="nmv2-empty">No records match the current filters.</div>'}${more}`;
}

function renderEvidenceList(record) {
    const evidence = Array.isArray(record?.sourceEvidence) ? record.sourceEvidence : [];
    if (!evidence.length) return '<div class="nmv2-hint">No source evidence recorded.</div>';
    return `<div class="nmv2-list">${evidence.map(item => `
        <div class="nmv2-card">
            <div class="nmv2-row-between"><span class="nmv2-card-title">${escapeHtml(item.kind || 'evidence')}</span>${badge(`confidence ${item.confidence ?? 'n/a'}`, 'muted')}</div>
            ${item.excerpt ? `<div class="nmv2-card-text">${escapeHtml(item.excerpt)}</div>` : ''}
            <div class="nmv2-hint">${escapeHtml([item.ref, item.messageId !== undefined ? `message ${item.messageId}` : '', item.messageIndex !== undefined ? `index ${item.messageIndex}` : '', item.timestamp ? formatDate(item.timestamp) : ''].filter(Boolean).join(' • '))}</div>
        </div>`).join('')}</div>`;
}

function renderCharacterKnowledge(record) {
    const wkw = isPlainObject(record?.extensions?.wkw) ? record.extensions.wkw : null;
    const epistemic = isPlainObject(record?.extensions?.epistemic) ? record.extensions.epistemic : null;
    if (!wkw && !epistemic) return '<div class="nmv2-hint">No character knowledge boundary data on this record.</div>';
    const pairs = [];
    if (wkw) {
        pairs.push(['WKW fact', wkw.fact]);
        pairs.push(['Known by', Array.isArray(wkw.knownBy) ? wkw.knownBy.join(', ') : '']);
        pairs.push(['Unknown to', Array.isArray(wkw.unknownTo) ? wkw.unknownTo.join(', ') : '']);
        pairs.push(['Suspected by', Array.isArray(wkw.suspectedBy) ? wkw.suspectedBy.join(', ') : '']);
        pairs.push(['Hiding from', Array.isArray(wkw.hidingFrom) ? wkw.hidingFrom.join(', ') : '']);
        pairs.push(['False beliefs', Array.isArray(wkw.falseBeliefs) ? wkw.falseBeliefs.map(item => (typeof item === 'string' ? item : `${item.character}: ${item.belief}`)).join('; ') : '']);
        pairs.push(['Public status', wkw.publicStatus]);
        pairs.push(['Disclosure history', Array.isArray(wkw.disclosureHistory) ? `${wkw.disclosureHistory.length} event(s)` : '']);
        pairs.push(['Character states', isPlainObject(wkw.characterStates) ? Object.entries(wkw.characterStates).map(([key, state]) => `${state?.characterName || key}: ${['knows', 'believes', 'suspects', 'conceals', 'partial'].filter(flag => state?.[flag]).join(', ') || 'unknown'}`).join('; ') : '']);
    }
    if (epistemic) {
        pairs.push(['Epistemic kind', epistemic.kind]);
        pairs.push(['Established truth', epistemic.establishedTruth]);
        pairs.push(['Requires confirmation', epistemic.requiresConfirmation]);
        pairs.push(['Evidence kinds', Array.isArray(epistemic.evidenceKinds) ? epistemic.evidenceKinds.join(', ') : '']);
    }
    return `${renderKv(pairs)}<div class="nmv2-hint">Objective canon is shown separately from character-specific knowledge; presence alone does not grant knowledge.</div>`;
}

function renderProtection(record) {
    const protection = isPlainObject(record?.protection) ? record.protection : {};
    const reconciliation = isPlainObject(record?.extensions?.reconciliation) ? record.extensions.reconciliation : {};
    const fieldLocks = isPlainObject(reconciliation.fieldLocks) ? Object.keys(reconciliation.fieldLocks) : [];
    const conflicts = Array.isArray(reconciliation.conflicts) ? reconciliation.conflicts : [];
    const decisions = Array.isArray(reconciliation.decisions) ? reconciliation.decisions : [];
    return renderKv([
        ['Level', protection.level || 'none'],
        ['Locked', protection.locked ? 'yes' : 'no'],
        ['Pinned', protection.pinned ? 'yes' : 'no'],
        ['Manual', protection.manual ? 'yes' : 'no'],
        ['Reason', protection.reason],
        ['Locked by', protection.lockedBy],
        ['Field locks', fieldLocks.join(', ')],
        ['Conflicts', conflicts.length ? conflicts.map(item => `${item.field || 'field'}: ${item.status || 'unresolved'}`).join('; ') : ''],
        ['Decisions', decisions.length ? `${decisions.length} recorded` : ''],
    ]);
}

function renderTemporal(record) {
    const validity = isPlainObject(record?.temporalValidity) ? record.temporalValidity : {};
    const temporal = isPlainObject(record?.extensions?.temporal) ? record.extensions.temporal : {};
    const persistence = isPlainObject(temporal.statePersistence) ? temporal.statePersistence : null;
    return renderKv([
        ['Valid from', validity.from],
        ['Valid to', validity.to],
        ['Valid at', validity.validAt],
        ['Precision', validity.precision],
        ['Event time', temporal.eventTime?.value ?? record?.occurredAt],
        ['Event time status', temporal.eventTime?.status],
        ['Observation time', temporal.observationTime?.value],
        ['Occurred at', record?.occurredAt],
        ['Since', record?.since],
        ['Until', record?.until],
        ['State persistence', persistence ? `${persistence.persistence || 'unknown'}${persistence.expired ? ' (expired)' : ''}` : ''],
        ['Temporal conflicts', Array.isArray(temporal.conflicts) && temporal.conflicts.length ? `${temporal.conflicts.length} conflict(s)` : ''],
        ['Temporal corrections', Array.isArray(temporal.corrections) && temporal.corrections.length ? `${temporal.corrections.length} correction(s)` : ''],
        ['Invalid timestamps', Array.isArray(temporal.invalidTimestamps) && temporal.invalidTimestamps.length ? `${temporal.invalidTimestamps.length} invalid` : ''],
    ]);
}

function renderUncertainty(record) {
    const epistemic = isPlainObject(record?.extensions?.epistemic) ? record.extensions.epistemic : {};
    const reconciliation = isPlainObject(record?.extensions?.reconciliation) ? record.extensions.reconciliation : {};
    const conflicts = Array.isArray(reconciliation.conflicts) ? reconciliation.conflicts : [];
    const unresolved = Array.isArray(reconciliation.unresolvedQuestions) ? reconciliation.unresolvedQuestions : [];
    return renderKv([
        ['Confidence', record?.confidence],
        ['Truth status', record?.truthStatus],
        ['Knowledge state', record?.knowledgeState],
        ['Epistemic kind', epistemic.kind],
        ['Established truth', epistemic.establishedTruth],
        ['Requires confirmation', epistemic.requiresConfirmation],
        ['Evidence kinds', Array.isArray(epistemic.evidenceKinds) ? epistemic.evidenceKinds.join(', ') : ''],
        ['Conflicts', conflicts.length ? conflicts.map(item => item.explanation || item.field || 'conflict').join('; ') : ''],
        ['Unresolved questions', unresolved.join('; ')],
    ]);
}

function renderSummaryFields(record) {
    const fields = getEditorFields(record.type).filter(field => !field.section);
    const pairs = fields.map(field => {
        const value = field.path.split('.').reduce((current, key) => (current && typeof current === 'object' ? current[key] : undefined), record);
        return [field.label, value];
    });
    return renderKv(pairs);
}

export function renderRecordInspector(record, doc, state) {
    if (!record) return '<div class="nmv2-empty">Select a record to inspect provenance, uncertainty, protection, temporal validity and character knowledge boundaries.</div>';
    const allowedTransitions = LIFECYCLE_TRANSITIONS[record.lifecycle?.status || 'active'] || [];
    const transitionButtons = allowedTransitions.map(status => `<button type="button" class="nmv2-btn nmv2-btn-small" data-action="transition-lifecycle" data-record-id="${escapeHtml(record.id)}" data-status="${escapeHtml(status)}">→ ${escapeHtml(status)}</button>`).join('');
    const protectionButtons = [
        ['protected', 'Protect'],
        ['locked', 'Lock'],
        ['canon', 'Pin'],
        ['none', 'Unprotect'],
    ].map(([level, label]) => `<button type="button" class="nmv2-btn nmv2-btn-small" data-action="set-protection" data-record-id="${escapeHtml(record.id)}" data-level="${escapeHtml(level)}">${escapeHtml(label)}</button>`).join('');
    const entities = Array.isArray(doc?.records) ? doc.records.filter(item => item.type === 'entity' && item.id !== record.id) : [];
    const mergeControl = record.type === 'entity' && entities.length
        ? `<div class="nmv2-row"><select class="nmv2-select" data-merge-target style="width:auto;">${entities.map(entity => `<option value="${escapeHtml(entity.id)}">${escapeHtml(entity.name || entity.id)}</option>`).join('')}</select><button type="button" class="nmv2-btn nmv2-btn-small" data-action="merge-entity" data-record-id="${escapeHtml(record.id)}">Merge into target</button></div>`
        : '';
    const commitments = Array.isArray(record.commitments) ? record.commitments : [];
    return `
        <div class="nmv2-section nmv2-type-${escapeHtml(record.type)}">
            <div class="nmv2-section-title">
                <span>${escapeHtml(recordTitle(record) || record.id)}</span>
                <span class="nmv2-row">${badge(RECORD_TYPE_LABELS[record.type] || record.type, record.type)}${badge(record.lifecycle?.status || 'active', record.lifecycle?.status === 'active' ? 'ok' : 'warn')}${badge(`rev ${record.revision?.number ?? 1}`, 'muted')}</span>
            </div>
            <div class="nmv2-hint">${escapeHtml(record.id)} • ${escapeHtml(record.scope?.kind || 'invalid')}${record.scope?.id ? `:${escapeHtml(record.scope.id)}` : ''}</div>
            <div class="nmv2-row">
                <button type="button" class="nmv2-btn nmv2-btn-primary" data-action="edit-record" data-record-id="${escapeHtml(record.id)}">Edit</button>
                <button type="button" class="nmv2-btn nmv2-btn-danger" data-action="delete-record" data-record-id="${escapeHtml(record.id)}">Delete</button>
                ${record.type === 'knowledge_claim' ? `<button type="button" class="nmv2-btn" data-action="wkw-edit" data-record-id="${escapeHtml(record.id)}">Open WKW Editor</button>` : ''}
            </div>
            <div class="nmv2-row">${transitionButtons}</div>
            <div class="nmv2-row">${protectionButtons}</div>
            ${mergeControl}
        </div>
        <div class="nmv2-section"><div class="nmv2-section-title"><span>Summary</span></div>${renderSummaryFields(record)}</div>
        <div class="nmv2-section"><div class="nmv2-section-title"><span>Provenance</span></div>${renderEvidenceList(record)}${renderKv([
            ['Revision', record.revision?.number],
            ['Created at', record.revision?.createdAt],
            ['Updated at', record.revision?.updatedAt],
            ['Changed by', record.revision?.changedBy],
            ['Reason', record.revision?.reason],
            ['Metadata', isPlainObject(record.metadata) && Object.keys(record.metadata).length ? safeJson(record.metadata) : ''],
        ])}</div>
        <div class="nmv2-section"><div class="nmv2-section-title"><span>Uncertainty</span></div>${renderUncertainty(record)}</div>
        <div class="nmv2-section"><div class="nmv2-section-title"><span>Protection</span></div>${renderProtection(record)}</div>
        <div class="nmv2-section"><div class="nmv2-section-title"><span>Temporal validity</span></div>${renderTemporal(record)}</div>
        <div class="nmv2-section"><div class="nmv2-section-title"><span>Character knowledge boundaries</span></div>${renderCharacterKnowledge(record)}</div>
        <div class="nmv2-section"><div class="nmv2-section-title"><span>Commitments</span></div>${commitments.length ? renderList(commitments, item => `<div class="nmv2-card"><div class="nmv2-card-title">${escapeHtml(item.description || item.id)}</div><div class="nmv2-hint">${escapeHtml([item.status, item.commitmentType, item.due].filter(Boolean).join(' • '))}</div></div>`) : '<div class="nmv2-hint">No commitments.</div>'}</div>
        <details class="nmv2-section"><summary>Raw JSON</summary><pre class="nmv2-pre">${escapeHtml(safeJson(record))}</pre></details>`;
}

export function renderRecordEditor(record, type, doc, state) {
    const isNew = !record;
    const editorType = type || record?.type || 'entity';
    const title = isNew ? `New ${EDITOR_TYPE_LABELS[editorType] || editorType}` : `Edit ${EDITOR_TYPE_LABELS[editorType] || editorType}`;
    const typeControl = isNew
        ? `<label class="nmv2-field"><span>Record type</span><select class="nmv2-select" data-editor-type>${renderEditorTypeOptions(editorType)}</select></label>`
        : `<div class="nmv2-hint">Type: ${escapeHtml(EDITOR_TYPE_LABELS[editorType] || editorType)} • ID: ${escapeHtml(record.id)}</div>`;
    return `
        <div class="nmv2-section nmv2-editor nmv2-type-${escapeHtml(editorType)}" id="nmv2-record-editor">
            <div class="nmv2-section-title"><span>${escapeHtml(title)}</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-primary" data-action="save-record">Save</button><button type="button" class="nmv2-btn" data-action="cancel-edit">Cancel</button></span></div>
            ${typeControl}
            <div id="nmv2-record-editor-fields">${renderRecordEditorFields(record || {}, editorType, doc)}</div>
        </div>`;
}

export function renderWkwList(records, state) {
    const limit = Math.max(1, Number.isInteger(state.wkwLimit) ? state.wkwLimit : 50);
    const filtered = records.filter(record => matchesSearch(record, state.wkwSearch));
    const slice = filtered.slice(0, limit);
    const cards = slice.map(record => {
        const wkw = isPlainObject(record.extensions?.wkw) ? record.extensions.wkw : {};
        const fact = wkw.fact || record.claim || record.id;
        return `
            <div class="nmv2-card nmv2-type-knowledge_claim">
                <div class="nmv2-row-between">
                    <div class="nmv2-card-title">${escapeHtml(fact)}</div>
                    <div class="nmv2-row">${badge(record.truthStatus || 'unknown', record.truthStatus === 'true' ? 'ok' : record.truthStatus === 'false' ? 'danger' : 'warn')}${badge(record.protection?.level || 'none', record.protection?.level === 'secret' ? 'warn' : 'muted')}</div>
                </div>
                <div class="nmv2-hint">Known by: ${escapeHtml((wkw.knownBy || []).join(', ') || 'None')} • Unknown to: ${escapeHtml((wkw.unknownTo || []).join(', ') || 'None')}</div>
                <div class="nmv2-hint">Suspected by: ${escapeHtml((wkw.suspectedBy || []).join(', ') || 'None')} • Hiding from: ${escapeHtml((wkw.hidingFrom || []).join(', ') || 'None')}</div>
                <div class="nmv2-row">
                    <button type="button" class="nmv2-btn nmv2-btn-small" data-action="wkw-edit" data-record-id="${escapeHtml(record.id)}">Edit</button>
                    <button type="button" class="nmv2-btn nmv2-btn-small nmv2-btn-danger" data-action="wkw-delete" data-record-id="${escapeHtml(record.id)}">Delete</button>
                </div>
            </div>`;
    }).join('');
    const more = filtered.length > limit
        ? `<div class="nmv2-row-between"><span class="nmv2-hint">Showing ${slice.length} of ${filtered.length} WKW entries.</span><button type="button" class="nmv2-btn" data-action="wkw-load-more">Load more</button></div>`
        : `<div class="nmv2-hint">Showing ${filtered.length} WKW entr${filtered.length === 1 ? 'y' : 'ies'}.</div>`;
    return `${cards ? `<div class="nmv2-list">${cards}</div>` : '<div class="nmv2-empty">No WKW knowledge entries.</div>'}${more}`;
}

export function renderWkwEditor(record, state) {
    if (!state.wkwEditingId) return '';
    const isNew = state.wkwEditingId === 'new';
    const wkw = isPlainObject(record?.extensions?.wkw) ? record.extensions.wkw : {};
    const falseBeliefs = Array.isArray(wkw.falseBeliefs)
        ? wkw.falseBeliefs.map(item => (typeof item === 'string' ? item : `${item.character || ''}: ${item.belief || ''}`)).join('\n')
        : '';
    const truthStatus = record?.truthStatus || 'unknown';
    const protection = record?.protection?.level || 'secret';
    return `
        <div id="wkw-entry-editor" class="nmv2-section nmv2-editor nmv2-type-knowledge_claim">
            <div class="nmv2-section-title"><span>${isNew ? 'New WKW Entry' : 'Edit WKW Entry'}</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-primary" data-action="wkw-save">Save Entry</button><button type="button" class="nmv2-btn" data-action="wkw-cancel">Cancel</button></span></div>
            <input type="hidden" id="wkw-edit-entry-id" value="${escapeHtml(isNew ? '' : record?.id || '')}">
            <label class="nmv2-field"><span>Fact / Secret</span><input type="text" id="wkw-edit-fact" class="nmv2-input" value="${escapeHtml(wkw.fact || record?.claim || '')}" placeholder="Enter the fact or secret"></label>
            <div class="nmv2-grid">
                <label class="nmv2-field"><span>Known By</span><input type="text" id="wkw-edit-knownby" class="nmv2-input" value="${escapeHtml((wkw.knownBy || []).join(', '))}" placeholder="Alice, Bob"></label>
                <label class="nmv2-field"><span>Unknown To</span><input type="text" id="wkw-edit-unknownto" class="nmv2-input" value="${escapeHtml((wkw.unknownTo || []).join(', '))}" placeholder="Carol"></label>
                <label class="nmv2-field"><span>Suspected By</span><input type="text" id="wkw-edit-suspectedby" class="nmv2-input" value="${escapeHtml((wkw.suspectedBy || []).join(', '))}"></label>
                <label class="nmv2-field"><span>Hiding From</span><input type="text" id="wkw-edit-hidingfrom" class="nmv2-input" value="${escapeHtml((wkw.hidingFrom || []).join(', '))}"></label>
                <label class="nmv2-field"><span>Truth status</span><select id="wkw-edit-truthstatus" class="nmv2-select">${['true', 'false', 'unknown', 'disputed'].map(value => `<option value="${value}"${value === truthStatus ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
                <label class="nmv2-field"><span>Protection</span><select id="wkw-edit-protection" class="nmv2-select">${[...PROTECTION_LEVELS, 'manual', 'pinned'].map(value => `<option value="${value}"${value === protection ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
            </div>
            <label class="nmv2-field"><span>False Beliefs (one per line: Character: Belief)</span><textarea id="wkw-edit-falsebeliefs" class="nmv2-textarea" rows="3">${escapeHtml(falseBeliefs)}</textarea></label>
            <div class="nmv2-hint">Character knowledge boundaries are stored on the canonical knowledge_claim record. Saving updates the canonical document and refreshes views.</div>
        </div>`;
}

function renderSettingField(config, field) {
    const value = field.path.split('.').reduce((current, key) => (current && typeof current === 'object' ? current[key] : undefined), config);
    const path = escapeHtml(field.path);
    const label = escapeHtml(field.label);
    if (field.type === 'boolean') {
        return `<label class="nmv2-switch"><span>${label}</span><input type="checkbox" data-setting="${path}" data-setting-type="boolean" ${value ? 'checked' : ''}><i aria-hidden="true"></i></label>`;
    }
    if (field.type === 'select') {
        const options = (field.options || []).map(option => {
            const label = field.optionLabels?.[option] || String(option).replace(/[-_]+/g, ' ').replace(/\\b\\w/g, char => char.toUpperCase());
            return `<option value="${escapeHtml(option)}"${String(option) === String(value) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
        }).join('');
        return `<label class="nmv2-field"><span>${label}</span><select class="nmv2-select" data-setting="${path}" data-setting-type="string">${options}</select></label>`;
    }
    if (field.type === 'number') {
        const min = Number.isFinite(field.min) ? ` min="${field.min}"` : '';
        const max = Number.isFinite(field.max) ? ` max="${field.max}"` : '';
        const step = Number.isFinite(field.step) ? ` step="${field.step}"` : '';
        return `<label class="nmv2-field"><span>${label}</span><input type="number" class="nmv2-input" data-setting="${path}" data-setting-type="number" value="${escapeHtml(value ?? '')}"${min}${max}${step}></label>`;
    }
    if (field.type === 'textarea') {
        return `<label class="nmv2-field"><span>${label}</span><textarea class="nmv2-textarea" data-setting="${path}" data-setting-type="string">${escapeHtml(value ?? '')}</textarea></label>`;
    }
    return `<label class="nmv2-field"><span>${label}</span><input type="text" class="nmv2-input" data-setting="${path}" data-setting-type="string" value="${escapeHtml(value ?? '')}"></label>`;
}

export function renderSettings(config, ai = {}) {
    const aiConfig = config?.ai || {};
    const profiles = Array.isArray(ai.profiles) ? ai.profiles : [];
    const selectedProfile = String(aiConfig.connectionProfileId || '');
    const profileOptions = [
        '<option value="">Select a SillyTavern Connection Manager profile</option>',
        ...profiles.map(profile => {
            const id = String(profile.id || '');
            const name = String(profile.name || id);
            return `<option value="${escapeHtml(id)}"${id === selectedProfile ? ' selected' : ''}>${escapeHtml(name)}${profile.api ? ` — ${escapeHtml(profile.api)}` : ''}</option>`;
        }),
    ].join('');
    const aiStatus = ai.status || {};
    const aiSection = `
        <details class="nmv2-section nmv2-settings-group" open>
            <summary><span>AI & Connection Profile</span><small>${aiStatus.profile?.name ? escapeHtml(aiStatus.profile.name) : 'Profile not selected'}</small></summary>
            <div class="nmv2-hint">Nexus Memory uses SillyTavern's Connection Manager. Create and configure your provider/API credentials in SillyTavern first, then select its profile here. API keys remain managed by SillyTavern and are not copied into Nexus Memory.</div>
            <div class="nmv2-grid">
                <label class="nmv2-switch"><span>Enable AI extraction</span><input type="checkbox" data-setting="ai.enabled" data-setting-type="boolean" ${aiConfig.enabled !== false ? 'checked' : ''}><i aria-hidden="true"></i></label>
                <label class="nmv2-field"><span>Connection profile</span><select class="nmv2-select" data-setting="ai.connectionProfileId" data-setting-type="string">${profileOptions}</select></label>
                <label class="nmv2-field"><span>Model override (optional)</span><input type="text" class="nmv2-input" data-setting="ai.model" data-setting-type="string" value="${escapeHtml(aiConfig.model || '')}" placeholder="Use profile default"></label>
                <label class="nmv2-field"><span>Temperature</span><input type="number" class="nmv2-input" data-setting="ai.temperature" data-setting-type="number" min="0" max="2" step="0.05" value="${escapeHtml(aiConfig.temperature ?? 0.2)}"></label>
                <label class="nmv2-field"><span>Maximum output tokens</span><input type="number" class="nmv2-input" data-setting="ai.maxTokens" data-setting-type="number" min="64" max="65536" step="1" value="${escapeHtml(aiConfig.maxTokens ?? 1600)}"></label>
                <label class="nmv2-switch"><span>AI-assisted message ingestion</span><input type="checkbox" data-setting="ai.ingestion" data-setting-type="boolean" ${aiConfig.ingestion !== false ? 'checked' : ''}><i aria-hidden="true"></i></label>
                <label class="nmv2-switch"><span>AI-assisted WKW extraction</span><input type="checkbox" data-setting="ai.wkw" data-setting-type="boolean" ${aiConfig.wkw !== false ? 'checked' : ''}><i aria-hidden="true"></i></label>
                <label class="nmv2-switch"><span>AI-assisted recaps</span><input type="checkbox" data-setting="ai.recaps" data-setting-type="boolean" ${aiConfig.recaps !== false ? 'checked' : ''}><i aria-hidden="true"></i></label>
                <label class="nmv2-switch"><span>AI-assisted reconciliation</span><input type="checkbox" data-setting="ai.reconciliation" data-setting-type="boolean" ${aiConfig.reconciliation !== false ? 'checked' : ''}><i aria-hidden="true"></i></label>
                <label class="nmv2-switch"><span>Fall back to rule-based extraction on AI failure</span><input type="checkbox" data-setting="ai.fallbackToRules" data-setting-type="boolean" ${aiConfig.fallbackToRules !== false ? 'checked' : ''}><i aria-hidden="true"></i></label>
            </div>
            <div class="nmv2-row">
                <button type="button" class="nmv2-btn nmv2-btn-primary" data-action="test-ai-connection">Test AI Connection</button>
                ${badge(aiStatus.available ? 'SillyTavern generation available' : 'Generation service unavailable', aiStatus.available ? 'ok' : 'warn')}
                ${badge(aiStatus.profile?.name ? `Selected: ${aiStatus.profile.name}` : 'No profile selected', aiStatus.profile?.name ? 'muted' : 'warn')}
            </div>
            <div class="nmv2-hint">Available Connection Manager profiles: ${profiles.length}. Provider, endpoint, credentials and provider-specific options are configured in SillyTavern, not duplicated here.</div>
        </details>`;

    const extractionControls = [
        ['ingest-chat', 'Ingest Chat', 'primary'],
        ['run-wkw', 'Run WKW Extraction', 'primary'],
        ['generate-recap', 'Generate Recap', ''],
        ['merge-recaps-chapter', 'Merge Recaps into Chapter', ''],
        ['rebuild-indexes', 'Rebuild Indexes', ''],
        ['maintenance', 'Run Maintenance', ''],
        ['create-snapshot', 'Create Snapshot', ''],
        ['validate-stored', 'Validate Stored Data', ''],
        ['preview-prompt', 'Preview Prompt Context', ''],
        ['sync-lorebook', 'Sync Lorebook', ''],
        ['refresh-views', 'Refresh Views & Cache', ''],
        ['cancel-pending-jobs', 'Cancel Pending Jobs', ''],
        ['clear-completed-jobs', 'Clear Completed Jobs', ''],
        ['recover-jobs', 'Recover Jobs', ''],
        ['export-nif', 'Export NIF', ''],
        ['export-json', 'Export JSON', ''],
        ['import-json', 'Import JSON / NIF / ICA ZIP', ''],
        ['migration-apply', 'Apply v1 Migration', ''],
        ['migration-rollback', 'Rollback Migration', ''],
        ['migration-recover', 'Recover Migration', ''],
    ].map(([action, label, variant]) => `<button type="button" class="nmv2-btn ${variant === 'primary' ? 'nmv2-btn-primary' : ''}" data-action="${escapeHtml(action)}">${escapeHtml(label)}</button>`).join('');
    const groupDefinitions = [
        { title: 'Automation & Extraction', names: ['General', 'SillyTavern integration', 'WKW extraction', 'Jobs'] },
        { title: 'Lorebook & ICA', names: ['Lorebook & ICA'] },
        { title: 'Import/Export & Maintenance', names: ['Storage', 'UI', 'Prompt placement', 'Retrieval and context budgets', 'Compatibility'] },
    ];
    const sections = groupDefinitions.map(group => {
        const children = SETTINGS_SECTIONS.filter(section => group.names.includes(section.title));
        return `<details class="nmv2-section nmv2-settings-group">
            <summary><span>${escapeHtml(group.title)}</span><small>${children.length} areas</small></summary>
            ${children.map(section => `<details class="nmv2-settings-subsection"><summary>${escapeHtml(section.title)}</summary><div class="nmv2-grid">${section.fields.map(field => renderSettingField(config, field)).join('')}</div></details>`).join('')}
            ${group.title === 'Import/Export & Maintenance' ? `<div class="nmv2-quick-actions">${extractionControls}</div><input type="file" data-file="import-json" accept=".json,.nif,.zip,application/json,application/zip" hidden>` : ''}
        </details>`;
    }).join('');
    return `
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Settings</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-primary" data-action="settings-save">Save Settings</button><button type="button" class="nmv2-btn" data-action="settings-reset">Reset to Defaults</button></span></div>
            <div class="nmv2-hint">Changes are validated against the v2 configuration schema and saved through the existing ConfigStore. v1 settings remain untouched and read-only.</div>
        </div>
        ${aiSection}
        ${sections}
`;
}

export function renderTools(ctx) {
    const { doc, v1Summary, migrationState, snapshots, jobs, icaSettings, icaScene, lastExport, lastImportPreview, status } = ctx;
    const v1Settings = v1Summary?.settings ? safeJson(v1Summary.settings) : '';
    const v1WkwSettings = v1Summary?.wkwSettings ? safeJson(v1Summary.wkwSettings) : '';
    const icaJson = icaSettings ? safeJson(icaSettings) : '';
    const snapshotRows = Array.isArray(snapshots) && snapshots.length
        ? snapshots.map(snapshot => `
            <div class="nmv2-card">
                <div class="nmv2-row-between"><span class="nmv2-card-title">${escapeHtml(snapshot.label || snapshot.id)}</span>${badge(`${snapshot.recordCount ?? 0} records`, 'muted')}</div>
                <div class="nmv2-hint">${escapeHtml(snapshot.id)} • ${escapeHtml(formatDate(snapshot.createdAt))} • ${escapeHtml(snapshot.reason || '')}</div>
                <div class="nmv2-row">
                    <button type="button" class="nmv2-btn nmv2-btn-small" data-action="restore-snapshot" data-snapshot-id="${escapeHtml(snapshot.id)}">Restore</button>
                    <button type="button" class="nmv2-btn nmv2-btn-small nmv2-btn-danger" data-action="delete-snapshot" data-snapshot-id="${escapeHtml(snapshot.id)}">Delete</button>
                </div>
            </div>`).join('')
        : '<div class="nmv2-empty">No snapshots available (hybrid IndexedDB persistence may be disabled).</div>';
    const jobRows = Array.isArray(jobs?.recent) && jobs.recent.length
        ? jobs.recent.map(job => `<div class="nmv2-card"><div class="nmv2-row-between"><span class="nmv2-card-title">${escapeHtml(job.type)}</span>${badge(job.status, job.status === 'completed' ? 'ok' : job.status === 'failed' ? 'danger' : 'warn')}</div><div class="nmv2-hint">${escapeHtml(job.id)}${job.lastError ? ` • ${escapeHtml(job.lastError)}` : ''}</div></div>`).join('')
        : '<div class="nmv2-empty">No jobs recorded.</div>';
    return `
        <div class="nmv2-section nmv2-v1">
            <div class="nmv2-section-title"><span>v1 compatibility and migration</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-small" data-action="refresh-v1">Refresh v1</button></span></div>
            ${renderKv([
                ['v1 data present', v1Summary?.hasV1Data ? 'yes' : 'no'],
                ['v1 settings', v1Summary?.settings ? 'present' : 'none'],
                ['v1 chat memory', v1Summary?.chatMemory ? 'present' : 'none'],
                ['v1 WKW items', v1Summary?.wkwItemCount ?? 0],
                ['v1 inline avatars', v1Summary?.inlineAvatarCount ?? 0],
                ['Migration status', migrationState?.status || 'not started'],
                ['Migration backup', migrationState?.backupId || ''],
            ])}
            <div class="nmv2-row">
                <button type="button" class="nmv2-btn" data-action="migration-preview">Preview Migration</button>
                <button type="button" class="nmv2-btn nmv2-btn-primary" data-action="migration-apply">Apply Migration</button>
                <button type="button" class="nmv2-btn" data-action="migration-rollback">Rollback Migration</button>
                <button type="button" class="nmv2-btn" data-action="migration-recover">Recover Migration</button>
            </div>
            ${v1Settings ? `<details class="nmv2-section"><summary>v1 settings (read-only)</summary><pre class="nmv2-pre">${escapeHtml(v1Settings)}</pre></details>` : ''}
            ${v1WkwSettings ? `<details class="nmv2-section"><summary>v1 WKW settings (read-only)</summary><pre class="nmv2-pre">${escapeHtml(v1WkwSettings)}</pre></details>` : ''}
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Interchange and backup</span></div>
            <div class="nmv2-row">
                <button type="button" class="nmv2-btn nmv2-btn-primary" data-action="export-nif">Export NIF</button>
                <button type="button" class="nmv2-btn" data-action="export-json">Export Canonical JSON</button>
                <button type="button" class="nmv2-btn" data-action="import-json">Import JSON / NIF</button>
                <input type="file" data-file="import-json" accept=".json,.nif,.zip,application/json,application/zip" hidden>
            </div>
            ${lastExport ? `<div class="nmv2-hint">Last export: ${escapeHtml(lastExport.filename)} (${escapeHtml(lastExport.format)})</div>` : ''}
            ${lastImportPreview ? `<div class="nmv2-hint">Last import preview: ${escapeHtml(lastImportPreview.summary || '')}</div>` : ''}
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Snapshots</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-small" data-action="refresh-snapshots">Refresh</button><button type="button" class="nmv2-btn nmv2-btn-small nmv2-btn-primary" data-action="create-snapshot">Create Snapshot</button></span></div>
            <div class="nmv2-list">${snapshotRows}</div>
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Jobs</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-small" data-action="refresh-jobs">Refresh</button><button type="button" class="nmv2-btn nmv2-btn-small" data-action="cancel-pending-jobs">Cancel Pending</button><button type="button" class="nmv2-btn nmv2-btn-small" data-action="clear-completed-jobs">Clear Completed</button><button type="button" class="nmv2-btn nmv2-btn-small" data-action="recover-jobs">Recover</button></span></div>
            ${renderKv([
                ['Started', jobs?.started ? 'yes' : 'no'],
                ['Queued', jobs?.queued ?? 0],
                ['Running', jobs?.runningNow ?? 0],
                ['Retrying', jobs?.retrying ?? 0],
                ['Completed', jobs?.completed ?? 0],
                ['Failed', jobs?.failed ?? 0],
                ['Cancelled', jobs?.cancelled ?? 0],
                ['Debounced', jobs?.debounced ?? 0],
            ])}
            <div class="nmv2-list">${jobRows}</div>
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Lorebook and ICA compatibility</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-small" data-action="sync-lorebook">Sync Lorebook</button><button type="button" class="nmv2-btn nmv2-btn-small" data-action="refresh-ica">Refresh ICA</button></span></div>
            ${renderKv([
                ['v1 lorebook target', v1Summary?.lorebookTarget || ''],
                ['v1 lorebook enabled', v1Summary?.lorebookEnabled ? 'yes' : 'no'],
                ['ICA enabled', icaSettings?.enabled ? 'yes' : 'no'],
                ['ICA characters', icaSettings?.characters ? Object.keys(icaSettings.characters).length : 0],
                ['ICA scene characters', icaScene?.activeCharNames ? [...icaScene.activeCharNames].join(', ') : ''],
            ])}
            ${icaJson ? `<details class="nmv2-section"><summary>v1 ICA settings (read-only)</summary><pre class="nmv2-pre">${escapeHtml(icaJson)}</pre></details>` : ''}
        </div>
        <div class="nmv2-section">
            <div class="nmv2-section-title"><span>Prompt and validation</span></div>
            <div class="nmv2-row">
                <button type="button" class="nmv2-btn" data-action="preview-prompt">Preview Prompt Context</button>
                <button type="button" class="nmv2-btn" data-action="validate-stored">Validate Stored Data</button>
                <button type="button" class="nmv2-btn nmv2-btn-danger" data-action="reset-chat">Reset Chat</button>
            </div>
            ${status?.lastAction ? `<div class="nmv2-hint">Last action: ${escapeHtml(status.lastAction)}</div>` : ''}
        </div>`;
}

export function renderModal(modal) {
    if (!modal) return '';
    const actions = (modal.actions || []).map(action => `<button type="button" class="nmv2-btn ${action.variant === 'primary' ? 'nmv2-btn-primary' : action.variant === 'danger' ? 'nmv2-btn-danger' : ''}" data-modal-action="${escapeHtml(action.action)}">${escapeHtml(action.label)}</button>`).join('');
    return `
        <div class="nmv2-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(modal.title || 'Dialog')}">
            <div class="nmv2-modal-header">
                <span class="nmv2-modal-title">${escapeHtml(modal.title || '')}</span>
                <button type="button" class="nmv2-btn nmv2-btn-small" data-action="close-modal" aria-label="Close dialog">×</button>
            </div>
            <div class="nmv2-modal-body">${modal.body || ''}</div>
            <div class="nmv2-modal-footer">${actions}</div>
        </div>`;
}

export function renderIca(ctx) {
    const { icaSettings, icaScene, icaAssets = [], config } = ctx;
    const icaJson = icaSettings ? safeJson(icaSettings) : '';
    const byName = new Map();
    for (const [key, character] of Object.entries(icaSettings?.characters || {})) {
        const name = String(character?.name || key).trim();
        if (name) byName.set(name.toLocaleLowerCase(), { key, name, ...character });
    }
    for (const asset of icaAssets) {
        const name = String(asset.characterName || '').trim();
        if (name && !byName.has(name.toLocaleLowerCase())) byName.set(name.toLocaleLowerCase(), { key: name, name });
    }
    const characterEditors = [...byName.values()].map(character => {
        const key = character.key || character.name;
        const path = 'ica.characters.' + key;
        const assets = icaAssets.filter(asset => String(asset.characterName || '').toLocaleLowerCase() === character.name.toLocaleLowerCase() && asset.assetType === 'character_avatar');
        const defaultId = character.defaultAvatarAssetId || character.defaultAssetId || character.defaultAvatar?.assetId || '';
        const assetOptions = ['<option value="">Choose default avatar…</option>', ...assets.map(asset =>
            '<option value="' + escapeHtml(asset.assetId) + '"' + (defaultId === asset.assetId ? ' selected' : '') + '>' + escapeHtml(asset.label || asset.assetId) + '</option>'
        )].join('');
        const mappings = Array.isArray(character.imageMappings) ? character.imageMappings : [];
        return `
            <div class="nmv2-card nmv2-ica-character" data-ica-character="${escapeHtml(key)}">
                <div class="nmv2-row-between"><span class="nmv2-card-title">${escapeHtml(character.name)}</span><span class="nmv2-hint">${assets.length} avatar image(s)</span></div>
                <label class="nmv2-field"><span>Enable ICA for this character</span><input type="checkbox" data-setting="${escapeHtml(path)}.enabled" data-setting-type="boolean" ${character.enabled === false ? '' : 'checked'}></label>
                <div class="nmv2-grid">
                    <label class="nmv2-field"><span>Recognition mode</span><select class="nmv2-select" data-setting="${escapeHtml(path)}.recognitionMode"><option value="">Use global default</option>${['first','full','last','first-and-full','first-and-last','all','aliases-only','custom'].map(value => '<option value="' + value + '"' + (character.recognitionMode === value ? ' selected' : '') + '>' + value + '</option>').join('')}</select></label>
                    <label class="nmv2-field"><span>Display frequency</span><select class="nmv2-select" data-setting="${escapeHtml(path)}.displayFrequency"><option value="">Use global default</option>${['every','first','once-per-message','every-nth','active_scene'].map(value => '<option value="' + value + '"' + (character.displayFrequency === value ? ' selected' : '') + '>' + (value === 'active_scene' ? 'Active scene only' : value) + '</option>').join('')}</select></label>
                    <label class="nmv2-field"><span>Message sources</span><select class="nmv2-select" data-setting="${escapeHtml(path)}.messageScope"><option value="">Use global default</option>${['both','assistant','user'].map(value => '<option value="' + value + '"' + (character.messageScope === value ? ' selected' : '') + '>' + value + '</option>').join('')}</select></label>
                    <label class="nmv2-field"><span>Default avatars only</span><input type="checkbox" data-setting="${escapeHtml(path)}.defaultAvatarsOnly" data-setting-type="boolean" ${character.defaultAvatarsOnly === true ? 'checked' : ''}></label>
                    <label class="nmv2-field"><span>Avatar shape</span><select class="nmv2-select" data-setting="${escapeHtml(path)}.avatarShape"><option value="">Use global default</option>${['circle','rounded','square'].map(value => '<option value="' + value + '"' + (character.avatarShape === value ? ' selected' : '') + '>' + value + '</option>').join('')}</select></label>
                    <label class="nmv2-field"><span>Accepted aliases (comma separated)</span><input class="nmv2-input" data-setting="${escapeHtml(path)}.aliases" data-setting-type="string" value="${escapeHtml((character.aliases || []).join(', '))}"></label>
                    <label class="nmv2-field"><span>Excluded names (comma separated)</span><input class="nmv2-input" data-setting="${escapeHtml(path)}.excludedNames" data-setting-type="string" value="${escapeHtml((character.excludedNames || []).join(', '))}"></label>
                    <label class="nmv2-field"><span>Mapped image label</span><input class="nmv2-input" data-setting="${escapeHtml(path)}.variantMode" data-setting-type="string" value="${escapeHtml(character.variantMode || 'default')}"></label>
                    <label class="nmv2-field"><span>Avatar size override (px)</span><input type="number" min="8" max="1024" step="1" class="nmv2-input" data-setting="${escapeHtml(path)}.avatarSize" data-setting-type="number" value="${escapeHtml(character.avatarSize ?? '')}"></label>
                    <label class="nmv2-field"><span>Default avatar</span><select class="nmv2-select" data-setting="${escapeHtml(path)}.defaultAvatarAssetId">${assetOptions}</select></label>
                </div>
                <label class="nmv2-field"><span>Explicit image mappings (JSON array: label + assetId)</span><textarea rows="3" class="nmv2-textarea" data-setting="${escapeHtml(path)}.imageMappings" data-setting-type="json">${escapeHtml(JSON.stringify(mappings, null, 2))}</textarea></label>
                ${assets.length ? '<div class="nmv2-hint">Available images: ' + assets.map(asset => escapeHtml(asset.label || asset.assetId)).join(' • ') + '</div>' : '<div class="nmv2-hint">No imported avatar images are associated with this character yet.</div>'}
            </div>`;
    }).join('');
    return `
        <div class="nmv2-section nmv2-ica-view">
            <div class="nmv2-section-title"><span>Inline Character Avatars</span><span class="nmv2-row">${badge(icaSettings?.enabled ? 'ICA enabled' : 'ICA disabled', icaSettings?.enabled ? 'ok' : 'warn')}</span></div>
            <div class="nmv2-hint">ICA decorates rendered chat text only. It never edits saved messages, character cards, or World Info.</div>
            <details class="nmv2-section" open>
                <summary>Global defaults</summary>
                <div class="nmv2-grid">
                    ${renderSettingField(config, { path: 'ica.enabled', label: 'Enable inline character avatars', type: 'boolean' })}
                    ${renderSettingField(config, { path: 'ica.displayFrequency', label: 'Display frequency', type: 'select', options: ['every', 'first', 'once-per-message', 'every-nth', 'active_scene'], optionLabels: { every: 'Every mention', first: 'First mention per character', 'once-per-message': 'Once per message', 'every-nth': 'Every Nth mention', active_scene: 'Active scene characters only' } })}
                    ${renderSettingField(config, { path: 'ica.everyNth', label: 'Every Nth mention', type: 'number', min: 1, max: 100 })}
                    ${renderSettingField(config, { path: 'ica.messageScope', label: 'Message source', type: 'select', options: ['both', 'assistant', 'user'], optionLabels: { both: 'AI and user messages', assistant: 'AI messages only', user: 'User messages only' } })}
                    ${renderSettingField(config, { path: 'ica.avatarSize', label: 'Default avatar size (px)', type: 'number', min: 8, max: 1024, step: 1 })}
                    ${renderSettingField(config, { path: 'ica.avatarShape', label: 'Avatar shape', type: 'select', options: ['circle', 'rounded', 'square'] })}
                    ${renderSettingField(config, { path: 'ica.nameMatch', label: 'Recognize character names by', type: 'select', options: ['first', 'full', 'last', 'first-and-full', 'first-and-last', 'all', 'aliases-only'] })}
                    ${renderSettingField(config, { path: 'ica.caseSensitive', label: 'Case-sensitive name matching', type: 'boolean' })}
                    ${renderSettingField(config, { path: 'ica.exactWordMatch', label: 'Require exact word boundaries', type: 'boolean' })}
                    ${renderSettingField(config, { path: 'ica.defaultAvatarsOnly', label: 'Use default avatars only', type: 'boolean' })}
                    ${renderSettingField(config, { path: 'ica.variantStrategy', label: 'Avatar variant mode', type: 'select', options: ['default', 'alt', 'auto'] })}
                    ${renderSettingField(config, { path: 'ica.variantMode', label: 'Default mapped image label', type: 'text' })}
                </div>
                <label class="nmv2-field"><span>Auto-switch keywords (comma separated)</span><textarea class="nmv2-textarea" rows="2" data-setting="ica.intimacyKeywords" data-setting-type="string">${escapeHtml(icaSettings?.intimacyKeywords || '')}</textarea></label>
                <div class="nmv2-hint">Size is a single square measurement. Values up to 1024px are supported; there are no separate global width and height controls.</div>
            </details>
            <div class="nmv2-row">
                <button type="button" class="nmv2-btn" data-action="sync-lorebook">Sync Lorebook</button>
                <button type="button" class="nmv2-btn" data-action="refresh-ica">Refresh ICA</button>
                <button type="button" class="nmv2-btn" data-action="nav" data-nav="tools">Open Maintenance Tools</button>
            </div>
            <div class="nmv2-section-title"><span>Per-character configuration</span></div>
            ${characterEditors || '<div class="nmv2-empty">Import an ICA package containing character avatar images to configure characters and their image mappings.</div>'}
            ${icaJson ? '<details class="nmv2-settings-subsection"><summary>Current ICA configuration</summary><pre class="nmv2-pre">' + escapeHtml(icaJson) + '</pre></details>' : ''}
            <div class="nmv2-section-title"><span>Imported ICA assets</span><span class="nmv2-row">${badge(String(icaAssets.length) + ' images', icaAssets.length ? 'ok' : 'muted')}</span></div>
            ${icaAssets.length ? '<div class="nmv2-list">' + icaAssets.map(asset => '<div class="nmv2-card"><div class="nmv2-row-between"><span class="nmv2-card-title">' + escapeHtml(asset.label || asset.assetId || 'ICA image') + '</span>' + badge(asset.assetType || 'image', 'muted') + '</div><div class="nmv2-hint">' + escapeHtml([asset.category, asset.characterName, asset.mimeType, asset.size ? Math.round(asset.size / 1024) + ' KB' : ''].filter(Boolean).join(' • ')) + '</div></div>').join('') + '</div>' : '<div class="nmv2-empty">No ICA package images imported for this chat yet. Use Import JSON / NIF / ICA ZIP in Maintenance Tools.</div>'}
        </div>`;
}

export function renderMain(state, ctx) {
    if (state.nav === 'dashboard') return renderDashboard(ctx);
    if (VIEW_LABELS[state.nav]) {
        return `${renderViewControls(state, ctx.view)}<div data-region="view-content">${renderViewContent(ctx.view, state)}</div>`;
    }
    if (state.nav === 'records') {
        return `${renderRecordsFilters(state, ctx.doc)}<div class="nmv2-split"><div data-region="records-list">${renderRecordsList(ctx.filteredRecords, ctx.filteredTotal, state)}</div><div data-region="record-inspector">${renderRecordInspector(ctx.selectedRecord, ctx.doc, state)}</div></div><div data-region="record-editor">${state.editingRecordId !== null || state.editingRecordType ? renderRecordEditor(ctx.editingRecord, state.editingRecordType, ctx.doc, state) : ''}</div>`;
    }
    if (state.nav === 'wkw') {
        return `
            <div class="nmv2-section">
                <div class="nmv2-section-title"><span>Who Knows What — Character Knowledge</span><span class="nmv2-row"><button type="button" class="nmv2-btn nmv2-btn-primary" data-action="wkw-new">New WKW Entry</button></span></div>
                <label class="nmv2-field"><span>Search WKW entries</span><input type="search" class="nmv2-input" data-filter="wkw-search" value="${escapeHtml(state.wkwSearch || '')}" placeholder="Search facts, knownBy, unknownTo..."></label>
            </div>
            <div data-region="wkw-editor">${renderWkwEditor(ctx.wkwEditingRecord, state)}</div>
            <div data-region="wkw-list">${renderWkwList(ctx.wkwRecords, state)}</div>`;
    }
    if (state.nav === 'settings') return renderSettings(ctx.config, ctx.ai);
    if (state.nav === 'ica') return renderIca(ctx);
    if (state.nav === 'tools') return renderTools(ctx);
    return renderDashboard(ctx);
}
