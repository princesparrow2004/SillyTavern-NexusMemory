const APPROXIMATE_PREFIX_RE = /^(?:~|≈|circa|c\.|ca\.|about|around|approx\.?|roughly)\s*/i;
const RELATIVE_RE = /^(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+(ago|later|before|after)$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_RE = /^\d{4}-\d{2}$/;
const YEAR_RE = /^\d{4}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

function unknownResult(raw, reason = 'missing') {
    return { status: 'unknown', value: null, raw, precision: 'unknown', approximate: false, reason };
}

function invalidResult(raw, reason = 'invalid') {
    return { status: 'invalid', value: null, raw, precision: 'unknown', approximate: false, reason };
}

function knownResult(value, precision, approximate, raw, reason = null) {
    return {
        status: approximate ? 'approximate' : 'known',
        value,
        raw,
        precision: approximate && precision === 'exact' ? 'approximate' : precision,
        approximate: Boolean(approximate),
        reason,
    };
}

function addRelative(referenceMs, amount, unit, direction) {
    const date = new Date(referenceMs);
    const sign = direction === 'ago' || direction === 'before' ? -1 : 1;
    const value = amount * sign;
    if (unit === 'second') date.setUTCSeconds(date.getUTCSeconds() + value);
    else if (unit === 'minute') date.setUTCMinutes(date.getUTCMinutes() + value);
    else if (unit === 'hour') date.setUTCHours(date.getUTCHours() + value);
    else if (unit === 'day') date.setUTCDate(date.getUTCDate() + value);
    else if (unit === 'week') date.setUTCDate(date.getUTCDate() + value * 7);
    else if (unit === 'month') date.setUTCMonth(date.getUTCMonth() + value);
    else if (unit === 'year') date.setUTCFullYear(date.getUTCFullYear() + value);
    return date.getTime();
}

export function parseStoryTimestamp(input, { referenceTime = null } = {}) {
    if (input === null || input === undefined) return unknownResult(input);
    if (input instanceof Date) {
        const time = input.getTime();
        if (!Number.isFinite(time)) return invalidResult(input, 'invalid-date');
        return knownResult(input.toISOString(), 'exact', false, input);
    }
    if (typeof input === 'number') {
        if (Number.isInteger(input) && input >= 1 && input <= 9999) {
            return knownResult(String(input), 'year', false, input);
        }
        return invalidResult(input, 'numeric-story-timestamp-must-be-year');
    }
    if (typeof input !== 'string') return invalidResult(input, 'unsupported-type');
    let text = input.trim();
    if (!text) return unknownResult(input);
    let approximate = false;
    if (APPROXIMATE_PREFIX_RE.test(text)) {
        approximate = true;
        text = text.replace(APPROXIMATE_PREFIX_RE, '').trim();
    }
    if (!text) return unknownResult(input);
    const relative = text.match(RELATIVE_RE);
    if (relative) {
        if (referenceTime === null || referenceTime === undefined) {
            return {
                status: 'unknown',
                value: null,
                raw: input,
                precision: 'relative',
                approximate: true,
                reason: 'relative-without-reference',
            };
        }
        const reference = parseStoryTimestamp(referenceTime);
        if (reference.status === 'invalid' || reference.status === 'unknown' || !reference.value) {
            return {
                status: 'unknown',
                value: null,
                raw: input,
                precision: 'relative',
                approximate: true,
                reason: 'invalid-reference-time',
            };
        }
        const referenceMs = Date.parse(reference.value);
        if (!Number.isFinite(referenceMs)) {
            return {
                status: 'unknown',
                value: null,
                raw: input,
                precision: 'relative',
                approximate: true,
                reason: 'invalid-reference-time',
            };
        }
        const ms = addRelative(referenceMs, Number(relative[1]), relative[2].toLowerCase(), relative[3].toLowerCase());
        return knownResult(new Date(ms).toISOString(), 'exact', true, input, 'relative-to-reference');
    }
    if (YEAR_RE.test(text)) {
        const year = Number(text);
        if (year < 1 || year > 9999) return invalidResult(input, 'year-out-of-range');
        return knownResult(text, 'year', approximate, input);
    }
    if (ISO_MONTH_RE.test(text)) {
        const [year, month] = text.split('-').map(Number);
        if (month < 1 || month > 12) return invalidResult(input, 'invalid-month');
        return knownResult(text, 'month', approximate, input);
    }
    if (ISO_DATE_RE.test(text)) {
        const ms = Date.parse(`${text}T00:00:00Z`);
        if (!Number.isFinite(ms)) return invalidResult(input, 'invalid-date');
        const date = new Date(ms);
        if (date.toISOString().slice(0, 10) !== text) return invalidResult(input, 'invalid-date');
        return knownResult(text, 'day', approximate, input);
    }
    if (ISO_DATETIME_RE.test(text)) {
        const ms = Date.parse(text.replace(' ', 'T'));
        if (!Number.isFinite(ms)) return invalidResult(input, 'invalid-datetime');
        return knownResult(new Date(ms).toISOString(), 'exact', approximate, input);
    }
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) {
        const hasTime = /\d{1,2}:\d{2}/.test(text);
        return knownResult(new Date(parsed).toISOString(), hasTime ? 'exact' : 'day', approximate, input);
    }
    return invalidResult(input, 'unparseable');
}

export function parseTemporalRange(input, options = {}) {
    if (input === null || input === undefined) {
        return { status: 'unknown', from: null, to: null, precision: 'unknown', approximate: false, raw: input };
    }
    if (typeof input === 'object' && !(input instanceof Date) && ('from' in input || 'to' in input)) {
        const from = input.from !== undefined && input.from !== null ? parseStoryTimestamp(input.from, options) : null;
        const to = input.to !== undefined && input.to !== null ? parseStoryTimestamp(input.to, options) : null;
        const statuses = [from?.status, to?.status].filter(Boolean);
        let status = 'known';
        if (statuses.includes('invalid')) status = 'invalid';
        else if (statuses.includes('approximate')) status = 'approximate';
        else if (!statuses.length || statuses.every(item => item === 'unknown')) status = 'unknown';
        const precision = from?.precision && to?.precision && from.precision === to.precision
            ? from.precision
            : (from?.precision || to?.precision || 'unknown');
        return {
            status,
            from,
            to,
            precision,
            approximate: Boolean(from?.approximate || to?.approximate),
            raw: input,
        };
    }
    const point = parseStoryTimestamp(input, options);
    return {
        status: point.status,
        from: point,
        to: point,
        precision: point.precision,
        approximate: point.approximate,
        raw: input,
    };
}

function pointInterval(parsed) {
    if (!parsed || parsed.status === 'unknown' || parsed.status === 'invalid' || !parsed.value) return null;
    const value = parsed.value;
    if (parsed.precision === 'year') {
        const year = Number(value);
        return { startMs: Date.UTC(year, 0, 1), endMs: Date.UTC(year + 1, 0, 1) - 1 };
    }
    if (parsed.precision === 'month') {
        const [year, month] = value.split('-').map(Number);
        return { startMs: Date.UTC(year, month - 1, 1), endMs: Date.UTC(year, month, 1) - 1 };
    }
    if (parsed.precision === 'day') {
        const ms = Date.parse(`${value}T00:00:00Z`);
        if (!Number.isFinite(ms)) return null;
        return { startMs: ms, endMs: ms + 86400000 - 1 };
    }
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return null;
    return { startMs: ms, endMs: ms };
}

export function toComparableInterval(parsed) {
    if (!parsed) return { startMs: null, endMs: null, status: 'unknown', approximate: false, precision: 'unknown' };
    if (parsed.status === 'unknown' || parsed.status === 'invalid') {
        return { startMs: null, endMs: null, status: parsed.status, approximate: Boolean(parsed.approximate), precision: parsed.precision || 'unknown' };
    }
    if (parsed.from || parsed.to) {
        const fromInterval = parsed.from ? pointInterval(parsed.from) : null;
        const toInterval = parsed.to ? pointInterval(parsed.to) : null;
        if ((parsed.from && !fromInterval) || (parsed.to && !toInterval)) {
            return { startMs: null, endMs: null, status: 'invalid', approximate: Boolean(parsed.approximate), precision: parsed.precision || 'unknown' };
        }
        const startMs = fromInterval ? fromInterval.startMs : -Infinity;
        const endMs = toInterval ? toInterval.endMs : Infinity;
        return {
            startMs,
            endMs,
            status: parsed.status,
            approximate: Boolean(parsed.approximate),
            precision: parsed.precision || 'unknown',
        };
    }
    const interval = pointInterval(parsed);
    if (!interval) return { startMs: null, endMs: null, status: 'invalid', approximate: Boolean(parsed.approximate), precision: parsed.precision || 'unknown' };
    return {
        startMs: interval.startMs,
        endMs: interval.endMs,
        status: parsed.status,
        approximate: Boolean(parsed.approximate),
        precision: parsed.precision || 'unknown',
    };
}

export function compareIntervals(a, b) {
    if (!a || !b || a.startMs === null || b.startMs === null || a.status === 'unknown' || b.status === 'unknown' || a.status === 'invalid' || b.status === 'invalid') {
        return { relation: 'unknown', uncertain: true, confidence: 0, reason: 'missing or invalid timestamp' };
    }
    const approximate = Boolean(a.approximate || b.approximate);
    const overlaps = a.startMs <= b.endMs && b.startMs <= a.endMs;
    if (approximate && overlaps) {
        return {
            relation: 'unknown',
            uncertain: true,
            confidence: 0.2,
            reason: 'approximate timestamps overlap',
            candidates: ['before', 'after', 'overlaps'],
        };
    }
    if (a.endMs < b.startMs) {
        return { relation: 'before', uncertain: approximate, confidence: approximate ? 0.6 : 1, reason: approximate ? 'approximate ordering' : null };
    }
    if (a.startMs > b.endMs) {
        return { relation: 'after', uncertain: approximate, confidence: approximate ? 0.6 : 1, reason: approximate ? 'approximate ordering' : null };
    }
    if (a.startMs === b.startMs && a.endMs === b.endMs) {
        return { relation: 'same_time', uncertain: approximate, confidence: approximate ? 0.5 : 1, reason: approximate ? 'approximate same time' : null };
    }
    if (a.startMs >= b.startMs && a.endMs <= b.endMs) {
        return { relation: 'during', uncertain: approximate, confidence: approximate ? 0.5 : 1, reason: approximate ? 'approximate containment' : null };
    }
    if (a.startMs <= b.startMs && a.endMs >= b.endMs) {
        return { relation: 'contains', uncertain: approximate, confidence: approximate ? 0.5 : 1, reason: approximate ? 'approximate containment' : null };
    }
    return { relation: 'overlaps', uncertain: approximate, confidence: approximate ? 0.4 : 0.9, reason: approximate ? 'approximate overlap' : null };
}
