import { ErrorCodes, NexusError } from '../core/errors.js';
import { deepClone, deepMerge, getByPath, isPlainObject, setByPath } from '../core/validation.js';
import { ESTABLISHED_EVIDENCE_KINDS, UNCONFIRMED_EVIDENCE_KINDS } from '../ingestion/constants.js';
import { computeEpistemic, getEvidenceProfile, mergeEvidence } from '../ingestion/evidence.js';
import {
    evidenceRefsFrom,
    evidenceSignature,
    isoNow,
    normalizeEvidenceList,
    resolveCharacter,
    uniqueStrings,
} from '../epistemic/state.js';
import {
    buildStoryCharacterContext,
    filterRecordsByStory,
    getRecordStoryScope,
    getStoryRecord,
    getStoryScenes,
    getStoryTimeline,
    getStoryWkwRecords,
    normalizeStoryScope,
    searchStoryRecords,
    verifyStoryIsolation,
} from './story-isolation.js';

function hashString(input) {
    let hash = 0x811c9dc5;
    const text = String(input);
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

function makeDecisionId(recordId, operation, evidenceList, proposed, extra = '') {
    return `rec_${hashString(`${recordId}|${operation}|${evidenceSignature(evidenceList)}|${JSON.stringify(proposed)}|${extra}`)}`;
}

function maxConfidence(evidenceList) {
    return evidenceList.reduce((max, item) => Math.max(max, Number.isFinite(item.confidence) ? item.confidence : 0), 0);
}

function valuesEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

function getProtectionState(record) {
    const reconciliation = isPlainObject(record?.extensions?.reconciliation) ? record.extensions.reconciliation : {};
    const fieldLocks = new Set();
    if (isPlainObject(reconciliation.fieldLocks)) {
        for (const key of Object.keys(reconciliation.fieldLocks)) fieldLocks.add(key);
    }
    if (Array.isArray(record?.protection?.lockedFields)) {
        for (const field of record.protection.lockedFields) if (typeof field === 'string' && field) fieldLocks.add(field);
    }
    const manualProtected = record?.protection?.manual === true
        || record?.protection?.level === 'manual'
        || record?.protection?.level === 'locked'
        || reconciliation.manualProtected === true;
    const pinnedProtected = record?.protection?.pinned === true
        || record?.protection?.level === 'canon'
        || record?.protection?.level === 'pinned'
        || reconciliation.pinned === true;
    return { fieldLocks, manualProtected, pinnedProtected };
}

function applyFieldsToRecord(record, fields) {
    const candidate = deepClone(record);
    for (const [path, value] of Object.entries(fields)) {
        if (path === 'extensions' && isPlainObject(value)) {
            candidate.extensions = deepMerge(isPlainObject(candidate.extensions) ? candidate.extensions : {}, value);
        } else {
            setByPath(candidate, path, deepClone(value));
        }
    }
    return candidate;
}

function buildChangesFromFields(fields) {
    const changes = {};
    for (const [path, value] of Object.entries(fields)) {
        if (path === 'extensions' && isPlainObject(value)) {
            changes.extensions = deepMerge(isPlainObject(changes.extensions) ? changes.extensions : {}, value);
        } else {
            setByPath(changes, path, deepClone(value));
        }
    }
    return changes;
}

function mergeConflictList(existing, incoming) {
    const list = Array.isArray(existing) ? [...existing] : [];
    for (const conflict of Array.isArray(incoming) ? incoming : []) {
        if (!isPlainObject(conflict)) continue;
        const id = conflict.id || `conflict_${hashString(JSON.stringify(conflict))}`;
        const entry = { ...deepClone(conflict), id };
        const index = list.findIndex(item => item?.id === id);
        if (index >= 0) list[index] = entry;
        else list.push(entry);
    }
    return list;
}

function buildDecision({ id, at, operation, recordId, previousValues, proposedValues, evidenceRefs, evidenceKinds, conflicts, protectionRulesApplied, decision, confidence, unresolvedQuestions, revisionRefs, reason, actor, explanation, applied }) {
    return {
        id,
        at,
        operation,
        recordId,
        previousValues: deepClone(previousValues || {}),
        proposedValues: deepClone(proposedValues || {}),
        evidence: evidenceRefs || [],
        evidenceKinds: evidenceKinds || [],
        conflicts: deepClone(conflicts || []),
        protectionRulesApplied: protectionRulesApplied || [],
        decision,
        confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0,
        unresolvedQuestions: unresolvedQuestions || [],
        revisionRefs: revisionRefs || null,
        reason: reason || '',
        actor: actor || 'system',
        explanation: explanation || '',
        applied: Boolean(applied),
    };
}

function resultFromDecision(decision, extra = {}) {
    return {
        decisionId: decision.id,
        recordId: decision.recordId,
        operation: decision.operation,
        affectedRecords: extra.affectedRecords || [],
        previousValues: deepClone(decision.previousValues || {}),
        proposedValues: deepClone(decision.proposedValues || {}),
        evidence: [...(decision.evidence || [])],
        conflicts: deepClone(decision.conflicts || []),
        protectionRulesApplied: [...(decision.protectionRulesApplied || [])],
        decision: decision.decision,
        confidence: decision.confidence,
        unresolvedQuestions: [...(decision.unresolvedQuestions || [])],
        revisionHistory: decision.revisionRefs ? [deepClone(decision.revisionRefs)] : [],
        reason: decision.reason,
        explanation: decision.explanation,
        applied: Boolean(decision.applied),
        establishedTruth: Boolean(extra.establishedTruth),
        ...extra,
    };
}

export class CanonReconciliationEngine {
    constructor({ canonical, identity, ingestion = null, wkw = null, epistemic = null, temporal = null, scene = null, logger = null, events = null, clock = Date.now } = {}) {
        if (!canonical) throw new NexusError('Canonical model service is required', { code: ErrorCodes.VALIDATION_ERROR });
        if (!identity) throw new NexusError('Entity identity service is required', { code: ErrorCodes.VALIDATION_ERROR });
        this.canonical = canonical;
        this.identity = identity;
        this.ingestion = ingestion;
        this.wkw = wkw;
        this.epistemic = epistemic;
        this.temporal = temporal;
        this.scene = scene;
        this.logger = logger;
        this.events = events;
        this.clock = clock;
    }

    _getRecord(doc, recordId) {
        const record = this.canonical.getRecordById(doc, recordId);
        if (!record) throw new NexusError(`Record "${recordId}" was not found`, { code: ErrorCodes.VALIDATION_ERROR, details: { recordId } });
        return record;
    }

    _replaceRecord(doc, record) {
        const index = doc.records.findIndex(item => item.id === record.id);
        if (index >= 0) doc.records[index] = record;
        else doc.records.push(record);
    }

    _validate(doc) {
        const validation = this.canonical.validateCanonicalDocument(doc);
        if (!validation.ok) {
            throw new NexusError('Reconciliation produced an invalid canonical document', {
                code: ErrorCodes.VALIDATION_ERROR,
                details: { errors: validation.errors },
            });
        }
        return doc;
    }

    _appendDecisionToRecord(doc, recordId, decision, { now, reason }) {
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this.canonical.getRecordById(workingDoc, recordId);
        if (!record) return { doc: workingDoc, record: null };
        const reconciliation = isPlainObject(record.extensions?.reconciliation) ? deepClone(record.extensions.reconciliation) : {};
        const decisions = Array.isArray(reconciliation.decisions) ? [...reconciliation.decisions] : [];
        if (decisions.some(item => item?.id === decision.id)) return { doc: workingDoc, record };
        decisions.push(deepClone(decision));
        reconciliation.decisions = decisions;
        reconciliation.conflicts = mergeConflictList(reconciliation.conflicts, decision.conflicts);
        reconciliation.lastDecisionId = decision.id;
        const updated = this.canonical.updateRecord(record, {
            extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), reconciliation },
        }, { now, reason: reason || decision.operation, changedBy: decision.actor || 'reconciliation' });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return { doc: workingDoc, record: updated };
    }

    reconcileRecord(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        const operation = params.operation || 'update';
        const proposed = isPlainObject(params.proposed) ? params.proposed : {};
        const actor = params.actor || 'system';
        const evidenceList = params.evidence !== undefined ? normalizeEvidenceList(params.evidence) : [];
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const evidenceKinds = uniqueStrings(evidenceList.map(item => item.kind));
        const confidence = Number.isFinite(params.confidence) ? Math.min(1, Math.max(0, params.confidence)) : (maxConfidence(evidenceList) || 0.8);
        const decisionId = makeDecisionId(record.id, operation, evidenceList, proposed, `${actor}|${params.deliberate ? 'deliberate' : ''}`);
        const existingReconciliation = isPlainObject(record.extensions?.reconciliation) ? record.extensions.reconciliation : {};
        const existingDecision = Array.isArray(existingReconciliation.decisions)
            ? existingReconciliation.decisions.find(item => item?.id === decisionId)
            : null;
        if (existingDecision) {
            return { doc: workingDoc, result: resultFromDecision(existingDecision, { retried: true, applied: false }) };
        }

        const scope = getRecordStoryScope(record);
        if (!scope.valid) {
            const decision = buildDecision({
                id: decisionId,
                at: iso,
                operation,
                recordId: record.id,
                previousValues: {},
                proposedValues: proposed,
                evidenceRefs,
                evidenceKinds,
                conflicts: [{ id: `scope_${decisionId}`, type: 'story_scope', explanation: scope.reason }],
                protectionRulesApplied: ['story_isolation'],
                decision: 'invalid_story_scope',
                confidence: 0,
                unresolvedQuestions: ['Record has missing or invalid story scope; it cannot be reconciled or treated as global.'],
                revisionRefs: { before: record.revision?.number ?? 1, after: record.revision?.number ?? 1 },
                reason: params.reason || '',
                actor,
                explanation: `Reconciliation blocked: ${scope.reason}`,
                applied: false,
            });
            return { doc: workingDoc, result: resultFromDecision(decision) };
        }
        if (proposed.scope !== undefined && !(operation === 'scope_change' && actor === 'user')) {
            const decision = buildDecision({
                id: decisionId,
                at: iso,
                operation,
                recordId: record.id,
                previousValues: { scope: record.scope },
                proposedValues: { scope: proposed.scope },
                evidenceRefs,
                evidenceKinds,
                conflicts: [{ id: `scope_change_${decisionId}`, type: 'story_isolation', explanation: 'Story scope changes require explicit user action.' }],
                protectionRulesApplied: ['story_isolation'],
                decision: 'isolation_blocked',
                confidence: 0,
                unresolvedQuestions: ['Story scope cannot be changed by automatic reconciliation.'],
                revisionRefs: { before: record.revision?.number ?? 1, after: record.revision?.number ?? 1 },
                reason: params.reason || '',
                actor,
                explanation: 'Story scope changes require explicit user action.',
                applied: false,
            });
            return { doc: workingDoc, result: resultFromDecision(decision) };
        }

        const candidate = applyFieldsToRecord(record, proposed);
        const validation = this.canonical.validateRecord(candidate);
        if (!validation.ok) {
            const decision = buildDecision({
                id: decisionId,
                at: iso,
                operation,
                recordId: record.id,
                previousValues: {},
                proposedValues: proposed,
                evidenceRefs,
                evidenceKinds,
                conflicts: [{ id: `validation_${decisionId}`, type: 'validation', errors: validation.errors }],
                protectionRulesApplied: ['integrity'],
                decision: 'rejected_invalid',
                confidence: 0,
                unresolvedQuestions: ['Proposed record failed canonical validation.'],
                revisionRefs: { before: record.revision?.number ?? 1, after: record.revision?.number ?? 1 },
                reason: params.reason || '',
                actor,
                explanation: `Integrity validation failed: ${validation.errors.join('; ')}`,
                applied: false,
            });
            return { doc: workingDoc, result: resultFromDecision(decision) };
        }

        const changedFields = Object.entries(proposed).filter(([path, value]) => !valuesEqual(getByPath(record, path), value));
        if (!changedFields.length && !['disprove', 'supersede'].includes(operation)) {
            const decision = buildDecision({
                id: decisionId,
                at: iso,
                operation,
                recordId: record.id,
                previousValues: {},
                proposedValues: proposed,
                evidenceRefs,
                evidenceKinds,
                conflicts: [],
                protectionRulesApplied: [],
                decision: 'no_change',
                confidence,
                unresolvedQuestions: [],
                revisionRefs: { before: record.revision?.number ?? 1, after: record.revision?.number ?? 1 },
                reason: params.reason || '',
                actor,
                explanation: 'Proposed values match existing record; no update required.',
                applied: false,
            });
            return { doc: workingDoc, result: resultFromDecision(decision) };
        }

        const protection = getProtectionState(record);
        const protectedFields = [];
        const unprotectedFields = [];
        const protectionConflicts = [];
        const protectionRules = [];
        for (const [path, value] of changedFields) {
            let rule = null;
            if (protection.fieldLocks.has(path) || protection.fieldLocks.has(path.split('.')[0])) rule = 'user_field_lock';
            else if (protection.manualProtected) rule = 'manual_protection';
            else if (protection.pinnedProtected) rule = 'pinned_protection';
            if (rule) {
                protectedFields.push([path, value]);
                if (!protectionRules.includes(rule)) protectionRules.push(rule);
                protectionConflicts.push({
                    id: `protection_${decisionId}_${path}`,
                    type: rule,
                    field: path,
                    existingValue: deepClone(getByPath(record, path)),
                    proposedValue: deepClone(value),
                    evidenceRefs,
                    explanation: `Automatic reconciliation prevented for "${path}" by ${rule}.`,
                });
            } else {
                unprotectedFields.push([path, value]);
            }
        }
        if (protectedFields.length && !unprotectedFields.length) {
            const decision = buildDecision({
                id: decisionId,
                at: iso,
                operation,
                recordId: record.id,
                previousValues: Object.fromEntries(protectedFields.map(([path]) => [path, getByPath(record, path)])),
                proposedValues: Object.fromEntries(protectedFields),
                evidenceRefs,
                evidenceKinds,
                conflicts: protectionConflicts,
                protectionRulesApplied: protectionRules,
                decision: 'conflict_preserved',
                confidence,
                unresolvedQuestions: [`Protected field(s) conflict with new evidence: ${protectedFields.map(([path]) => path).join(', ')}`],
                revisionRefs: { before: record.revision?.number ?? 1, after: (record.revision?.number ?? 1) + 1 },
                reason: params.reason || '',
                actor,
                explanation: `New evidence conflicts with protected information; automatic reconciliation was prevented by ${protectionRules.join(', ')}.`,
                applied: false,
            });
            const appended = this._appendDecisionToRecord(workingDoc, record.id, decision, { now, reason: params.reason || operation });
            return { doc: appended.doc, result: resultFromDecision(decision, { affectedRecords: [{ recordId: record.id, type: record.type, previous: decision.previousValues, proposed: decision.proposedValues, appliedFields: [], lifecycle: record.lifecycle?.status || 'active' }] }) };
        }

        const existingProfile = getEvidenceProfile(record);
        const existingEstablished = existingProfile.establishedTruth;
        const existingConfidence = Number.isFinite(record.confidence) ? record.confidence : (existingProfile.confidence || 0);
        const proposedEstablished = evidenceKinds.some(kind => ESTABLISHED_EVIDENCE_KINDS.includes(kind)) && confidence >= 0.6;
        const proposedUnconfirmed = evidenceKinds.length > 0 && evidenceKinds.every(kind => UNCONFIRMED_EVIDENCE_KINDS.includes(kind));
        const userAction = actor === 'user';
        const deliberateRetcon = operation === 'retcon' && (params.deliberate === true || userAction);
        const conflicts = [...protectionConflicts];
        const unresolvedQuestions = [];
        let decisionName = 'updated';
        let applied = true;
        let establishedTruth = proposedEstablished;
        let explanation = '';
        let appliedFields = unprotectedFields;

        if (!evidenceList.length && !(userAction && ['retcon', 'correction', 'disprove', 'supersede'].includes(operation))) {
            decisionName = 'insufficient_evidence';
            applied = false;
            establishedTruth = false;
            conflicts.push({ id: `evidence_${decisionId}`, type: 'missing_evidence', explanation: 'No evidence supplied for reconciliation.' });
            unresolvedQuestions.push('No evidence supplied for reconciliation.');
            explanation = 'Reconciliation requires evidence unless an explicit user canon action is supplied.';
        } else if (operation === 'retcon' && !deliberateRetcon) {
            decisionName = 'unresolved_contradiction';
            applied = false;
            establishedTruth = false;
            conflicts.push({ id: `retcon_${decisionId}`, type: 'retcon_not_deliberate', explanation: 'Retcon requires explicit deliberate user action.' });
            unresolvedQuestions.push('Retcon requires explicit deliberate user action; treated as an unresolved contradiction.');
            explanation = 'A retcon was requested without explicit deliberate user action, so it was not applied.';
        } else if (operation === 'retcon' && deliberateRetcon) {
            decisionName = 'retcon_applied';
            applied = true;
            establishedTruth = true;
            explanation = 'Deliberate user retcon applied; previous values preserved in reconciliation history.';
        } else if (operation === 'correction') {
            if (proposedUnconfirmed && existingEstablished && !userAction) {
                decisionName = 'insufficient_evidence';
                applied = false;
                establishedTruth = false;
                conflicts.push({ id: `correction_${decisionId}`, type: 'unconfirmed_evidence', explanation: 'Unconfirmed evidence cannot override established canon.' });
                unresolvedQuestions.push('Correction evidence is unconfirmed and cannot override established canon.');
                explanation = 'Correction was not applied because the new evidence is unconfirmed.';
            } else {
                decisionName = 'correction_applied';
                applied = true;
                establishedTruth = proposedEstablished || userAction;
                explanation = 'Correction applied with previous values preserved.';
            }
        } else if (operation === 'disprove') {
            if (!proposedEstablished && !userAction) {
                decisionName = 'insufficient_evidence';
                applied = false;
                establishedTruth = false;
                conflicts.push({ id: `disprove_${decisionId}`, type: 'unconfirmed_evidence', explanation: 'Disproving established canon requires established evidence or explicit user action.' });
                unresolvedQuestions.push('Disproof evidence is insufficient.');
                explanation = 'Disproof was not applied because the evidence is insufficient.';
            } else {
                decisionName = 'disproved';
                applied = true;
                establishedTruth = false;
                if (!appliedFields.some(([path]) => path === 'lifecycle' || path === 'lifecycle.status')) {
                    appliedFields = [...appliedFields, ['lifecycle', { ...(isPlainObject(record.lifecycle) ? record.lifecycle : {}), status: 'disproved', changedAt: iso, changedBy: actor, reason: params.reason || 'disproved' }]];
                }
                explanation = 'Claim disproved; previous values preserved.';
            }
        } else if (operation === 'supersede') {
            if (!proposedEstablished && !userAction) {
                decisionName = 'insufficient_evidence';
                applied = false;
                establishedTruth = false;
                conflicts.push({ id: `supersede_${decisionId}`, type: 'unconfirmed_evidence', explanation: 'Superseding established canon requires established evidence or explicit user action.' });
                unresolvedQuestions.push('Supersession evidence is insufficient.');
                explanation = 'Supersession was not applied because the evidence is insufficient.';
            } else {
                decisionName = 'superseded';
                applied = true;
                establishedTruth = false;
                if (!appliedFields.some(([path]) => path === 'lifecycle' || path === 'lifecycle.status')) {
                    appliedFields = [...appliedFields, ['lifecycle', { ...(isPlainObject(record.lifecycle) ? record.lifecycle : {}), status: 'superseded', changedAt: iso, changedBy: actor, reason: params.reason || 'superseded' }]];
                }
                explanation = 'Record superseded; previous values preserved.';
            }
        } else if (existingEstablished && proposedUnconfirmed) {
            decisionName = 'insufficient_evidence';
            applied = false;
            establishedTruth = false;
            conflicts.push({ id: `unconfirmed_${decisionId}`, type: 'unconfirmed_evidence', explanation: 'Unconfirmed evidence cannot override established canon.' });
            unresolvedQuestions.push('New evidence is unconfirmed and cannot override established canon.');
            explanation = 'Automatic reconciliation did not overwrite established canon with unconfirmed evidence.';
        } else if (existingEstablished && proposedEstablished) {
            if (confidence > existingConfidence + 0.05) {
                decisionName = 'superseded';
                applied = true;
                establishedTruth = true;
                conflicts.push({ id: `contradiction_${decisionId}`, type: 'contradiction', resolved: true, existingValue: deepClone(record), proposedValue: deepClone(proposed), explanation: 'Higher-confidence established evidence superseded existing canon.' });
                explanation = 'Higher-confidence established evidence superseded existing canon.';
            } else {
                decisionName = 'conflict_unresolved';
                applied = false;
                establishedTruth = false;
                conflicts.push({ id: `contradiction_${decisionId}`, type: 'contradiction', resolved: false, existingValue: deepClone(record), proposedValue: deepClone(proposed), explanation: 'Conflicting established evidence has insufficient confidence to override existing canon.' });
                unresolvedQuestions.push('Conflicting established evidence requires manual resolution.');
                explanation = 'Conflicting established evidence was preserved without overwriting existing canon.';
            }
        } else if (!existingEstablished && proposedEstablished) {
            decisionName = 'updated';
            applied = true;
            establishedTruth = true;
            explanation = 'Established evidence updated previously unconfirmed canon.';
        } else if (!existingEstablished && !proposedEstablished) {
            if (confidence >= existingConfidence) {
                decisionName = 'updated_uncertain';
                applied = true;
                establishedTruth = false;
                unresolvedQuestions.push('Evidence remains unconfirmed; update is not established truth.');
                explanation = 'Unconfirmed evidence updated unconfirmed canon; uncertainty preserved.';
            } else {
                decisionName = 'insufficient_evidence';
                applied = false;
                establishedTruth = false;
                conflicts.push({ id: `weak_${decisionId}`, type: 'insufficient_evidence', explanation: 'New unconfirmed evidence is weaker than existing evidence.' });
                unresolvedQuestions.push('New evidence is weaker than existing evidence.');
                explanation = 'Reconciliation did not apply weaker unconfirmed evidence.';
            }
        } else {
            decisionName = 'updated';
            applied = true;
            establishedTruth = proposedEstablished;
            explanation = 'Record updated.';
        }

        const previousValues = Object.fromEntries(changedFields.map(([path]) => [path, deepClone(getByPath(record, path))]));
        const proposedValues = Object.fromEntries(changedFields.map(([path, value]) => [path, deepClone(value)]));

        if (!applied) {
            const decision = buildDecision({
                id: decisionId,
                at: iso,
                operation,
                recordId: record.id,
                previousValues,
                proposedValues,
                evidenceRefs,
                evidenceKinds,
                conflicts,
                protectionRulesApplied: protectionRules,
                decision: decisionName,
                confidence,
                unresolvedQuestions,
                revisionRefs: { before: record.revision?.number ?? 1, after: (record.revision?.number ?? 1) + 1 },
                reason: params.reason || '',
                actor,
                explanation,
                applied: false,
            });
            const appended = this._appendDecisionToRecord(workingDoc, record.id, decision, { now, reason: params.reason || operation });
            return {
                doc: appended.doc,
                result: resultFromDecision(decision, {
                    affectedRecords: [{ recordId: record.id, type: record.type, previous: previousValues, proposed: proposedValues, appliedFields: [], lifecycle: record.lifecycle?.status || 'active' }],
                    establishedTruth: false,
                }),
            };
        }

        const changes = buildChangesFromFields(Object.fromEntries(appliedFields));
        const mergedEvidence = evidenceList.reduce((list, evidence) => mergeEvidence(list, evidence), Array.isArray(record.sourceEvidence) ? record.sourceEvidence : []);
        let epistemic = computeEpistemic(mergedEvidence, evidenceList[0]?.kind || 'direct_statement');
        if (userAction && ['retcon', 'correction'].includes(operation) && !evidenceList.length) {
            epistemic = { kind: 'user_confirmed_canon', establishedTruth: true, requiresConfirmation: false, evidenceKinds: ['user_confirmed_canon'], confidence: 1 };
        }
        if (decisionName === 'disproved' || (operation === 'supersede' && decisionName === 'superseded')) epistemic = { ...epistemic, establishedTruth: false };
        const lifecycleStatus = record.lifecycle?.status || 'active';
        if (!changes.lifecycle && ['update', 'correction', 'retcon'].includes(operation) && ['superseded', 'disproved', 'archived', 'expired', 'quarantined'].includes(lifecycleStatus)) {
            changes.lifecycle = { ...(isPlainObject(record.lifecycle) ? record.lifecycle : {}), status: 'active', changedAt: iso, changedBy: actor, reason: params.reason || operation };
        }
        const reconciliation = isPlainObject(record.extensions?.reconciliation) ? deepClone(record.extensions.reconciliation) : {};
        const decisions = Array.isArray(reconciliation.decisions) ? [...reconciliation.decisions] : [];
        const revisionRefs = { before: record.revision?.number ?? 1, after: (record.revision?.number ?? 1) + 1 };
        const decision = buildDecision({
            id: decisionId,
            at: iso,
            operation,
            recordId: record.id,
            previousValues,
            proposedValues,
            evidenceRefs,
            evidenceKinds,
            conflicts,
            protectionRulesApplied: protectionRules,
            decision: decisionName,
            confidence,
            unresolvedQuestions,
            revisionRefs,
            reason: params.reason || '',
            actor,
            explanation,
            applied: true,
        });
        decisions.push(decision);
        reconciliation.decisions = decisions;
        reconciliation.conflicts = mergeConflictList(reconciliation.conflicts, conflicts);
        reconciliation.lastDecisionId = decisionId;
        const extensions = deepMerge(isPlainObject(record.extensions) ? record.extensions : {}, {
            ...(isPlainObject(changes.extensions) ? changes.extensions : {}),
            epistemic,
            reconciliation,
        });
        delete changes.extensions;
        const updated = this.canonical.updateRecord(record, {
            ...changes,
            sourceEvidence: mergedEvidence,
            confidence: epistemic.confidence,
            extensions,
        }, { now, reason: params.reason || operation, changedBy: actor });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return {
            doc: workingDoc,
            result: resultFromDecision(decision, {
                affectedRecords: [{
                    recordId: record.id,
                    type: record.type,
                    previous: previousValues,
                    proposed: proposedValues,
                    appliedFields: appliedFields.map(([path]) => path),
                    lifecycle: updated.lifecycle?.status || 'active',
                }],
                establishedTruth: epistemic.establishedTruth,
            }),
        };
    }

    reconcileAlias(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        if (record.type !== 'entity') throw new NexusError('Alias reconciliation applies only to entity records', { code: ErrorCodes.VALIDATION_ERROR });
        const alias = String(params.alias ?? '').trim();
        if (!alias) throw new NexusError('Alias is required', { code: ErrorCodes.VALIDATION_ERROR });
        const evidenceList = normalizeEvidenceList(params.evidence);
        const evidenceRefs = evidenceRefsFrom(evidenceList);
        const decisionId = makeDecisionId(record.id, 'alias', evidenceList, { alias }, params.actor || 'system');
        const existing = Array.isArray(record.extensions?.reconciliation?.decisions)
            ? record.extensions.reconciliation.decisions.find(item => item?.id === decisionId)
            : null;
        if (existing) return { doc: workingDoc, result: resultFromDecision(existing, { retried: true, applied: false }) };
        const resolved = this.identity.resolveMention(workingDoc, alias);
        if (resolved.status === 'ambiguous') {
            const decision = buildDecision({
                id: decisionId,
                at: isoNow(now),
                operation: 'alias',
                recordId: record.id,
                previousValues: { aliases: record.aliases || [] },
                proposedValues: { alias },
                evidenceRefs,
                evidenceKinds: uniqueStrings(evidenceList.map(item => item.kind)),
                conflicts: [{ id: `alias_${decisionId}`, type: 'ambiguous_identity', candidates: resolved.candidates, explanation: 'Alias matches multiple entities; no merge or alias assignment performed.' }],
                protectionRulesApplied: [],
                decision: 'unresolved_identity',
                confidence: 0.3,
                unresolvedQuestions: ['Alias matches multiple entities and requires manual resolution.'],
                revisionRefs: { before: record.revision?.number ?? 1, after: record.revision?.number ?? 1 },
                reason: params.reason || '',
                actor: params.actor || 'system',
                explanation: 'Ambiguous alias was not applied.',
                applied: false,
            });
            const appended = this._appendDecisionToRecord(workingDoc, record.id, decision, { now, reason: params.reason || 'alias' });
            return { doc: appended.doc, result: resultFromDecision(decision) };
        }
        if (resolved.status === 'resolved' && resolved.entityId !== record.id) {
            const target = this.canonical.getRecordById(workingDoc, resolved.entityId);
            const targetScope = getRecordStoryScope(target);
            const recordScope = getRecordStoryScope(record);
            const sameStory = targetScope.valid && recordScope.valid && ((targetScope.visibility === 'global' && recordScope.visibility === 'global') || (targetScope.visibility === 'story' && recordScope.visibility === 'story' && targetScope.storyId === recordScope.storyId));
            const decision = buildDecision({
                id: decisionId,
                at: isoNow(now),
                operation: 'alias',
                recordId: record.id,
                previousValues: { aliases: record.aliases || [] },
                proposedValues: { alias },
                evidenceRefs,
                evidenceKinds: uniqueStrings(evidenceList.map(item => item.kind)),
                conflicts: [{ id: `alias_${decisionId}`, type: sameStory ? 'alias_conflict' : 'story_isolation', targetId: resolved.entityId, explanation: sameStory ? 'Alias already belongs to another entity; no merge performed.' : 'Alias belongs to an entity in another story; isolation preserved.' }],
                protectionRulesApplied: sameStory ? [] : ['story_isolation'],
                decision: sameStory ? 'conflict_preserved' : 'isolation_blocked',
                confidence: 0.5,
                unresolvedQuestions: [sameStory ? 'Alias belongs to another entity; manual resolution required.' : 'Cross-story alias conflict requires explicit user action.'],
                revisionRefs: { before: record.revision?.number ?? 1, after: (record.revision?.number ?? 1) + 1 },
                reason: params.reason || '',
                actor: params.actor || 'system',
                explanation: sameStory ? 'Alias already belongs to another entity; no merge performed.' : 'Cross-story alias conflict blocked.',
                applied: false,
            });
            const appended = this._appendDecisionToRecord(workingDoc, record.id, decision, { now, reason: params.reason || 'alias' });
            return { doc: appended.doc, result: resultFromDecision(decision) };
        }
        const aliases = uniqueStrings([...(Array.isArray(record.aliases) ? record.aliases : []), alias]);
        return this.reconcileRecord(workingDoc, {
            recordId: record.id,
            operation: 'alias',
            proposed: { aliases },
            evidence: evidenceList,
            reason: params.reason || `Add alias "${alias}"`,
            actor: params.actor || 'system',
            confidence: params.confidence,
            now,
        });
    }

    reconcileDuplicateEntities(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const storyId = String(params.storyId ?? '').trim();
        if (!storyId) {
            return {
                doc,
                result: {
                    decisionId: null,
                    operation: 'duplicate_entities',
                    decision: 'invalid_story_scope',
                    applied: false,
                    confidence: 0,
                    conflicts: [{ type: 'story_scope', explanation: 'Duplicate reconciliation requires an explicit storyId.' }],
                    unresolvedQuestions: ['Story scope is required; records are never matched across stories or defaulted to global.'],
                    affectedRecords: [],
                    previousValues: {},
                    proposedValues: {},
                    evidence: [],
                    protectionRulesApplied: ['story_isolation'],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: 'Duplicate reconciliation requires an explicit story scope.',
                    establishedTruth: false,
                },
            };
        }
        let workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const storyRecords = filterRecordsByStory(workingDoc, storyId, { includeGlobal: false }).filter(record => record.type === 'entity');
        const candidates = this.identity.detectDuplicateEntities(storyRecords, { threshold: params.threshold ?? 0.75 });
        const autoMergeThreshold = params.autoMergeThreshold ?? 0.9;
        const merged = [];
        const review = [];
        const conflicts = [];
        for (const candidate of candidates) {
            const source = this.canonical.getRecordById(workingDoc, candidate.aId);
            const target = this.canonical.getRecordById(workingDoc, candidate.bId);
            if (!source || !target) continue;
            const sourceScope = getRecordStoryScope(source);
            const targetScope = getRecordStoryScope(target);
            const sameStory = sourceScope.valid && targetScope.valid && sourceScope.visibility === 'story' && targetScope.visibility === 'story' && sourceScope.storyId === targetScope.storyId && sourceScope.storyId === storyId;
            if (!sameStory) {
                conflicts.push({ type: 'story_isolation', aId: candidate.aId, bId: candidate.bId, explanation: 'Records belong to different stories or invalid scopes; merge blocked.' });
                continue;
            }
            const sourceProtection = getProtectionState(source);
            const targetProtection = getProtectionState(target);
            const protectedRecord = sourceProtection.manualProtected || sourceProtection.pinnedProtected || targetProtection.manualProtected || targetProtection.pinnedProtected;
            if (candidate.score >= autoMergeThreshold && !candidate.typeConflict && !protectedRecord && params.autoMerge !== false) {
                const sourceResolved = this.identity.resolveEntityId(workingDoc, candidate.aId);
                const targetResolved = this.identity.resolveEntityId(workingDoc, candidate.bId);
                if (sourceResolved === targetResolved) {
                    review.push({ ...candidate, reason: 'already_merged' });
                    continue;
                }
                const mergeResult = this.identity.mergeEntities(workingDoc, candidate.aId, candidate.bId, {
                    now,
                    reason: params.reason || 'duplicate entity reconciliation',
                    mergedBy: params.actor || 'reconciliation',
                    confidence: candidate.score,
                });
                workingDoc = mergeResult;
                merged.push({ sourceId: candidate.aId, targetId: candidate.bId, score: candidate.score });
            } else {
                review.push({ ...candidate, reason: protectedRecord ? 'protected' : (candidate.typeConflict ? 'type_conflict' : 'below_auto_merge_threshold') });
            }
        }
        this._validate(workingDoc);
        const decisionId = makeDecisionId(storyId, 'duplicate_entities', [], { merged, review }, params.actor || 'system');
        const decision = buildDecision({
            id: decisionId,
            at: isoNow(now),
            operation: 'duplicate_entities',
            recordId: null,
            previousValues: {},
            proposedValues: { merged, review },
            evidenceRefs: [],
            evidenceKinds: [],
            conflicts,
            protectionRulesApplied: [],
            decision: merged.length ? 'duplicates_reconciled' : (review.length ? 'review_required' : 'no_change'),
            confidence: candidates.length ? Math.max(...candidates.map(item => item.score)) : 0,
            unresolvedQuestions: review.map(item => `Review duplicate candidate ${item.aId} / ${item.bId} (${item.reason}).`),
            revisionRefs: null,
            reason: params.reason || '',
            actor: params.actor || 'system',
            explanation: merged.length ? `Merged ${merged.length} duplicate entity pair(s) within story "${storyId}".` : 'No duplicate entities were auto-merged.',
            applied: merged.length > 0,
        });
        return {
            doc: workingDoc,
            result: resultFromDecision(decision, {
                affectedRecords: merged.map(item => ({ recordId: item.targetId, type: 'entity', previous: { sourceId: item.sourceId }, proposed: { mergedInto: item.targetId }, appliedFields: ['identity.merge'], lifecycle: 'active' })),
                reviewCandidates: review,
                merged,
            }),
        };
    }

    reconcileDisclosure(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const secretRecord = this._getRecord(workingDoc, params.secretRecordId);
        const evidenceList = normalizeEvidenceList(params.evidence);
        const decisionId = makeDecisionId(secretRecord.id, 'disclosure', evidenceList, {
            disclosureType: params.disclosureType,
            exposedCharacterIds: Array.isArray(params.exposedCharacterIds) ? [...params.exposedCharacterIds].map(String).sort() : params.exposedCharacterIds,
            aspects: Array.isArray(params.aspects) ? [...params.aspects].map(String).sort() : params.aspects,
            publicReveal: params.publicReveal,
        }, params.actor || 'system');
        const existing = Array.isArray(secretRecord.extensions?.reconciliation?.decisions)
            ? secretRecord.extensions.reconciliation.decisions.find(item => item?.id === decisionId)
            : null;
        if (existing) return { doc: workingDoc, result: resultFromDecision(existing, { retried: true, applied: false }) };
        const disclosure = this.epistemic.applyDisclosure(workingDoc, { ...params, now });
        const decision = buildDecision({
            id: decisionId,
            at: isoNow(now),
            operation: 'disclosure',
            recordId: secretRecord.id,
            previousValues: { knownBy: secretRecord.extensions?.wkw?.knownBy || [], unknownTo: secretRecord.extensions?.wkw?.unknownTo || [] },
            proposedValues: { exposedCharacterIds: disclosure.exposedCharacterIds, publicReveal: disclosure.publicReveal },
            evidenceRefs: evidenceRefsFrom(evidenceList),
            evidenceKinds: uniqueStrings(evidenceList.map(item => item.kind)),
            conflicts: [],
            protectionRulesApplied: [],
            decision: 'disclosure_applied',
            confidence: maxConfidence(evidenceList) || 0.8,
            unresolvedQuestions: [],
            revisionRefs: { before: secretRecord.revision?.number ?? 1, after: (secretRecord.revision?.number ?? 1) + 1 },
            reason: params.reason || '',
            actor: params.actor || 'system',
            explanation: 'Secret disclosure applied only to characters supported by disclosure evidence.',
            applied: true,
        });
        const appended = this._appendDecisionToRecord(disclosure.doc, secretRecord.id, decision, { now, reason: params.reason || 'disclosure' });
        return {
            doc: appended.doc,
            result: resultFromDecision(decision, {
                affectedRecords: [
                    { recordId: secretRecord.id, type: 'knowledge_claim', previous: decision.previousValues, proposed: decision.proposedValues, appliedFields: ['extensions.wkw'], lifecycle: 'active' },
                    { recordId: disclosure.disclosureEventId, type: 'event', previous: {}, proposed: { disclosureEventId: disclosure.disclosureEventId }, appliedFields: ['disclosure'], lifecycle: 'active' },
                ],
                disclosureEventId: disclosure.disclosureEventId,
                exposedCharacterIds: disclosure.exposedCharacterIds,
                establishedTruth: false,
            }),
        };
    }

    reconcileKnowledgeCorrection(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.secretRecordId);
        const operation = params.operation || 'correction';
        const evidenceList = normalizeEvidenceList(params.evidence);
        const decisionId = makeDecisionId(record.id, `knowledge_${operation}`, evidenceList, { character: params.character, correction: params.correction, reason: params.reason }, params.actor || 'system');
        const existing = Array.isArray(record.extensions?.reconciliation?.decisions)
            ? record.extensions.reconciliation.decisions.find(item => item?.id === decisionId)
            : null;
        if (existing) return { doc: workingDoc, result: resultFromDecision(existing, { retried: true, applied: false }) };
        let result;
        if (operation === 'retraction') result = this.epistemic.recordRetraction(workingDoc, { ...params, now });
        else if (operation === 'misinformation') result = this.epistemic.recordMisinformation(workingDoc, { ...params, now });
        else if (operation === 'later_discovery') result = this.epistemic.recordLaterDiscovery(workingDoc, { ...params, now });
        else result = this.epistemic.recordCorrection(workingDoc, { ...params, now });
        const decision = buildDecision({
            id: decisionId,
            at: isoNow(now),
            operation: `knowledge_${operation}`,
            recordId: record.id,
            previousValues: { character: params.character },
            proposedValues: { operation, correction: params.correction, reason: params.reason },
            evidenceRefs: evidenceRefsFrom(evidenceList),
            evidenceKinds: uniqueStrings(evidenceList.map(item => item.kind)),
            conflicts: [],
            protectionRulesApplied: [],
            decision: `knowledge_${operation}_applied`,
            confidence: maxConfidence(evidenceList) || 0.8,
            unresolvedQuestions: [],
            revisionRefs: { before: record.revision?.number ?? 1, after: (record.revision?.number ?? 1) + 1 },
            reason: params.reason || '',
            actor: params.actor || 'system',
            explanation: `Character knowledge ${operation} applied while preserving acquisition and disclosure history.`,
            applied: true,
        });
        const appended = this._appendDecisionToRecord(result.doc, record.id, decision, { now, reason: params.reason || operation });
        return {
            doc: appended.doc,
            result: resultFromDecision(decision, {
                affectedRecords: [{ recordId: record.id, type: 'knowledge_claim', previous: decision.previousValues, proposed: decision.proposedValues, appliedFields: ['extensions.wkw.characterStates'], lifecycle: 'active' }],
                establishedTruth: false,
            }),
        };
    }

    reconcileTemporal(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        const operation = params.operation || 'correction';
        const evidenceList = params.evidence !== undefined ? normalizeEvidenceList(params.evidence) : [];
        const decisionId = makeDecisionId(record.id, `temporal_${operation}`, evidenceList, { dimension: params.dimension, value: params.value, chosenValue: params.chosenValue }, params.actor || 'system');
        const existing = Array.isArray(record.extensions?.reconciliation?.decisions)
            ? record.extensions.reconciliation.decisions.find(item => item?.id === decisionId)
            : null;
        if (existing) return { doc: workingDoc, result: resultFromDecision(existing, { retried: true, applied: false }) };
        let result;
        if (operation === 'conflict_resolution') result = this.temporal.resolveTemporalConflict(workingDoc, { ...params, now });
        else if (operation === 'evidence') result = this.temporal.addTemporalEvidence(workingDoc, { ...params, now });
        else if (operation === 'state_expiry') result = this.temporal.expireState(workingDoc, { ...params, now });
        else result = this.temporal.correctRecordTemporal(workingDoc, { ...params, now });
        const decision = buildDecision({
            id: decisionId,
            at: isoNow(now),
            operation: `temporal_${operation}`,
            recordId: record.id,
            previousValues: { temporal: record.extensions?.temporal || null },
            proposedValues: { dimension: params.dimension, value: params.value, chosenValue: params.chosenValue },
            evidenceRefs: evidenceRefsFrom(evidenceList),
            evidenceKinds: uniqueStrings(evidenceList.map(item => item.kind)),
            conflicts: [],
            protectionRulesApplied: [],
            decision: `temporal_${operation}_applied`,
            confidence: maxConfidence(evidenceList) || 0.8,
            unresolvedQuestions: [],
            revisionRefs: { before: record.revision?.number ?? 1, after: (record.revision?.number ?? 1) + 1 },
            reason: params.reason || '',
            actor: params.actor || 'system',
            explanation: `Temporal ${operation} applied while preserving historical temporal revisions.`,
            applied: true,
        });
        const appended = this._appendDecisionToRecord(result.doc, record.id, decision, { now, reason: params.reason || operation });
        return {
            doc: appended.doc,
            result: resultFromDecision(decision, {
                affectedRecords: [{ recordId: record.id, type: record.type, previous: decision.previousValues, proposed: decision.proposedValues, appliedFields: ['extensions.temporal'], lifecycle: result.record?.lifecycle?.status || 'active' }],
                establishedTruth: false,
            }),
        };
    }

    reconcileStateExpiry(doc, params = {}) {
        return this.reconcileTemporal(doc, { ...params, operation: 'state_expiry' });
    }

    assignStoryScope(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        const actor = params.actor || 'system';
        const visibility = params.visibility || 'story';
        if (visibility === 'global' && actor !== 'user') {
            return {
                doc: workingDoc,
                result: {
                    decisionId: null,
                    operation: 'assign_story_scope',
                    recordId: record.id,
                    decision: 'explicit_user_action_required',
                    applied: false,
                    confidence: 0,
                    conflicts: [{ type: 'story_isolation', explanation: 'Promoting canon to global requires explicit user action.' }],
                    unresolvedQuestions: ['Global/shared canon requires explicit user action.'],
                    affectedRecords: [],
                    previousValues: { scope: record.scope },
                    proposedValues: { scope: params },
                    evidence: [],
                    protectionRulesApplied: ['story_isolation'],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: 'Global/shared canon cannot be created automatically.',
                    establishedTruth: false,
                },
            };
        }
        const normalized = normalizeStoryScope({
            storyId: params.storyId,
            owner: params.owner,
            visibility,
            shared: params.shared === true,
            label: params.label,
        });
        if (!normalized.ok) {
            return {
                doc: workingDoc,
                result: {
                    decisionId: null,
                    operation: 'assign_story_scope',
                    recordId: record.id,
                    decision: 'invalid_story_scope',
                    applied: false,
                    confidence: 0,
                    conflicts: [{ type: 'story_scope', explanation: normalized.reason }],
                    unresolvedQuestions: [normalized.reason],
                    affectedRecords: [],
                    previousValues: { scope: record.scope },
                    proposedValues: { scope: params },
                    evidence: [],
                    protectionRulesApplied: ['story_isolation'],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: normalized.reason,
                    establishedTruth: false,
                },
            };
        }
        const decisionId = makeDecisionId(record.id, 'assign_story_scope', [], normalized.scope, actor);
        const existing = Array.isArray(record.extensions?.reconciliation?.decisions)
            ? record.extensions.reconciliation.decisions.find(item => item?.id === decisionId)
            : null;
        if (existing) return { doc: workingDoc, result: resultFromDecision(existing, { retried: true, applied: false }) };
        const decision = buildDecision({
            id: decisionId,
            at: iso,
            operation: 'assign_story_scope',
            recordId: record.id,
            previousValues: { scope: record.scope },
            proposedValues: { scope: normalized.scope },
            evidenceRefs: [],
            evidenceKinds: [],
            conflicts: [],
            protectionRulesApplied: [],
            decision: 'story_scope_assigned',
            confidence: 1,
            unresolvedQuestions: [],
            revisionRefs: { before: record.revision?.number ?? 1, after: (record.revision?.number ?? 1) + 1 },
            reason: params.reason || '',
            actor,
            explanation: `Story scope assigned as ${normalized.scope.kind}.`,
            applied: true,
        });
        const reconciliation = isPlainObject(record.extensions?.reconciliation) ? deepClone(record.extensions.reconciliation) : {};
        reconciliation.decisions = [...(Array.isArray(reconciliation.decisions) ? reconciliation.decisions : []), decision];
        reconciliation.lastDecisionId = decisionId;
        const updated = this.canonical.updateRecord(record, {
            scope: normalized.scope,
            extensions: { ...(isPlainObject(record.extensions) ? record.extensions : {}), reconciliation },
        }, { now, reason: params.reason || 'assign story scope', changedBy: actor });
        this._replaceRecord(workingDoc, updated);
        this._validate(workingDoc);
        return {
            doc: workingDoc,
            result: resultFromDecision(decision, {
                affectedRecords: [{ recordId: record.id, type: record.type, previous: { scope: record.scope }, proposed: { scope: normalized.scope }, appliedFields: ['scope'], lifecycle: updated.lifecycle?.status || 'active' }],
                establishedTruth: false,
            }),
        };
    }

    shareRecordToGlobal(doc, params = {}) {
        if (params.actor !== 'user') {
            return {
                doc,
                result: {
                    decisionId: null,
                    operation: 'share_to_global',
                    recordId: params.recordId || null,
                    decision: 'explicit_user_action_required',
                    applied: false,
                    confidence: 0,
                    conflicts: [{ type: 'story_isolation', explanation: 'Sharing canon to global requires explicit user action.' }],
                    unresolvedQuestions: ['Global/shared canon requires explicit user action.'],
                    affectedRecords: [],
                    previousValues: {},
                    proposedValues: {},
                    evidence: [],
                    protectionRulesApplied: ['story_isolation'],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: 'Story-specific canon is never promoted to global automatically.',
                    establishedTruth: false,
                },
            };
        }
        return this.assignStoryScope(doc, {
            ...params,
            visibility: 'global',
            shared: true,
            actor: 'user',
        });
    }

    copyRecordToStory(doc, params = {}) {
        const now = Number.isFinite(params.now) ? params.now : this.clock();
        const iso = isoNow(now);
        const workingDoc = this.canonical.normalizeCanonicalDocument(doc, { now });
        const record = this._getRecord(workingDoc, params.recordId);
        const targetStoryId = String(params.targetStoryId ?? '').trim();
        if (params.actor !== 'user') {
            return {
                doc: workingDoc,
                result: {
                    decisionId: null,
                    operation: 'copy_to_story',
                    recordId: record.id,
                    decision: 'explicit_user_action_required',
                    applied: false,
                    confidence: 0,
                    conflicts: [{ type: 'story_isolation', explanation: 'Copying canon between stories requires explicit user action.' }],
                    unresolvedQuestions: ['Copying canon between stories requires explicit user action.'],
                    affectedRecords: [],
                    previousValues: {},
                    proposedValues: { targetStoryId },
                    evidence: [],
                    protectionRulesApplied: ['story_isolation'],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: 'Cross-story copy blocked without explicit user action.',
                    establishedTruth: false,
                },
            };
        }
        if (!targetStoryId) {
            return {
                doc: workingDoc,
                result: {
                    decisionId: null,
                    operation: 'copy_to_story',
                    recordId: record.id,
                    decision: 'invalid_story_scope',
                    applied: false,
                    confidence: 0,
                    conflicts: [{ type: 'story_scope', explanation: 'targetStoryId is required.' }],
                    unresolvedQuestions: ['Target story scope is required.'],
                    affectedRecords: [],
                    previousValues: {},
                    proposedValues: {},
                    evidence: [],
                    protectionRulesApplied: ['story_isolation'],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: 'Target story scope is required.',
                    establishedTruth: false,
                },
            };
        }
        const sourceScope = getRecordStoryScope(record);
        if (!sourceScope.valid) {
            return {
                doc: workingDoc,
                result: {
                    decisionId: null,
                    operation: 'copy_to_story',
                    recordId: record.id,
                    decision: 'isolation_blocked',
                    applied: false,
                    confidence: 0,
                    conflicts: [{ type: 'story_isolation', explanation: 'Source record is not accessible from the target story.' }],
                    unresolvedQuestions: ['Cross-story copy requires a source record from the same story or explicitly shared global canon.'],
                    affectedRecords: [],
                    previousValues: { scope: record.scope },
                    proposedValues: { targetStoryId },
                    evidence: [],
                    protectionRulesApplied: ['story_isolation'],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: 'Cross-story copy blocked by story isolation.',
                    establishedTruth: false,
                },
            };
        }
        const copyId = this.canonical.stableId(record.type, `copy:${record.id}:${targetStoryId}`);
        const existingCopy = this.canonical.getRecordById(workingDoc, copyId);
        if (existingCopy) {
            return {
                doc: workingDoc,
                result: {
                    decisionId: makeDecisionId(record.id, 'copy_to_story', [], { targetStoryId }, 'user'),
                    operation: 'copy_to_story',
                    recordId: record.id,
                    decision: 'no_change',
                    applied: false,
                    confidence: 1,
                    conflicts: [],
                    unresolvedQuestions: [],
                    affectedRecords: [{ recordId: copyId, type: record.type, previous: {}, proposed: {}, appliedFields: [], lifecycle: existingCopy.lifecycle?.status || 'active' }],
                    previousValues: {},
                    proposedValues: { targetStoryId },
                    evidence: [],
                    protectionRulesApplied: [],
                    revisionHistory: [],
                    reason: params.reason || '',
                    explanation: 'Copy already exists; no duplicate created.',
                    establishedTruth: false,
                },
            };
        }
        const copyData = deepClone(record);
        copyData.id = copyId;
        copyData.scope = normalizeStoryScope({ storyId: targetStoryId, owner: params.owner || targetStoryId, visibility: 'story' }).scope;
        copyData.revision = { number: 1, createdAt: iso, updatedAt: iso };
        copyData.metadata = { ...(isPlainObject(record.metadata) ? record.metadata : {}), copiedFrom: record.id, copiedAt: iso, copiedBy: 'user' };
        const copy = this.canonical.createRecord(record.type, copyData, { now });
        workingDoc.records.push(copy);
        this._validate(workingDoc);
        const decisionId = makeDecisionId(record.id, 'copy_to_story', [], { targetStoryId }, 'user');
        const decision = buildDecision({
            id: decisionId,
            at: iso,
            operation: 'copy_to_story',
            recordId: record.id,
            previousValues: { scope: record.scope },
            proposedValues: { targetStoryId, copyId },
            evidenceRefs: [],
            evidenceKinds: [],
            conflicts: [],
            protectionRulesApplied: [],
            decision: 'copied_to_story',
            confidence: 1,
            unresolvedQuestions: [],
            revisionRefs: { before: record.revision?.number ?? 1, after: record.revision?.number ?? 1 },
            reason: params.reason || '',
            actor: 'user',
            explanation: `Copied record into story "${targetStoryId}" as a separate record.`,
            applied: true,
        });
        return {
            doc: workingDoc,
            result: resultFromDecision(decision, {
                affectedRecords: [
                    { recordId: record.id, type: record.type, previous: { scope: record.scope }, proposed: { copiedTo: copyId }, appliedFields: [], lifecycle: record.lifecycle?.status || 'active' },
                    { recordId: copyId, type: copy.type, previous: {}, proposed: { scope: copy.scope }, appliedFields: ['scope'], lifecycle: copy.lifecycle?.status || 'active' },
                ],
                establishedTruth: false,
            }),
        };
    }

    getStoryIsolationReport(doc, storyId, options = {}) {
        return verifyStoryIsolation(doc, storyId, options, { epistemic: this.epistemic, temporal: this.temporal });
    }

    filterRecordsByStory(doc, storyId, options = {}) {
        return filterRecordsByStory(doc, storyId, options);
    }

    getStoryRecord(doc, storyId, recordId, options = {}) {
        return getStoryRecord(doc, storyId, recordId, options);
    }

    searchStoryRecords(doc, storyId, query, options = {}) {
        return searchStoryRecords(doc, storyId, query, options);
    }

    getStoryWkwRecords(doc, storyId, options = {}) {
        return getStoryWkwRecords(doc, storyId, options);
    }

    getStoryScenes(doc, storyId, options = {}) {
        return getStoryScenes(doc, storyId, options);
    }

    getStoryTimeline(doc, storyId, options = {}) {
        return getStoryTimeline(doc, storyId, options, { temporal: this.temporal });
    }

    buildStoryCharacterContext(doc, storyId, character, options = {}) {
        return buildStoryCharacterContext(doc, storyId, character, options, { epistemic: this.epistemic });
    }

    verifyStoryIsolation(doc, storyId, options = {}) {
        return verifyStoryIsolation(doc, storyId, options, { epistemic: this.epistemic, temporal: this.temporal });
    }

    getRecordStoryScope(record) {
        return getRecordStoryScope(record);
    }

    dispose() {
        /* no persistent resources */
    }
}
