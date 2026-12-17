const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function decodeEntities(text) {
    return String(text)
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&');
}

function escapeText(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(text) {
    return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function camelToKebab(name) {
    return String(name).replace(/[A-Z]/g, match => `-${match.toLowerCase()}`);
}

function kebabToCamel(name) {
    return String(name).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

export class FakeEvent {
    constructor(type, { target = null, bubbles = true, cancelable = true, ...props } = {}) {
        this.type = type;
        this.target = target;
        this.currentTarget = null;
        this.bubbles = bubbles;
        this.cancelable = cancelable;
        this.defaultPrevented = false;
        this.propagationStopped = false;
        Object.assign(this, props);
    }

    preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
    }

    stopPropagation() {
        this.propagationStopped = true;
    }
}

class FakeNode {
    constructor(nodeType, ownerDocument) {
        this.nodeType = nodeType;
        this.ownerDocument = ownerDocument;
        this.parentNode = null;
        this.childNodes = [];
    }

    appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        child.ownerDocument = this.ownerDocument || this;
        this.childNodes.push(child);
        return child;
    }

    removeChild(child) {
        const index = this.childNodes.indexOf(child);
        if (index >= 0) {
            this.childNodes.splice(index, 1);
            child.parentNode = null;
        }
        return child;
    }

    remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
    }

    get children() {
        return this.childNodes.filter(node => node.nodeType === 1);
    }

    get firstElementChild() {
        return this.children[0] || null;
    }

    get textContent() {
        return this.childNodes.map(node => node.textContent).join('');
    }

    set textContent(value) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        if (value !== null && value !== undefined && String(value) !== '') {
            this.appendChild(new FakeText(String(value), this.ownerDocument));
        }
    }

    get innerHTML() {
        return this.childNodes.map(node => node.outerHTML ?? escapeText(node.textContent)).join('');
    }

    set innerHTML(html) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        const parsed = parseHtml(String(html ?? ''), this.ownerDocument || this);
        for (const node of parsed) this.appendChild(node);
    }

    querySelectorAll(selector) {
        const selectors = splitSelectors(selector);
        const out = [];
        const visit = node => {
            for (const child of node.childNodes) {
                if (child.nodeType === 1) {
                    if (selectors.some(part => matchesSelector(child, part))) out.push(child);
                    visit(child);
                }
            }
        };
        visit(this);
        return out;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    addEventListener(type, handler) {
        if (!this._listeners) this._listeners = new Map();
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(handler);
    }

    removeEventListener(type, handler) {
        const list = this._listeners?.get(type);
        if (!list) return;
        const index = list.indexOf(handler);
        if (index >= 0) list.splice(index, 1);
    }

    dispatchEvent(event) {
        if (!event.target) event.target = this;
        let current = this;
        while (current) {
            event.currentTarget = current;
            const list = current._listeners?.get(event.type);
            if (list) {
                for (const handler of [...list]) {
                    try {
                        handler.call(current, event);
                    } catch (error) {
                        if (this.ownerDocument) this.ownerDocument.errors.push(error);
                        else throw error;
                    }
                }
            }
            if (!event.bubbles || event.propagationStopped) break;
            current = current.parentNode;
        }
        return !event.defaultPrevented;
    }
}

class FakeText extends FakeNode {
    constructor(data, ownerDocument) {
        super(3, ownerDocument);
        this.data = String(data);
    }

    get textContent() {
        return this.data;
    }

    set textContent(value) {
        this.data = String(value);
    }

    get outerHTML() {
        return escapeText(this.data);
    }
}

class FakeElement extends FakeNode {
    constructor(tagName, ownerDocument) {
        super(1, ownerDocument);
        this.tagName = String(tagName).toUpperCase();
        this.attributes = new Map();
        this._listeners = new Map();
        this.style = {};
        this.scrollIntoViewCalls = [];
        this._value = undefined;
        this._checked = undefined;
        this.files = [];
        this.dataset = new Proxy({}, {
            get: (_target, prop) => {
                if (typeof prop !== 'string') return undefined;
                const attr = `data-${camelToKebab(prop)}`;
                return this.attributes.has(attr) ? this.attributes.get(attr) : undefined;
            },
            set: (_target, prop, value) => {
                if (typeof prop !== 'string') return true;
                this.setAttribute(`data-${camelToKebab(prop)}`, value);
                return true;
            },
            deleteProperty: (_target, prop) => {
                if (typeof prop !== 'string') return true;
                this.removeAttribute(`data-${camelToKebab(prop)}`);
                return true;
            },
            ownKeys: () => [...this.attributes.keys()].filter(key => key.startsWith('data-')).map(key => kebabToCamel(key.slice(5))),
            getOwnPropertyDescriptor: (_target, prop) => {
                if (typeof prop !== 'string') return undefined;
                const attr = `data-${camelToKebab(prop)}`;
                if (!this.attributes.has(attr)) return undefined;
                return { enumerable: true, configurable: true, value: this.attributes.get(attr) };
            },
        });
        this.classList = {
            add: (...names) => {
                const set = new Set(this.className.split(/\s+/).filter(Boolean));
                for (const name of names) if (name) set.add(name);
                this.className = [...set].join(' ');
            },
            remove: (...names) => {
                const set = new Set(this.className.split(/\s+/).filter(Boolean));
                for (const name of names) set.delete(name);
                this.className = [...set].join(' ');
            },
            toggle: (name, force) => {
                const set = new Set(this.className.split(/\s+/).filter(Boolean));
                const shouldAdd = force === undefined ? !set.has(name) : Boolean(force);
                if (shouldAdd) set.add(name);
                else set.delete(name);
                this.className = [...set].join(' ');
                return shouldAdd;
            },
            contains: name => this.className.split(/\s+/).includes(name),
        };
    }

    get id() {
        return this.getAttribute('id') || '';
    }

    set id(value) {
        this.setAttribute('id', value);
    }

    get className() {
        return this.getAttribute('class') || '';
    }

    set className(value) {
        this.setAttribute('class', value);
    }

    get type() {
        return this.getAttribute('type') || '';
    }

    set type(value) {
        this.setAttribute('type', value);
    }

    get value() {
        if (this._value !== undefined) return this._value;
        if (this.tagName === 'TEXTAREA') return this.textContent;
        if (this.tagName === 'SELECT') {
            const options = this.querySelectorAll('option');
            const selected = options.find(option => option.hasAttribute('selected')) || options[0];
            return selected ? (selected.getAttribute('value') ?? selected.textContent) : '';
        }
        return this.getAttribute('value') || '';
    }

    set value(value) {
        this._value = String(value ?? '');
    }

    get checked() {
        if (this._checked !== undefined) return this._checked;
        return this.hasAttribute('checked');
    }

    set checked(value) {
        this._checked = Boolean(value);
    }

    get hidden() {
        return this.hasAttribute('hidden');
    }

    set hidden(value) {
        if (value) this.setAttribute('hidden', '');
        else this.removeAttribute('hidden');
    }

    get disabled() {
        return this.hasAttribute('disabled');
    }

    set disabled(value) {
        if (value) this.setAttribute('disabled', '');
        else this.removeAttribute('disabled');
    }

    get href() {
        return this.getAttribute('href') || '';
    }

    set href(value) {
        this.setAttribute('href', value);
    }

    get download() {
        return this.getAttribute('download') || '';
    }

    set download(value) {
        this.setAttribute('download', value);
    }

    getAttribute(name) {
        const key = String(name).toLowerCase();
        return this.attributes.has(key) ? this.attributes.get(key) : null;
    }

    setAttribute(name, value) {
        this.attributes.set(String(name).toLowerCase(), String(value ?? ''));
    }

    removeAttribute(name) {
        this.attributes.delete(String(name).toLowerCase());
    }

    hasAttribute(name) {
        return this.attributes.has(String(name).toLowerCase());
    }

    matches(selector) {
        return splitSelectors(selector).some(part => matchesSelector(this, part));
    }

    closest(selector) {
        let current = this;
        while (current && current.nodeType === 1) {
            if (current.matches(selector)) return current;
            current = current.parentNode;
        }
        return null;
    }

    scrollIntoView(options = {}) {
        this.scrollIntoViewCalls.push(options);
        if (this.ownerDocument?.scrollLog) this.ownerDocument.scrollLog.push({ element: this, options });
    }

    focus() {
        if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }

    click() {
        this.dispatchEvent(new FakeEvent('click', { target: this }));
    }

    insertAdjacentHTML(position, html) {
        const nodes = parseHtml(String(html ?? ''), this.ownerDocument);
        if (position === 'beforeend') {
            for (const node of nodes) this.appendChild(node);
        } else if (position === 'afterbegin') {
            for (const node of nodes.reverse()) {
                if (this.childNodes.length) {
                    node.parentNode = this;
                    this.childNodes.unshift(node);
                } else {
                    this.appendChild(node);
                }
            }
        } else if (position === 'beforebegin' && this.parentNode) {
            for (const node of nodes) {
                node.parentNode = this.parentNode;
                const index = this.parentNode.childNodes.indexOf(this);
                this.parentNode.childNodes.splice(index, 0, node);
            }
        } else if (position === 'afterend' && this.parentNode) {
            for (const node of nodes) {
                node.parentNode = this.parentNode;
                const index = this.parentNode.childNodes.indexOf(this);
                this.parentNode.childNodes.splice(index + 1, 0, node);
            }
        }
    }

    get outerHTML() {
        const attrs = [...this.attributes.entries()].map(([key, value]) => (value === '' ? ` ${key}` : ` ${key}="${escapeAttr(value)}"`)).join('');
        const tag = this.tagName.toLowerCase();
        if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
        return `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
    }
}

export class FakeDocument extends FakeNode {
    constructor() {
        super(9, null);
        this.ownerDocument = this;
        this._listeners = new Map();
        this.errors = [];
        this.scrollLog = [];
        this.activeElement = null;
        this.documentElement = new FakeElement('html', this);
        this.body = new FakeElement('body', this);
        this.documentElement.appendChild(this.body);
        this.appendChild(this.documentElement);
        this.defaultView = {
            matchMedia: () => ({ matches: false }),
        };
    }

    createElement(tagName) {
        return new FakeElement(tagName, this);
    }

    getElementById(id) {
        return this.querySelector(`#${id}`);
    }

    querySelectorAll(selector) {
        return super.querySelectorAll(selector);
    }

    querySelector(selector) {
        return super.querySelector(selector);
    }

    addEventListener(type, handler) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(handler);
    }

    removeEventListener(type, handler) {
        const list = this._listeners.get(type);
        if (!list) return;
        const index = list.indexOf(handler);
        if (index >= 0) list.splice(index, 1);
    }

    dispatchEvent(event) {
        if (!event.target) event.target = this;
        event.currentTarget = this;
        const list = this._listeners.get(event.type);
        if (list) {
            for (const handler of [...list]) {
                try { handler.call(this, event); } catch (error) { this.errors.push(error); }
            }
        }
        return !event.defaultPrevented;
    }
}

function splitSelectors(selector) {
    const out = [];
    let current = '';
    let depth = 0;
    let quote = null;
    for (const char of String(selector)) {
        if (quote) {
            current += char;
            if (char === quote) quote = null;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            current += char;
            continue;
        }
        if (char === '[') depth++;
        if (char === ']') depth--;
        if (char === ',' && depth === 0) {
            if (current.trim()) out.push(current.trim());
            current = '';
        } else {
            current += char;
        }
    }
    if (current.trim()) out.push(current.trim());
    return out;
}

function parseCompound(compound) {
    const parts = [];
    let rest = compound.trim();
    const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch) {
        parts.push({ type: 'tag', value: tagMatch[0].toUpperCase() });
        rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length) {
        if (rest[0] === '#') {
            const match = rest.match(/^#([a-zA-Z0-9_-]+)/);
            if (!match) break;
            parts.push({ type: 'id', value: match[1] });
            rest = rest.slice(match[0].length);
        } else if (rest[0] === '.') {
            const match = rest.match(/^\.([a-zA-Z0-9_-]+)/);
            if (!match) break;
            parts.push({ type: 'class', value: match[1] });
            rest = rest.slice(match[0].length);
        } else if (rest[0] === '[') {
            const end = rest.indexOf(']');
            if (end < 0) break;
            const body = rest.slice(1, end);
            const match = body.match(/^([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?$/);
            if (match) {
                parts.push({ type: 'attr', name: match[1].toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? null });
            }
            rest = rest.slice(end + 1);
        } else if (rest[0] === '*') {
            parts.push({ type: 'any' });
            rest = rest.slice(1);
        } else {
            break;
        }
    }
    return parts;
}

function matchesCompound(element, compound) {
    if (!element || element.nodeType !== 1) return false;
    const parts = parseCompound(compound);
    if (!parts.length) return false;
    for (const part of parts) {
        if (part.type === 'tag' && element.tagName !== part.value) return false;
        if (part.type === 'id' && element.id !== part.value) return false;
        if (part.type === 'class' && !element.classList.contains(part.value)) return false;
        if (part.type === 'attr') {
            if (!element.hasAttribute(part.name)) return false;
            if (part.value !== null && element.getAttribute(part.name) !== part.value) return false;
        }
    }
    return true;
}

function parseSelectorChain(selector) {
    const tokens = [];
    let current = '';
    let depth = 0;
    let quote = null;
    const push = () => {
        if (current.trim()) tokens.push({ type: 'compound', value: current.trim() });
        current = '';
    };
    for (const char of String(selector).trim()) {
        if (quote) {
            current += char;
            if (char === quote) quote = null;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            current += char;
            continue;
        }
        if (char === '[') depth++;
        if (char === ']') depth--;
        if (depth === 0 && (char === '>' || /\s/.test(char))) {
            push();
            if (char === '>') tokens.push({ type: 'child' });
            else if (tokens.length && tokens[tokens.length - 1].type !== 'child') tokens.push({ type: 'descendant' });
        } else {
            current += char;
        }
    }
    push();
    while (tokens.length && tokens[tokens.length - 1].type !== 'compound') tokens.pop();
    return tokens;
}

function matchesSelector(element, selector) {
    const chain = parseSelectorChain(selector);
    if (!chain.length) return false;
    const matchFrom = (node, index) => {
        const token = chain[index];
        if (!token || token.type !== 'compound') return false;
        if (!matchesCompound(node, token.value)) return false;
        if (index === 0) return true;
        const combinator = chain[index - 1];
        if (combinator.type === 'child') {
            return node.parentNode && node.parentNode.nodeType === 1 && matchFrom(node.parentNode, index - 2);
        }
        let parent = node.parentNode;
        while (parent && parent.nodeType === 1) {
            if (matchFrom(parent, index - 2)) return true;
            parent = parent.parentNode;
        }
        return false;
    };
    return matchFrom(element, chain.length - 1);
}

function parseAttributes(source, startIndex) {
    const attrs = [];
    let index = startIndex;
    while (index < source.length) {
        while (index < source.length && /\s/.test(source[index])) index++;
        if (index >= source.length) break;
        if (source[index] === '>' || (source[index] === '/' && source[index + 1] === '>')) break;
        let name = '';
        while (index < source.length && !/[\s=/>]/.test(source[index])) {
            name += source[index++];
        }
        if (!name) {
            index++;
            continue;
        }
        while (index < source.length && /\s/.test(source[index])) index++;
        let value = '';
        if (source[index] === '=') {
            index++;
            while (index < source.length && /\s/.test(source[index])) index++;
            if (source[index] === '"' || source[index] === "'") {
                const quote = source[index++];
                while (index < source.length && source[index] !== quote) value += source[index++];
                if (source[index] === quote) index++;
            } else {
                while (index < source.length && !/[\s>]/.test(source[index])) value += source[index++];
            }
        }
        attrs.push([name.toLowerCase(), decodeEntities(value)]);
    }
    return { attrs, index };
}

function parseHtml(html, ownerDocument) {
    const root = new FakeElement('fragment', ownerDocument);
    const stack = [root];
    let index = 0;
    const source = String(html ?? '');
    while (index < source.length) {
        const current = stack[stack.length - 1];
        if (source[index] === '<') {
            if (source.startsWith('<!--', index)) {
                const end = source.indexOf('-->', index + 4);
                index = end >= 0 ? end + 3 : source.length;
                continue;
            }
            if (source.startsWith('<!', index)) {
                const end = source.indexOf('>', index + 2);
                index = end >= 0 ? end + 1 : source.length;
                continue;
            }
            if (source[index + 1] === '/') {
                const end = source.indexOf('>', index + 2);
                const tagName = source.slice(index + 2, end).trim().toUpperCase();
                for (let i = stack.length - 1; i > 0; i--) {
                    if (stack[i].tagName === tagName) {
                        stack.length = i;
                        break;
                    }
                }
                index = end >= 0 ? end + 1 : source.length;
                continue;
            }
            let cursor = index + 1;
            let tagName = '';
            while (cursor < source.length && /[a-zA-Z0-9:-]/.test(source[cursor])) tagName += source[cursor++];
            if (!tagName) {
                current.appendChild(new FakeText('<', ownerDocument));
                index++;
                continue;
            }
            const { attrs, index: afterAttrs } = parseAttributes(source, cursor);
            let selfClosing = false;
            let end = afterAttrs;
            while (end < source.length && /\s/.test(source[end])) end++;
            if (source[end] === '/' && source[end + 1] === '>') {
                selfClosing = true;
                end += 2;
            } else if (source[end] === '>') {
                end += 1;
            } else {
                end = source.indexOf('>', afterAttrs);
                if (end < 0) end = source.length;
                else end += 1;
            }
            const element = new FakeElement(tagName, ownerDocument);
            for (const [name, value] of attrs) element.setAttribute(name, value);
            current.appendChild(element);
            if (!selfClosing && !VOID_TAGS.has(tagName.toLowerCase())) stack.push(element);
            index = end;
            continue;
        }
        const next = source.indexOf('<', index);
        const text = source.slice(index, next < 0 ? source.length : next);
        if (text) current.appendChild(new FakeText(decodeEntities(text), ownerDocument));
        index = next < 0 ? source.length : next;
    }
    return [...root.childNodes];
}

export function createFakeDocument() {
    return new FakeDocument();
}

export function fireEvent(element, type, props = {}) {
    const event = new FakeEvent(type, { target: element, ...props });
    element.dispatchEvent(event);
    return event;
}

export function createFakeWindow({ reducedMotion = false } = {}) {
    return {
        matchMedia: query => ({ matches: reducedMotion && String(query).includes('prefers-reduced-motion') }),
    };
}
