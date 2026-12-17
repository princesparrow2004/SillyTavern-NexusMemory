function toEpoch(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeTemporalValidity(value = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const validFrom = toEpoch(value.validFrom);
    const validTo = toEpoch(value.validTo);
    if (validFrom !== null && validTo !== null && validTo <= validFrom) {
        throw new RangeError('Temporal validity end must be later than its start');
    }
    return {
        ...value,
        ...(validFrom !== null ? { validFrom: new Date(validFrom).toISOString() } : {}),
        ...(validTo !== null ? { validTo: new Date(validTo).toISOString() } : {}),
        ...(value.observedAt !== undefined ? { observedAt: value.observedAt } : {}),
    };
}

function interval(record) {
    const validity = record?.temporalValidity || {};
    return {
        start: toEpoch(validity.validFrom),
        end: toEpoch(validity.validTo),
    };
}

export class TemporalReconciler {
    compare(existing, incoming, {
        autoClosePriorIntervals = false,
        preserveManualEdits = true,
        protectPinnedCanon = true,
    } = {}) {
        const previous = interval(existing);
        const next = interval(incoming);
        if (previous.start === null && previous.end === null) return { action: 'conflict', reason: 'no-existing-interval' };
        if (next.start === null && next.end === null) return { action: 'conflict', reason: 'no-incoming-interval' };

        if (previous.end !== null && next.start !== null && previous.end <= next.start) {
            return { action: 'coexist', reason: 'non-overlapping-intervals' };
        }
        if (next.end !== null && previous.start !== null && next.end <= previous.start) {
            return { action: 'coexist', reason: 'non-overlapping-intervals' };
        }

        const protectedRecord = (preserveManualEdits && existing.protection?.manual)
            || (protectPinnedCanon && existing.protection?.pinned);
        if (autoClosePriorIntervals === true && previous.start !== null && previous.end === null
            && next.start !== null && next.start > previous.start && !protectedRecord) {
            return {
                action: 'close-existing',
                validTo: new Date(next.start).toISOString(),
                reason: 'later-observation-closes-open-interval',
            };
        }
        return { action: 'conflict', reason: 'overlapping-intervals' };
    }

    isValidAt(record, at = Date.now()) {
        const point = toEpoch(at);
        if (point === null) return false;
        const { start, end } = interval(record);
        return (start === null || point >= start) && (end === null || point < end);
    }
}

export const temporalReconcilerInternals = Object.freeze({ toEpoch, interval });
