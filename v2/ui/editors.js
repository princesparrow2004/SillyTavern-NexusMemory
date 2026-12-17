import {
    KNOWLEDGE_STATES,
    LIFECYCLE_STATES,
    PROTECTION_LEVELS,
    RECORD_TYPE_LABELS,
    RECORD_TYPES,
    RELATIONSHIP_DIRECTIONS,
    TRUTH_STATUSES,
} from '../domain/canonical/constants.js';
import { ENTITY_TYPES } from '../domain/identity/constants.js';
import { getByPath, isPlainObject } from '../core/validation.js';
import {
    escapeHtml,
    formatValue,
    parseAnyInput,
    parseJsonInput,
    parseListInput,
    parseNumberInput,
    safeJson,
    setPathValue,
} from './utils.js';

export const EDITOR_TYPE_LABELS = RECORD_TYPE_LABELS;
export const EDITOR_RECORD_TYPES = RECORD_TYPES;

const COMMON_FIELDS = [
    { path: 'scope.kind', label: 'Scope kind', kind: 'select', options: ['story', 'chat', 'global', 'custom'], section: 'common' },
    { path: 'scope.id', label: 'Scope / story id', kind: 'text', section: 'common', placeholder: 'Current chat id' },
    { path: 'scope.shared', label: 'Explicitly shared global scope', kind: 'checkbox', section: 'common' },
    { path: 'confidence', label: 'Confidence (0–1)', kind: 'number', min: 0, max: 1, step: 0.05, section: 'common' },
    { path: 'lifecycle.status', label: 'Lifecycle status', kind: 'select', options: [...LIFECYCLE_STATES], section: 'common' },
    { path: 'protection.level', label: 'Protection level', kind: 'select', options: [...PROTECTION_LEVELS, 'manual', 'pinned'], section: 'protection' },
    { path: 'protection.locked', label: 'Locked', kind: 'checkbox', section: 'protection' },
    { path: 'protection.pinned', label: 'Pinned canon', kind: 'checkbox', section: 'protection' },
    { path: 'temporalValidity.from', label: 'Temporal valid from', kind: 'text', section: 'temporal', placeholder: 'ISO date or story time' },
    { path: 'temporalValidity.to', label: 'Temporal valid to', kind: 'text', section: 'temporal', placeholder: 'ISO date or story time' },
    { path: 'metadata', label: 'Metadata JSON', kind: 'json', section: 'advanced' },
    { path: 'extensions', label: 'Extensions JSON', kind: 'json', section: 'advanced' },
    { path: 'commitments', label: 'Commitments JSON', kind: 'json', section: 'advanced' },
];

const TYPE_FIELDS = {
    entity: [
        { path: 'name', label: 'Name', kind: 'text', required: true, id: 'nm-ed-title' },
        { path: 'entityType', label: 'Entity type', kind: 'select', options: [...ENTITY_TYPES] },
        { path: 'description', label: 'Description', kind: 'textarea' },
        { path: 'aliases', label: 'Aliases', kind: 'list', placeholder: 'Comma-separated' },
        { path: 'titles', label: 'Titles', kind: 'list', placeholder: 'Comma-separated' },
        { path: 'pronouns', label: 'Pronouns', kind: 'list', placeholder: 'Comma-separated' },
        { path: 'references', label: 'References', kind: 'list', placeholder: 'Comma-separated' },
        { path: 'classification.source', label: 'Classification source', kind: 'select', options: ['explicit', 'inferred', 'user', 'migration', 'default', 'merge'] },
        { path: 'classification.confidence', label: 'Classification confidence', kind: 'number', min: 0, max: 1, step: 0.05 },
        { path: 'classification.label', label: 'Classification label', kind: 'text' },
        { path: 'attributes', label: 'Attributes JSON', kind: 'json' },
    ],
    fact: [
        { path: 'statement', label: 'Statement', kind: 'textarea', required: true, id: 'nm-ed-title' },
        { path: 'subjectId', label: 'Subject entity id', kind: 'entityRef' },
        { path: 'predicate', label: 'Predicate', kind: 'text' },
        { path: 'value', label: 'Value (JSON or text)', kind: 'any' },
        { path: 'qualifiers', label: 'Qualifiers JSON', kind: 'json' },
    ],
    event: [
        { path: 'title', label: 'Title', kind: 'text', required: true, id: 'nm-ed-title' },
        { path: 'description', label: 'Description', kind: 'textarea' },
        { path: 'participants', label: 'Participant entity ids', kind: 'list', placeholder: 'Comma-separated entity ids' },
        { path: 'locationId', label: 'Location entity id', kind: 'entityRef' },
        { path: 'occurredAt', label: 'Occurred at', kind: 'text', placeholder: 'ISO date or story time' },
        { path: 'sequence', label: 'Sequence', kind: 'number' },
        { path: 'outcome', label: 'Outcome', kind: 'textarea' },
        { path: 'causes', label: 'Cause event ids', kind: 'list' },
        { path: 'effects', label: 'Effect event ids', kind: 'list' },
    ],
    relationship: [
        { path: 'fromId', label: 'From entity id', kind: 'entityRef', required: true },
        { path: 'toId', label: 'To entity id', kind: 'entityRef', required: true },
        { path: 'relationshipType', label: 'Relationship type', kind: 'text', required: true, id: 'nm-ed-title' },
        { path: 'description', label: 'Description', kind: 'textarea' },
        { path: 'strength', label: 'Strength', kind: 'number', step: 0.05 },
        { path: 'direction', label: 'Direction', kind: 'select', options: [...RELATIONSHIP_DIRECTIONS] },
        { path: 'since', label: 'Since', kind: 'text' },
        { path: 'until', label: 'Until', kind: 'text' },
    ],
    knowledge_claim: [
        { path: 'claim', label: 'Claim', kind: 'textarea', required: true, id: 'nm-ed-title' },
        { path: 'subjectId', label: 'Subject entity id', kind: 'entityRef' },
        { path: 'holderId', label: 'Holder entity id', kind: 'entityRef' },
        { path: 'knowledgeState', label: 'Knowledge state', kind: 'select', options: [...KNOWLEDGE_STATES] },
        { path: 'truthStatus', label: 'Truth status', kind: 'select', options: [...TRUTH_STATUSES] },
        { path: 'relatedRecordIds', label: 'Related record ids', kind: 'list' },
        { path: 'epistemicScope', label: 'Epistemic scope', kind: 'text' },
        { path: 'extensions.wkw.fact', label: 'WKW fact', kind: 'textarea', section: 'knowledge' },
        { path: 'extensions.wkw.knownBy', label: 'Known by', kind: 'list', section: 'knowledge', placeholder: 'Comma-separated names' },
        { path: 'extensions.wkw.unknownTo', label: 'Unknown to', kind: 'list', section: 'knowledge', placeholder: 'Comma-separated names' },
        { path: 'extensions.wkw.suspectedBy', label: 'Suspected by', kind: 'list', section: 'knowledge' },
        { path: 'extensions.wkw.hidingFrom', label: 'Hiding from', kind: 'list', section: 'knowledge' },
        { path: 'extensions.wkw.falseBeliefs', label: 'False beliefs JSON', kind: 'json', section: 'knowledge' },
        { path: 'extensions.wkw.characterStates', label: 'Character states JSON', kind: 'json', section: 'knowledge' },
        { path: 'extensions.wkw.publicStatus', label: 'Public status', kind: 'text', section: 'knowledge' },
    ],
    state: [
        { path: 'subjectId', label: 'Subject entity id', kind: 'entityRef', required: true },
        { path: 'stateType', label: 'State type', kind: 'text', required: true, id: 'nm-ed-title' },
        { path: 'value', label: 'Value (JSON or text)', kind: 'any' },
        { path: 'description', label: 'Description', kind: 'textarea' },
        { path: 'since', label: 'Since', kind: 'text' },
        { path: 'until', label: 'Until', kind: 'text' },
        { path: 'previousStateId', label: 'Previous state id', kind: 'recordRef' },
    ],
    rule: [
        { path: 'name', label: 'Name', kind: 'text', required: true, id: 'nm-ed-title' },
        { path: 'description', label: 'Description', kind: 'textarea' },
        { path: 'ruleType', label: 'Rule type', kind: 'text' },
        { path: 'conditions', label: 'Conditions JSON', kind: 'json' },
        { path: 'effects', label: 'Effects JSON', kind: 'json' },
        { path: 'appliesToIds', label: 'Applies to entity ids', kind: 'list' },
        { path: 'enforcement', label: 'Enforcement', kind: 'text' },
        { path: 'exceptions', label: 'Exceptions JSON', kind: 'json' },
    ],
    recap: [
        { path: 'title', label: 'Title', kind: 'text', id: 'nm-ed-title' },
        { path: 'summary', label: 'Summary', kind: 'textarea', required: true },
        { path: 'messageRange.from', label: 'Message range from', kind: 'number' },
        { path: 'messageRange.to', label: 'Message range to', kind: 'number' },
        { path: 'sourceMessageIds', label: 'Source message ids', kind: 'list' },
        { path: 'actorIds', label: 'Actor entity ids', kind: 'list' },
        { path: 'eventIds', label: 'Event ids', kind: 'list' },
        { path: 'factIds', label: 'Fact ids', kind: 'list' },
        { path: 'sequence', label: 'Sequence', kind: 'number' },
    ],
    chapter: [
        { path: 'title', label: 'Title', kind: 'text', id: 'nm-ed-title' },
        { path: 'summary', label: 'Summary', kind: 'textarea', required: true },
        { path: 'recapIds', label: 'Recap ids', kind: 'list' },
        { path: 'eventIds', label: 'Event ids', kind: 'list' },
        { path: 'sequence', label: 'Sequence', kind: 'number' },
        { path: 'tags', label: 'Tags', kind: 'list' },
        { path: 'messageRange.from', label: 'Message range from', kind: 'number' },
        { path: 'messageRange.to', label: 'Message range to', kind: 'number' },
    ],
};

export function getEditorFields(type) {
    const typeFields = TYPE_FIELDS[type] || [];
    return [...typeFields, ...COMMON_FIELDS];
}

function fieldValue(record, field) {
    const value = getByPath(record, field.path);
    if (field.kind === 'checkbox') return Boolean(value);
    if (field.kind === 'json') return value === undefined ? '' : safeJson(value);
    if (field.kind === 'list') return Array.isArray(value) ? value.join(', ') : (value ?? '');
    if (field.kind === 'number') return Number.isFinite(value) ? String(value) : '';
    if (field.kind === 'any') return value === undefined || value === null ? '' : (typeof value === 'string' ? value : safeJson(value));
    return value === undefined || value === null ? '' : String(value);
}

function renderField(record, field) {
    const value = fieldValue(record, field);
    const label = escapeHtml(field.label);
    const path = escapeHtml(field.path);
    const idAttr = field.id ? ` id="${escapeHtml(field.id)}"` : '';
    const help = field.help ? `<span class="nmv2-hint">${escapeHtml(field.help)}</span>` : '';
    if (field.kind === 'checkbox') {
        return `<label class="nmv2-check"><input type="checkbox" data-field="${path}"${idAttr} ${value ? 'checked' : ''}><span>${label}</span></label>${help}`;
    }
    if (field.kind === 'select') {
        const options = (field.options || []).map(option => {
            const optionValue = String(option);
            const selected = optionValue === String(value) ? ' selected' : '';
            return `<option value="${escapeHtml(optionValue)}"${selected}>${escapeHtml(optionValue)}</option>`;
        }).join('');
        return `<label class="nmv2-field"><span>${label}</span><select class="nmv2-select" data-field="${path}"${idAttr}>${options}</select>${help}</label>`;
    }
    if (field.kind === 'textarea' || field.kind === 'json') {
        const cls = field.kind === 'json' ? 'nmv2-textarea nmv2-mono' : 'nmv2-textarea';
        return `<label class="nmv2-field"><span>${label}</span><textarea class="${cls}" data-field="${path}"${idAttr} placeholder="${escapeHtml(field.placeholder || '')}">${escapeHtml(value)}</textarea>${help}</label>`;
    }
    if (field.kind === 'number') {
        const min = Number.isFinite(field.min) ? ` min="${field.min}"` : '';
        const max = Number.isFinite(field.max) ? ` max="${field.max}"` : '';
        const step = Number.isFinite(field.step) ? ` step="${field.step}"` : '';
        return `<label class="nmv2-field"><span>${label}</span><input type="number" class="nmv2-input" data-field="${path}"${idAttr} value="${escapeHtml(value)}"${min}${max}${step}>${help}</label>`;
    }
    if (field.kind === 'entityRef' || field.kind === 'recordRef') {
        const listId = field.kind === 'entityRef' ? 'nmv2-entity-list' : 'nmv2-record-list';
        return `<label class="nmv2-field"><span>${label}</span><input type="text" class="nmv2-input" data-field="${path}"${idAttr} value="${escapeHtml(value)}" list="${listId}" placeholder="${escapeHtml(field.placeholder || '')}">${help}</label>`;
    }
    if (field.kind === 'any') {
        return `<label class="nmv2-field"><span>${label}</span><textarea class="nmv2-textarea nmv2-mono" data-field="${path}"${idAttr} placeholder="${escapeHtml(field.placeholder || 'JSON or plain text')}">${escapeHtml(value)}</textarea>${help}</label>`;
    }
    return `<label class="nmv2-field"><span>${label}</span><input type="text" class="nmv2-input" data-field="${path}"${idAttr} value="${escapeHtml(value)}" placeholder="${escapeHtml(field.placeholder || '')}">${help}</label>`;
}

function renderFieldGroup(record, fields, { title = '', open = true, className = '' } = {}) {
    if (!fields.length) return '';
    const body = fields.map(field => renderField(record, field)).join('');
    if (!title) return `<div class="nmv2-grid ${className}">${body}</div>`;
    return `<details class="nmv2-section" ${open ? 'open' : ''}><summary>${escapeHtml(title)}</summary><div class="nmv2-grid ${className}">${body}</div></details>`;
}

export function renderRecordEditorFields(record, type, doc = null) {
    const safeRecord = isPlainObject(record) ? record : {};
    const fields = getEditorFields(type);
    const typeFields = fields.filter(field => !field.section);
    const commonFields = fields.filter(field => field.section === 'common');
    const protectionFields = fields.filter(field => field.section === 'protection');
    const temporalFields = fields.filter(field => field.section === 'temporal');
    const knowledgeFields = fields.filter(field => field.section === 'knowledge');
    const advancedFields = fields.filter(field => field.section === 'advanced');
    const entities = Array.isArray(doc?.records) ? doc.records.filter(item => item.type === 'entity') : [];
    const records = Array.isArray(doc?.records) ? doc.records : [];
    const entityOptions = entities.map(entity => `<option value="${escapeHtml(entity.id)}">${escapeHtml(entity.name || entity.id)}</option>`).join('');
    const recordOptions = records.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(`${item.type}: ${item.id}`)}</option>`).join('');
    return `
        <datalist id="nmv2-entity-list">${entityOptions}</datalist>
        <datalist id="nmv2-record-list">${recordOptions}</datalist>
        ${renderFieldGroup(safeRecord, typeFields, { title: `${EDITOR_TYPE_LABELS[type] || type} fields`, open: true })}
        ${renderFieldGroup(safeRecord, commonFields, { title: 'Scope, confidence & lifecycle', open: true })}
        ${renderFieldGroup(safeRecord, protectionFields, { title: 'Protection', open: true })}
        ${renderFieldGroup(safeRecord, temporalFields, { title: 'Temporal validity', open: true })}
        ${renderFieldGroup(safeRecord, knowledgeFields, { title: 'Character knowledge boundaries', open: true })}
        ${renderFieldGroup(safeRecord, advancedFields, { title: 'Advanced JSON', open: false })}
    `;
}

function readFieldValue(element, field) {
    if (!element) return undefined;
    if (field.kind === 'checkbox') return Boolean(element.checked);
    const raw = element.value;
    if (field.kind === 'number') return parseNumberInput(raw, { fallback: undefined });
    if (field.kind === 'list') return parseListInput(raw);
    if (field.kind === 'json') return parseJsonInput(raw, { fallback: undefined, label: field.label });
    if (field.kind === 'any') return parseAnyInput(raw);
    if (field.kind === 'entityRef' || field.kind === 'recordRef') return String(raw ?? '').trim();
    return String(raw ?? '');
}

export function parseRecordEditorFields(container, type, { existingRecord = null } = {}) {
    if (!container || typeof container.querySelector !== 'function') throw new Error('Editor container is not available');
    const fields = getEditorFields(type);
    const ordered = [
        ...fields.filter(field => field.path === 'extensions'),
        ...fields.filter(field => field.path !== 'extensions'),
    ];
    const changes = {};
    for (const field of ordered) {
        const element = container.querySelector(`[data-field="${field.path}"]`);
        if (!element) continue;
        const value = readFieldValue(element, field);
        if (value === undefined) continue;
        if (field.kind === 'json' && value === undefined) continue;
        setPathValue(changes, field.path, value);
    }
    if (changes.messageRange && isPlainObject(changes.messageRange)) {
        if (!Number.isFinite(changes.messageRange.from) || !Number.isFinite(changes.messageRange.to)) {
            delete changes.messageRange;
        }
    }
    if (changes.scope && isPlainObject(changes.scope)) {
        if (changes.scope.kind === 'global') {
            changes.scope.shared = Boolean(changes.scope.shared);
        }
    }
    if (existingRecord && changes.scope && isPlainObject(changes.scope)) {
        const existingScope = isPlainObject(existingRecord.scope) ? existingRecord.scope : {};
        changes.scope = {
            ...existingScope,
            ...changes.scope,
            metadata: isPlainObject(existingScope.metadata) ? existingScope.metadata : {},
        };
    }
    return changes;
}

export function renderEditorTypeOptions(selectedType, { disabled = false } = {}) {
    return RECORD_TYPES.map(type => `<option value="${escapeHtml(type)}"${type === selectedType ? ' selected' : ''}>${escapeHtml(EDITOR_TYPE_LABELS[type] || type)}</option>`).join('');
}

export function describeRecordFieldValue(value) {
    return formatValue(value);
}
