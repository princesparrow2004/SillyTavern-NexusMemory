import { settingsRules } from '../config/settings.js';

function titleFor(path) {
    return path.split('.').at(-1).replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ').replace(/\b\w/g, character => character.toUpperCase());
}

function patchForPath(path, value) {
    const parts = path.split('.');
    const patch = {};
    let target = patch;
    for (const part of parts.slice(0, -1)) target = target[part] = {};
    target[parts.at(-1)] = value;
    return patch;
}

function groupByRoot(rules) {
    const groups = new Map();
    for (const [path, rule] of Object.entries(rules)) {
        if (path === 'schemaVersion') continue;
        const root = path.split('.')[0];
        if (!groups.has(root)) groups.set(root, []);
        groups.get(root).push([path, rule]);
    }
    return groups;
}

export class SettingsPanel {
    constructor({
        document = globalThis.document,
        repository,
        actions = {},
        onStatus = () => {},
        getTranscriptCount = () => 0,
        getConnectionProfiles = () => [],
        mountSelector = '#extensions_settings',
    } = {}) {
        if (!document) throw new Error('A document is required for the settings panel');
        if (!repository || typeof repository.get !== 'function' || typeof repository.update !== 'function') {
            throw new TypeError('SettingsPanel requires a loaded SettingsRepository');
        }
        this.document = document;
        this.repository = repository;
        this.actions = actions;
        this.onStatus = onStatus;
        this.getTranscriptCount = getTranscriptCount;
        this.getConnectionProfiles = getConnectionProfiles;
        this.mountSelector = mountSelector;
        this.root = null;
        this.mountRoot = null;
        this.unsubscribers = [];
        this.listeners = [];
    }

    mount() {
        if (this.root?.isConnected) return this.root;
        const target = this.document.querySelector(this.mountSelector) || this.document.body;
        this.document.getElementById('nexus-memory-next-extension')?.remove();
        this.document.getElementById('nexus-memory-next-settings')?.remove();
        const root = this.document.createElement('section');
        root.id = 'nexus-memory-next-settings';
        root.className = 'nm-next-settings';
        root.setAttribute('aria-label', 'Nexus Memory');
        root.dataset.theme = 'modern-dark';

        const heading = this.document.createElement('h3');
        const brand = this.document.createElement('div');
        brand.className = 'nm-next-brand';
        const brandMark = this.document.createElement('span');
        brandMark.className = 'nm-next-brand-mark';
        brandMark.setAttribute('aria-hidden', 'true');
        brandMark.textContent = '✦';
        const brandCopy = this.document.createElement('div');
        brandCopy.className = 'nm-next-brand-copy';
        heading.textContent = 'Nexus Memory';
        const productLine = this.document.createElement('small');
        productLine.textContent = 'STORY MEMORY WORKSPACE';
        brandCopy.append(heading, productLine);
        brand.append(brandMark, brandCopy);
        root.appendChild(brand);
        const intro = this.document.createElement('p');
        intro.className = 'nm-next-settings-intro';
        intro.textContent = 'Memory capture, searchable story library, character portraits and storage.';
        root.appendChild(intro);

        const status = this.document.createElement('div');
        status.className = 'nm-next-settings-status';
        status.setAttribute('role', 'status');
        status.textContent = 'System ready';
        status.dataset.state = 'ready';
        root.appendChild(status);
        this.statusElement = status;

        const nav = this.document.createElement('nav');
        nav.className = 'nm-next-tabs';
        nav.setAttribute('aria-label', 'Nexus Memory sections');
        nav.setAttribute('role', 'tablist');
        const tabs = [
            ['overview', 'Overview', '⌂'],
            ['memories', 'Library', '▤'],
            ['settings', 'Settings', '⚙'],
            ['portraits', 'Portraits', '▧'],
        ];
        this.tabContainers = {};
        this.tabButtons = {};
        for (const [id, label, glyph] of tabs) {
            const button = this.document.createElement('button');
            button.type = 'button';
            button.className = 'nm-next-tab';
            button.setAttribute('role', 'tab');
            button.id = 'nm-next-tab-button-' + id;
            const icon = this.document.createElement('span');
            icon.className = 'nm-next-tab-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.textContent = glyph;
            const caption = this.document.createElement('span');
            caption.className = 'nm-next-tab-label';
            caption.textContent = label;
            button.append(icon, caption);
            button.setAttribute('aria-controls', 'nm-next-tab-' + id);
            button.setAttribute('aria-selected', id === 'overview' ? 'true' : 'false');
            button.tabIndex = id === 'overview' ? 0 : -1;
            const panel = this.document.createElement('div');
            panel.id = 'nm-next-tab-' + id;
            panel.className = 'nm-next-tab-panel';
            panel.setAttribute('role', 'tabpanel');
            panel.setAttribute('aria-labelledby', button.id);
            panel.dataset.tabPanel = id;
            panel.hidden = id !== 'overview';
            const handler = () => this.activateTab(id);
            button.addEventListener('click', handler);
            this.listeners.push(() => button.removeEventListener('click', handler));
            nav.appendChild(button);
            root.appendChild(panel);
            this.tabContainers[id] = panel;
            this.tabButtons[id] = button;
        }
        root.insertBefore(nav, root.children[3]);

        const groups = groupByRoot(settingsRules);
        const settingsPanel = this.tabContainers.settings;
        for (const [groupName, fields] of groups) {
            const details = this.document.createElement('details');
            details.className = 'nm-next-settings-group';
            details.open = false;
            const summary = this.document.createElement('summary');
            summary.textContent = titleFor(groupName);
            details.appendChild(summary);
            const body = this.document.createElement('div');
            body.className = 'nm-next-settings-fields';
            for (const [path, rule] of fields) {
                if (path === 'extraction.providerId') continue;
                body.appendChild(this._makeField(path, rule));
            }
            details.appendChild(body);
            settingsPanel.appendChild(details);
        }
        settingsPanel.append(this._makeCategoryFields(), this._makeLorebookCategoryFields(), this._makePromptFields(), this._makeDataManagement());

        const overviewHero = this.document.createElement('section');
        overviewHero.className = 'nm-next-overview-hero';
        const eyebrow = this.document.createElement('span');
        eyebrow.className = 'nm-next-eyebrow';
        eyebrow.textContent = 'YOUR STORY, IN CONTEXT';
        const heroTitle = this.document.createElement('h2');
        heroTitle.textContent = 'Memory overview';
        const heroDescription = this.document.createElement('p');
        heroDescription.textContent = 'A focused workspace for story continuity, character knowledge and persistent memory.';
        const heroMeta = this.document.createElement('span');
        heroMeta.className = 'nm-next-hero-meta';
        heroMeta.textContent = 'CONTINUITY · KNOWLEDGE · CONTEXT';
        overviewHero.append(eyebrow, heroTitle, heroDescription, heroMeta);
        const metrics = this.document.createElement('div');
        metrics.className = 'nm-next-overview-metrics';
        metrics.setAttribute('aria-live', 'polite');
        for (const [key, label] of [['records', 'MEMORY RECORDS'], ['active', 'ACTIVE'], ['pinned', 'PINNED'], ['conflicts', 'CONFLICTS']]) {
            const card = this.document.createElement('div');
            card.className = 'nm-next-metric nm-next-metric-' + key;
            const value = this.document.createElement('strong');
            value.dataset.metric = key;
            value.textContent = '—';
            const caption = this.document.createElement('span');
            caption.textContent = label;
            card.append(value, caption);
            metrics.appendChild(card);
        }
        const actionHeading = this.document.createElement('h4');
        actionHeading.className = 'nm-next-section-heading';
        actionHeading.textContent = 'Workspace actions';
        this.tabContainers.overview.append(overviewHero, metrics, actionHeading, this._makeActions());
        this.overviewMetrics = metrics;
        const overviewNote = this.document.createElement('p');
        overviewNote.className = 'nm-next-overview-note';
        overviewNote.textContent = 'Open Memories / Library to search and edit saved records. Portraits / ICA contains saved portrait management; use Import package / backup on Overview for all imports.';
        this.tabContainers.overview.appendChild(overviewNote);

        // Recompose the existing, fully wired panels into an application shell.
        // Moving the original nodes preserves their event handlers and references.
        const brandHeader = this.document.createElement('header');
        brandHeader.className = 'nm-next-app-header';
        brandHeader.setAttribute('aria-label', 'Nexus Memory workspace header');
        const brandIdentity = this.document.createElement('div');
        brandIdentity.className = 'nm-next-app-identity';
        brandIdentity.append(brand, intro);
        brandHeader.appendChild(brandIdentity);
        brandHeader.appendChild(status);
        if (this.extractionProgressWrap) brandHeader.appendChild(this.extractionProgressWrap);

        const workspace = this.document.createElement('div');
        workspace.className = 'nm-next-workspace';
        const sidebar = this.document.createElement('aside');
        sidebar.className = 'nm-next-sidebar';
        sidebar.setAttribute('aria-label', 'Workspace navigation');
        sidebar.appendChild(nav);
        const sidebarFoot = this.document.createElement('div');
        sidebarFoot.className = 'nm-next-sidebar-foot';
        sidebarFoot.textContent = 'STORY WORKSPACE';
        sidebar.appendChild(sidebarFoot);
        const main = this.document.createElement('main');
        main.className = 'nm-next-main';
        for (const panelElement of Object.values(this.tabContainers)) main.appendChild(panelElement);
        workspace.append(sidebar, main);
        root.replaceChildren(brandHeader, workspace);

        // Use SillyTavern's native extension drawer structure so the workspace
        // participates in the host's normal expand/collapse and page scrolling.
        const extension = this.document.createElement('div');
        extension.id = 'nexus-memory-next-extension';
        extension.className = 'extension_container nm-next-extension';
        const drawer = this.document.createElement('div');
        drawer.className = 'inline-drawer nm-next-inline-drawer';
        const drawerHeader = this.document.createElement('div');
        drawerHeader.className = 'inline-drawer-header nm-next-drawer-header';
        drawerHeader.setAttribute('role', 'button');
        drawerHeader.setAttribute('tabindex', '0');
        drawerHeader.setAttribute('aria-controls', 'nexus-memory-next-drawer-content');
        drawerHeader.setAttribute('aria-expanded', 'false');
        const drawerTitle = this.document.createElement('b');
        drawerTitle.textContent = 'Nexus Memory';
        const drawerIcon = this.document.createElement('div');
        drawerIcon.className = 'inline-drawer-icon fa-solid fa-circle-chevron-down';
        drawerIcon.setAttribute('aria-hidden', 'true');
        drawerHeader.append(drawerTitle, drawerIcon);
        const drawerContent = this.document.createElement('div');
        drawerContent.id = 'nexus-memory-next-drawer-content';
        drawerContent.className = 'inline-drawer-content nm-next-drawer-content';
        drawerContent.hidden = true;
        const toggleDrawer = () => {
            const expanded = drawerHeader.getAttribute('aria-expanded') !== 'true';
            drawerHeader.setAttribute('aria-expanded', String(expanded));
            drawerContent.hidden = !expanded;
            drawer.classList.toggle('open', expanded);
            drawerIcon.classList.toggle('down', expanded);
        };
        const clickDrawer = () => toggleDrawer();
        const keyDrawer = event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            toggleDrawer();
        };
        drawerHeader.addEventListener('click', clickDrawer);
        drawerHeader.addEventListener('keydown', keyDrawer);
        this.listeners.push(() => drawerHeader.removeEventListener('click', clickDrawer));
        this.listeners.push(() => drawerHeader.removeEventListener('keydown', keyDrawer));
        drawerContent.appendChild(root);
        drawer.append(drawerHeader, drawerContent);
        extension.appendChild(drawer);
        target.appendChild(extension);
        this.root = root;
        this.mountRoot = extension;
        return root;
    }

    activateTab(id) {
        if (!this.tabContainers?.[id]) return false;
        for (const [key, panel] of Object.entries(this.tabContainers)) {
            panel.hidden = key !== id;
            this.tabButtons[key]?.setAttribute('aria-selected', key === id ? 'true' : 'false');
            if (this.tabButtons[key]) this.tabButtons[key].tabIndex = key === id ? 0 : -1;
        }
        return true;
    }

    setOverviewStats(stats = {}) {
        if (!this.overviewMetrics) return;
        for (const key of ['records', 'active', 'pinned', 'conflicts']) {
            const target = this.overviewMetrics.querySelector('[data-metric="' + key + '"]');
            if (target) target.textContent = String(Number(stats[key]) || 0);
        }
    }

    getTabContainer(id) {
        return this.tabContainers?.[id] || null;
    }

    _makeField(path, rule) {
        const value = this.repository.get(path);
        const wrapper = this.document.createElement('label');
        wrapper.className = 'nm-next-setting';
        wrapper.dataset.settingWrapperPath = path;
        const modeAtRender = String(this.repository.get('extraction.connectionMode') || 'active-platform');
        if (path === 'extraction.connectionProfileId') wrapper.hidden = modeAtRender !== 'connection-manager';
        if (['extraction.endpointUrl','extraction.model','extraction.apiKey'].includes(path)) wrapper.hidden = !['openai-compatible','gemini-rest'].includes(modeAtRender);
        const caption = this.document.createElement('span');
        caption.className = 'nm-next-setting-label';
        caption.textContent = path === 'extraction.connectionMode' ? 'AI Connection Mode'
            : path === 'extraction.connectionProfileId' ? 'Connection Manager Profile' : titleFor(path);
        wrapper.appendChild(caption);
        let input;
        if (rule.type === 'boolean') {
            input = this.document.createElement('input');
            input.type = 'checkbox';
            input.checked = value === true;
        } else if (rule.type === 'enum') {
            input = this.document.createElement('select');
            for (const option of rule.values) {
                const element = this.document.createElement('option');
                element.value = option;
                const connectionModeLabels = {
                    'active-platform': 'Active SillyTavern Platform',
                    'connection-manager': 'SillyTavern Connection Manager',
                    'openai-compatible': 'Direct OpenAI-Compatible API',
                    'gemini-rest': 'Direct Gemini REST API',
                };
                element.textContent = path === 'extraction.connectionMode'
                    ? (connectionModeLabels[option] || titleFor(option)) : titleFor(option);
                input.appendChild(element);
            }
            input.value = value;
        } else if (path === 'extraction.connectionProfileId') {
            input = this.document.createElement('select');
            input.setAttribute('aria-label', 'AI connection profile');
            const active = this.document.createElement('option');
            active.value = '';
            active.textContent = 'Use active SillyTavern connection';
            input.appendChild(active);
            const profiles = Array.isArray(this.getConnectionProfiles()) ? this.getConnectionProfiles() : [];
            for (const profile of profiles) {
                const option = this.document.createElement('option');
                option.value = String(profile.id);
                option.textContent = String(profile.name || profile.id)
                    + (profile.model ? ' · ' + String(profile.model) : '')
                    + (profile.api ? ' (' + String(profile.api) + ')' : '');
                input.appendChild(option);
            }
            if (value && !profiles.some(profile => String(profile.id) === String(value))) {
                const missing = this.document.createElement('option');
                missing.value = String(value);
                missing.textContent = 'Unavailable profile (' + String(value) + ')';
                input.appendChild(missing);
            }
            input.value = value || '';
            const help = this.document.createElement('small');
            help.className = 'nm-next-setting-help';
            help.textContent = 'Create or edit API profiles in SillyTavern Connection Manager, then select one here. API credentials stay in SillyTavern.';
            wrapper.appendChild(help);
        } else {
            input = this.document.createElement('input');
            input.type = path === 'extraction.apiKey' ? 'password'
                : rule.type === 'integer' || rule.type === 'number' ? 'number' : 'text';
            if (path === 'extraction.apiKey') input.autocomplete = 'new-password';
            if (rule.min !== undefined) input.min = String(rule.min);
            if (rule.max !== undefined) input.max = String(rule.max);
            if (rule.maxLength !== undefined) input.maxLength = rule.maxLength;
            input.value = value == null ? '' : String(value);
            if (rule.type === 'integer') input.step = '1';
            if (rule.type === 'number') input.step = 'any';
        }
        input.dataset.settingPath = path;
        wrapper.appendChild(input);
        if (path === 'extraction.connectionMode') {
            const help = this.document.createElement('small');
            help.className = 'nm-next-setting-help';
            help.textContent = 'Choose Active Platform, a SillyTavern profile, a direct OpenAI-compatible endpoint, or Gemini REST. Direct API keys are stored in Nexus Memory extension settings; use Connection Manager when you want SillyTavern to manage credentials.';
            wrapper.appendChild(help);
            const testButton = this.document.createElement('button');
            testButton.type = 'button';
            testButton.className = 'nm-next-test-connection';
            testButton.textContent = 'Test AI connection';
            testButton.disabled = typeof this.actions.testConnection !== 'function';
            const refreshTestState = () => { testButton.disabled = typeof this.actions.testConnection !== 'function'; };
            input.addEventListener('change', refreshTestState);
            this.listeners.push(() => input.removeEventListener('change', refreshTestState));
            const testHandler = async () => {
                testButton.disabled = true;
                this.setStatus('Testing AI connection…');
                try {
                    const result = await this.actions.testConnection();
                    this.setStatus('Connection successful: ' + String(result?.profile || result?.mode || input.value)
                        + (result?.model ? ' · ' + String(result.model) : '')
                        + (result?.response ? ' · ' + String(result.response) : ''));
                } catch (error) {
                    this.setStatus('AI connection failed: ' + String(error?.message || error));
                } finally {
                    refreshTestState();
                }
            };
            testButton.addEventListener('click', testHandler);
            this.listeners.push(() => testButton.removeEventListener('click', testHandler));
            wrapper.appendChild(testButton);
        }
        if (path === 'extraction.connectionProfileId') {
            const help = this.document.createElement('small');
            help.className = 'nm-next-setting-help';
            help.textContent = 'Used only when AI Connection Mode is SillyTavern Connection Manager. Create and manage profiles in SillyTavern.';
            wrapper.appendChild(help);
        }
        if (path === 'extraction.model') {
            const help = this.document.createElement('small');
            help.className = 'nm-next-setting-help';
            help.textContent = 'Use the model identifier supported by the selected API. Examples: gpt-4o-mini for OpenAI-compatible APIs or gemini-2.5-flash for Gemini REST.';
            wrapper.appendChild(help);
        }
        if (path === 'extraction.endpointUrl') {
            const help = this.document.createElement('small');
            help.className = 'nm-next-setting-help';
            help.textContent = 'OpenAI-compatible: enter the full chat-completions URL or API base URL. Gemini: enter the generativelanguage.googleapis.com/v1beta base URL, or leave the default and use a Gemini model.';
            wrapper.appendChild(help);
        }
        const updateConnectionVisibility = mode => {
            const selected = String(mode || this.repository.get('extraction.connectionMode') || 'active-platform');
            const fields = {
                'extraction.connectionProfileId': selected === 'connection-manager',
                'extraction.endpointUrl': ['openai-compatible','gemini-rest'].includes(selected),
                'extraction.model': ['openai-compatible','gemini-rest'].includes(selected),
                'extraction.apiKey': ['openai-compatible','gemini-rest'].includes(selected),
            };
            for (const [path, show] of Object.entries(fields)) {
                const field = this.tabContainers?.settings?.querySelector('[data-setting-wrapper-path="' + path + '"]');
                if (field) field.hidden = !show;
            }
        };
        if (path === 'extraction.connectionMode') {
            const visibilityHandler = () => updateConnectionVisibility(input.value);
            input.addEventListener('change', visibilityHandler);
            this.listeners.push(() => input.removeEventListener('change', visibilityHandler));
        }
        const handler = () => {
            let next;
            if (rule.type === 'boolean') next = input.checked;
            else if (rule.type === 'integer') next = Number.parseInt(input.value, 10);
            else if (rule.type === 'number') next = Number(input.value);
            else next = input.value;
            void this.repository.update(patchForPath(path, next))
                .then(() => {
                    if (path === 'extraction.connectionMode') updateConnectionVisibility(next);
                    this.setStatus('Saved ' + titleFor(path));
                })
                .catch(error => this.setStatus('Could not save ' + titleFor(path) + ': ' + String(error?.message || error)));
        };
        input.addEventListener('change', handler);
        this.listeners.push(() => input.removeEventListener('change', handler));
        return wrapper;
    }

    _makeCategoryFields() {
        const details = this.document.createElement('details');
        details.className = 'nm-next-settings-group';
        const summary = this.document.createElement('summary');
        summary.textContent = 'Extraction Categories';
        details.appendChild(summary);
        const body = this.document.createElement('div');
        body.className = 'nm-next-settings-fields';
        const categories = this.repository.get('extraction.categories');
        for (const [name, enabled] of Object.entries(categories)) {
            const label = this.document.createElement('label');
            label.className = 'nm-next-setting nm-next-setting-checkbox';
            const input = this.document.createElement('input');
            input.type = 'checkbox';
            input.checked = enabled === true;
            input.dataset.settingPath = 'extraction.categories.' + name;
            input.dataset.category = name;
            const text = this.document.createElement('span');
            text.textContent = titleFor(name);
            label.append(input, text);
            const handler = () => void this.repository.update({ extraction: { categories: { [name]: input.checked } } });
            input.addEventListener('change', handler);
            this.listeners.push(() => input.removeEventListener('change', handler));
            body.appendChild(label);
        }
        details.appendChild(body);
        return details;
    }

    _makeLorebookCategoryFields() {
        const details = this.document.createElement('details');
        details.className = 'nm-next-settings-group';
        const summary = this.document.createElement('summary');
        summary.textContent = 'Lorebook Categories';
        details.appendChild(summary);
        const body = this.document.createElement('div');
        body.className = 'nm-next-settings-fields';
        const configured = new Set(this.repository.get('lorebook.syncCategories') || []);
        const categories = ['entities', 'facts', 'events', 'relationships', 'characterStates', 'secrets', 'rules', 'chapters', 'recaps'];
        for (const name of categories) {
            const label = this.document.createElement('label');
            label.className = 'nm-next-setting nm-next-setting-checkbox';
            const input = this.document.createElement('input');
            input.type = 'checkbox';
            input.checked = configured.has(name);
            input.dataset.settingPath = 'lorebook.syncCategories.' + name;
            const caption = this.document.createElement('span');
            caption.textContent = titleFor(name);
            label.append(input, caption);
            const handler = () => {
                const next = new Set(this.repository.get('lorebook.syncCategories') || []);
                if (input.checked) next.add(name); else next.delete(name);
                void this.repository.update({ lorebook: { syncCategories: [...next] } })
                    .then(() => this.setStatus('Saved Lorebook Categories'))
                    .catch(error => this.setStatus('Could not save Lorebook Categories: ' + String(error?.message || error)));
            };
            input.addEventListener('change', handler);
            this.listeners.push(() => input.removeEventListener('change', handler));
            body.appendChild(label);
        }
        details.appendChild(body);
        return details;
    }

    _makePromptFields() {
        const details = this.document.createElement('details');
        details.className = 'nm-next-settings-group';
        const summary = this.document.createElement('summary');
        summary.textContent = 'Custom Prompt Templates';
        details.appendChild(summary);
        const body = this.document.createElement('div');
        body.className = 'nm-next-settings-fields';
        const prompts = this.repository.get('prompts');
        for (const name of ['extraction']) {
            const label = this.document.createElement('label');
            label.className = 'nm-next-setting nm-next-setting-prompt';
            const caption = this.document.createElement('span');
            caption.textContent = titleFor(name);
            const textarea = this.document.createElement('textarea');
            textarea.rows = 4;
            textarea.value = String(prompts[name] || '');
            label.append(caption, textarea);
            const handler = () => void this.repository.update({ prompts: { [name]: textarea.value } })
                .then(() => this.setStatus('Saved ' + titleFor(name) + ' prompt'))
                .catch(error => this.setStatus('Prompt save failed: ' + String(error?.message || error)));
            textarea.addEventListener('change', handler);
            this.listeners.push(() => textarea.removeEventListener('change', handler));
            body.appendChild(label);
        }
        details.appendChild(body);
        return details;
    }

    _makeDataManagement() {
        const section = this.document.createElement('section');
        section.className = 'nm-next-data-management';
        const heading = this.document.createElement('h3');
        heading.textContent = 'Storage & data';
        const description = this.document.createElement('p');
        description.textContent = 'Remove saved memory records, ICA portraits, snapshots and background jobs. Extension settings are kept.';
        section.append(heading, description);
        const current = this.document.createElement('button');
        current.type = 'button';
        current.className = 'nm-next-danger-action';
        current.textContent = 'Clear current chat data';
        current.dataset.action = 'clear-current-chat';
        const all = this.document.createElement('button');
        all.type = 'button';
        all.className = 'nm-next-danger-action nm-next-danger-action-all';
        all.textContent = 'Clear all stories data';
        all.dataset.action = 'clear-all-stories';
        const note = this.document.createElement('small');
        note.textContent = 'Clearing all stories cannot be undone. Export a backup first if you may need this data.';
        section.append(current, all, note);
        const bind = (button, key, label) => {
            const handler = async () => {
                button.disabled = true;
                this.setStatus(label + '…');
                this.setOperationProgress({
                    state: 'running', operation: label, completed: 0, attempted: 0, total: 1,
                    unit: 'steps', detail: 'In progress…',
                });
                try {
                    const result = await this.actions[key]();
                    const message = result?.summary || (result?.previewReady ? 'Package preview ready.' : label + ' completed');
                    this.setStatus(message);
                    this.setOperationProgress({
                        state: 'completed', operation: label, completed: 1, attempted: 1, total: 1,
                        unit: 'steps', detail: message,
                    });
                    this.onStatus({ action: key, result });
                } catch (error) {
                    const message = label + ' failed: ' + String(error?.message || error);
                    this.setStatus(message);
                    this.setOperationProgress({
                        state: 'failed', operation: label, completed: 0, attempted: 1, total: 1,
                        failed: 1, unit: 'steps', detail: message,
                    });
                    this.onStatus({ action: key, error });
                } finally {
                    button.disabled = false;
                }
            };
            button.addEventListener('click', handler);
            this.listeners.push(() => button.removeEventListener('click', handler));
        };
        bind(current, 'clearCurrentChat', 'Clear current chat data');
        bind(all, 'clearAllStories', 'Clear all stories data');
        return section;
    }

    _makeActions() {
        const container = this.document.createElement('div');
        container.className = 'nm-next-settings-actions';
        const actions = [
            ['manualExtraction', 'Manual Memory Extraction'],
            ['ingestNow', 'Process new messages'],
            ['fullScan', 'Run full memory scan'],
            ['wkwNow', 'Run WKW extraction'],
            ['generateRecap', 'Generate recap'],
            ['mergeChapters', 'Merge chapters by record ID'],
            ['indexMemory', 'Rebuild memory search index'],
            ['inspectJobs', 'Inspect background jobs'],
            ['cancelJob', 'Cancel background job by ID'],
            ['refreshAvatars', 'Refresh character portraits'],
            ['syncLorebook', 'Preview and sync Lorebook'],
            ['exportMemory', 'Export memory package'],
            ['exportNif', 'Export .nif.json backup'],
            ['importMemory', 'Import package / backup'],
        ];
        for (const [key, label] of actions) {
            if (typeof this.actions[key] !== 'function') continue;
            const button = this.document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            if (key === 'manualExtraction') {
                const openHandler = () => this._openManualExtractionDialog(container);
                button.addEventListener('click', openHandler);
                this.listeners.push(() => button.removeEventListener('click', openHandler));
                container.appendChild(button);
                continue;
            }
            const handler = async () => {
                button.disabled = true;
                this.setStatus(label + '…');
                this.setOperationProgress({
                    state: 'running', operation: label, completed: 0, attempted: 0, total: 1,
                    unit: 'steps', detail: 'In progress…',
                });
                try {
                    const result = await this.actions[key]();
                    const message = result?.summary || (result?.previewReady ? 'Package preview ready.' : label + ' completed');
                    this.setStatus(message);
                    this.setOperationProgress({
                        state: 'completed', operation: label, completed: 1, attempted: 1, total: 1,
                        unit: 'steps', detail: message,
                    });
                    this.onStatus({ action: key, result });
                } catch (error) {
                    const message = label + ' failed: ' + String(error?.message || error);
                    this.setStatus(message);
                    this.setOperationProgress({
                        state: 'failed', operation: label, completed: 0, attempted: 1, total: 1,
                        failed: 1, unit: 'steps', detail: message,
                    });
                    this.onStatus({ action: key, error });
                } finally {
                    button.disabled = false;
                }
            };
            button.addEventListener('click', handler);
            this.listeners.push(() => button.removeEventListener('click', handler));
            container.appendChild(button);
        }
        const progressWrap = this.document.createElement('section');
        progressWrap.className = 'nm-next-extraction-progress';
        progressWrap.hidden = true;
        progressWrap.setAttribute('aria-live', 'polite');
        const progressLabel = this.document.createElement('div');
        progressLabel.className = 'nm-next-extraction-progress-label';
        progressLabel.textContent = 'Operation progress: idle';
        const progress = this.document.createElement('progress');
        progress.className = 'nm-next-extraction-progress-bar';
        progress.max = 100;
        progress.value = 0;
        progress.setAttribute('aria-label', 'Memory operation progress');
        const progressDetail = this.document.createElement('small');
        progressDetail.className = 'nm-next-extraction-progress-detail';
        progressDetail.textContent = '0 / 0 extracted';
        const progressFailures = this.document.createElement('div');
        progressFailures.className = 'nm-next-extraction-progress-failures';
        progressFailures.setAttribute('role', 'status');
        const dismissProgress = this.document.createElement('button');
        dismissProgress.type = 'button';
        dismissProgress.className = 'nm-next-progress-dismiss';
        dismissProgress.textContent = 'Dismiss';
        dismissProgress.setAttribute('aria-label', 'Dismiss operation progress');
        const dismissProgressHandler = () => this.setOperationProgress({ state: 'idle', completed: 0, attempted: 0, total: 0 });
        dismissProgress.addEventListener('click', dismissProgressHandler);
        this.listeners.push(() => dismissProgress.removeEventListener('click', dismissProgressHandler));
        progressWrap.append(progressLabel, progress, progressDetail, progressFailures, dismissProgress);
        container.appendChild(progressWrap);
        this.extractionProgressFailures = progressFailures;
        this.extractionProgressWrap = progressWrap;
        this.extractionProgressElement = progress;
        this.extractionProgressLabel = progressLabel;
        this.extractionProgressDetail = progressDetail;
        return container;
    }

    _openManualExtractionDialog(container) {
        if (this.manualExtractionDialog) {
            this.manualExtractionDialog.hidden = false;
            this.manualExtractionDialog.focus();
            return this.manualExtractionDialog;
        }
        const dialog = this.document.createElement('section');
        dialog.className = 'nm-next-manual-extraction-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Manual Memory Extraction');
        dialog.tabIndex = -1;
        dialog.hidden = true;
        const title = this.document.createElement('h3');
        title.textContent = 'Manual Memory Extraction';
        const total = Math.max(0, Math.trunc(Number(this.getTranscriptCount()) || 0));
        const intro = this.document.createElement('p');
        intro.textContent = 'Choose engines and a message range. Current chat: ' + total + ' messages.';
        const engineLabel = this.document.createElement('label');
        engineLabel.textContent = 'Extraction engines';
        const engine = this.document.createElement('select');
        engine.setAttribute('aria-label', 'Extraction engines');
        for (const [value, label] of [['all','All engines'],['dynamicWiki','Dynamic Wiki'],['characterStates','Character States'],['wkw','WKW'],['custom','Custom combination']]) {
            const option = this.document.createElement('option'); option.value = value; option.textContent = label; engine.appendChild(option);
        }
        engineLabel.appendChild(engine);
        const custom = this.document.createElement('fieldset');
        custom.hidden = true;
        const legend = this.document.createElement('legend'); legend.textContent = 'Custom engine combination'; custom.appendChild(legend);
        const customInputs = {};
        for (const [key,label] of [['dynamicWiki','Dynamic Wiki'],['characterStates','Character States'],['wkw','WKW']]) {
            const labelNode = this.document.createElement('label');
            const input = this.document.createElement('input'); input.type = 'checkbox'; input.value = key; input.checked = true;
            labelNode.append(input, this.document.createTextNode(label)); custom.appendChild(labelNode); customInputs[key] = input;
        }
        const rangeLabel = this.document.createElement('label'); rangeLabel.textContent = 'Message selection';
        const rangeMode = this.document.createElement('select'); rangeMode.setAttribute('aria-label','Message selection');
        for (const [value,label] of [['first','First N messages'],['last','Last N messages'],['custom','Custom inclusive range']]) {
            const option = this.document.createElement('option'); option.value = value; option.textContent = label; rangeMode.appendChild(option);
        }
        rangeLabel.appendChild(rangeMode);
        const countWrap = this.document.createElement('label'); countWrap.textContent = 'Number of messages';
        const count = this.document.createElement('input'); count.type = 'number'; count.min = '1'; count.max = String(Math.max(1,total)); count.value = String(Math.max(1,total)); count.setAttribute('aria-label','Number of messages'); countWrap.appendChild(count);
        const rangeWrap = this.document.createElement('div'); rangeWrap.className = 'nm-next-manual-range-inputs'; rangeWrap.hidden = true;
        const startLabel = this.document.createElement('label'); startLabel.textContent = 'Start message';
        const start = this.document.createElement('input'); start.type = 'number'; start.min = '1'; start.value = '1'; start.setAttribute('aria-label','Start message'); startLabel.appendChild(start);
        const endLabel = this.document.createElement('label'); endLabel.textContent = 'End message';
        const end = this.document.createElement('input'); end.type = 'number'; end.min = '1'; end.max = String(Math.max(1,total)); end.value = String(Math.max(1,total)); end.setAttribute('aria-label','End message'); endLabel.appendChild(end);
        rangeWrap.append(startLabel,endLabel);
        const actions = this.document.createElement('div'); actions.className = 'nm-next-manual-dialog-actions';
        const submit = this.document.createElement('button'); submit.type = 'button'; submit.textContent = 'Start Extraction';
        const cancel = this.document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel';
        actions.append(submit,cancel);
        const result = this.document.createElement('p'); result.className = 'nm-next-manual-extraction-result'; result.setAttribute('role','status');
        dialog.append(title,intro,engineLabel,custom,rangeLabel,countWrap,rangeWrap,actions,result);
        container.appendChild(dialog);
        this.manualExtractionDialog = dialog;
        const updateVisibility = () => { custom.hidden = engine.value !== 'custom'; rangeWrap.hidden = rangeMode.value !== 'custom'; countWrap.hidden = rangeMode.value === 'custom'; };
        const onSubmit = async () => {
            if (!total) { result.textContent = 'There are no messages in the current chat.'; return; }
            const engines = engine.value === 'all' ? ['dynamicWiki','characterStates','wkw']
                : engine.value === 'custom' ? Object.entries(customInputs).filter(([,input])=>input.checked).map(([key])=>key)
                    : [engine.value];
            if (!engines.length) { result.textContent = 'Select at least one extraction engine.'; return; }
            let selection;
            if (rangeMode.value === 'custom') {
                const first = Math.trunc(Number(start.value)); const last = Math.trunc(Number(end.value));
                if (first < 1 || last < first || last > total) { result.textContent = 'Enter a valid inclusive range between 1 and ' + total + '.'; return; }
                selection = { mode:'custom', start:first, end:last };
            } else {
                const amount = Math.trunc(Number(count.value));
                if (amount < 1 || amount > total) { result.textContent = 'Enter a message count between 1 and ' + total + '.'; return; }
                selection = { mode:rangeMode.value, count:amount };
            }
            submit.disabled = true; result.textContent = 'Extraction running…'; this.setStatus('Manual Memory Extraction running…');
            try {
                const outcome = await this.actions.manualExtraction({ engines, selection });
                result.textContent = outcome?.summary || 'Manual extraction completed.';
                this.setStatus(result.textContent); this.onStatus({ action:'manualExtraction', result:outcome });
            } catch (error) {
                result.textContent = 'Extraction failed: ' + String(error?.message || error);
                this.setStatus(result.textContent); this.onStatus({ action:'manualExtraction', error });
            } finally { submit.disabled = false; }
        };
        const onCancel = () => { dialog.hidden = true; };
        const onEngine = () => updateVisibility();
        const onRange = () => updateVisibility();
        engine.addEventListener('change',onEngine); rangeMode.addEventListener('change',onRange);
        submit.addEventListener('click',onSubmit); cancel.addEventListener('click',onCancel);
        this.listeners.push(()=>engine.removeEventListener('change',onEngine),()=>rangeMode.removeEventListener('change',onRange),()=>submit.removeEventListener('click',onSubmit),()=>cancel.removeEventListener('click',onCancel));
        updateVisibility();
        dialog.hidden = false;
        dialog.focus();
        return dialog;
    }

    setOperationProgress(progress = {}) {
        this.setExtractionProgress({
            ...progress,
            operation: progress.operation || progress.engine || 'Memory operation',
            unit: progress.unit || 'steps',
        });
    }

    setExtractionProgress(progress = {}) {
        if (!this.extractionProgressElement) return;
        const state = String(progress.state || 'idle');
        this.extractionProgressWrap.hidden = state === 'idle' || state === 'pending' || Number(progress.total) <= 0;
        const completed = Math.max(0, Number(progress.completed) || 0);
        const attempted = Math.max(0, Number(progress.attempted) || 0);
        const total = Math.max(0, Number(progress.total) || 0);
        const failed = Math.max(0, Number(progress.failed) || 0);
        const skipped = Math.max(0, Number(progress.skipped) || 0);
        const percentage = total ? Math.max(0, Math.min(100, attempted / total * 100)) : 100;
        this.extractionProgressElement.value = percentage;
        this.extractionProgressLabel.textContent = 'Operation progress'
            + (progress.operation ? ' · ' + String(progress.operation) : progress.engine ? ' · ' + String(progress.engine) : '')
            + ': ' + state;
        this.extractionProgressDetail.textContent = progress.detail ? String(progress.detail)
            : progress.unit === 'steps' ? completed + ' / ' + total + ' steps completed'
                : completed + ' / ' + total + ' messages processed'
            + (progress.recordsExtracted !== undefined ? ' · ' + Math.max(0, Number(progress.recordsExtracted) || 0) + ' records returned' : '')
            + (Number(progress.recordsCreated) ? ' · ' + Number(progress.recordsCreated) + ' created' : '')
            + (Number(progress.recordsMerged) ? ' · ' + Number(progress.recordsMerged) + ' merged' : '')
            + (Number(progress.emptyExtractions) ? ' · ' + Number(progress.emptyExtractions) + ' messages produced no records' : '')
            + (failed ? ' · ' + failed + ' failed' : '')
            + (skipped ? ' · ' + skipped + ' skipped' : '')
            + (progress.deferred ? ' · ' + progress.deferred + ' deferred' : '');
        this.extractionProgressElement.setAttribute('aria-valuetext', completed + ' of ' + total + (progress.unit === 'steps' ? ' steps completed' : ' messages processed'));
        const reasons = Array.isArray(progress.failureReasons) ? progress.failureReasons : [];
        if (this.extractionProgressFailures) {
            this.extractionProgressFailures.textContent = reasons.length
                ? 'Failure details: ' + reasons.map(item => [item.engine, item.messageId ? 'message ' + item.messageId : '', item.stage || '', item.reason || 'Unknown failure'].filter(Boolean).join(' / ')).join('; ')
                : '';
        }
    }

    setStatus(message) {
        if (this.statusElement) {
            this.statusElement.textContent = String(message);
            this.statusElement.dataset.state = /failed|could not|error/i.test(String(message)) ? 'error' : /…|loading|running/i.test(String(message)) ? 'busy' : 'ready';
        }
    }

    unmount() {
        for (const remove of this.listeners.splice(0)) {
            try { remove(); } catch { /* best-effort listener cleanup */ }
        }
        for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
        this.mountRoot?.remove();
        this.mountRoot = null;
        this.root = null;
        this.statusElement = null;
    }
}
