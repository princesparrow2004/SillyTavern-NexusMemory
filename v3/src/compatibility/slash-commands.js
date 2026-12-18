/**
 * Next-owned Sillytavern slash command integration.
 * Only exposes operations backed by Greenfield Next services.
 */
function normalizeArgument(value) {
    return Array.isArray(value) ? value.join(' ').trim() : String(value ?? '').trim();
}

const HELP = 'Nexus Memory commands: /nm help | status | ingest | wkw | recap | sync | migrate | preview [query] | reset | reconcile <recordId> [json]; /nm-clip <text>';

export class NextSlashCommands {
    constructor({ getHostContext, getStatus = () => ({}), actions = {}, notify = () => {} } = {}) {
        this.getHostContext = getHostContext;
        this.getStatus = getStatus;
        this.actions = actions;
        this.notify = notify;
        this.names = [];
        this.registration = null;
    }

    register() {
        if (this.names.length) return true;
        let context;
        try { context = this.getHostContext?.() || {}; } catch { return false; }
        const parser = context.SlashCommandParser;
        const commandFactory = context.SlashCommand;
        if (parser && commandFactory && typeof parser.addCommandObject === 'function' && typeof commandFactory.fromProps === 'function') {
            const argument = context.SlashCommandArgument?.fromProps && context.ARGUMENT_TYPE
                ? [context.SlashCommandArgument.fromProps({ description: 'Subcommand and optional arguments', typeList: [context.ARGUMENT_TYPE.STRING], isRequired: false })]
                : [];
            const commands = [
                commandFactory.fromProps({
                    name: 'nm', callback: async (_named, value) => this.handle(value),
                    returns: 'Nexus Memory command result', splitUnnamedArgument: false,
                    unnamedArgumentList: argument, helpString: 'Nexus Memory Next commands. Run /nm help.',
                }),
                commandFactory.fromProps({
                    name: 'nm-clip', callback: async (_named, value) => this.handleClip(value),
                    returns: 'Nexus Memory clip extraction result', splitUnnamedArgument: false,
                    unnamedArgumentList: argument, helpString: 'Extract memory facts from supplied text.',
                }),
            ];
            for (const command of commands) parser.addCommandObject(command);
            this.registration = { kind: 'parser', parser, commands };
            this.names = ['nm', 'nm-clip'];
            return true;
        }
        if (typeof context.registerSlashCommand === 'function') {
            context.registerSlashCommand('nm', async (_args, value) => this.handle(value), [], 'Nexus Memory Next commands (/nm help)', true, true);
            context.registerSlashCommand('nm-clip', async (_args, value) => this.handleClip(value), [], 'Extract memory facts from supplied text', true, true);
            this.registration = { kind: 'legacy', context };
            this.names = ['nm', 'nm-clip'];
            return true;
        }
        return false;
    }

    unregister() {
        if (!this.names.length) return false;
        if (this.registration?.kind === 'parser') {
            const { parser } = this.registration;
            for (const name of this.names) {
                if (typeof parser.removeCommandObject === 'function') parser.removeCommandObject(name);
                else if (typeof parser.removeCommand === 'function') parser.removeCommand(name);
                else if (parser.commands?.delete) parser.commands.delete(name);
                else if (parser.commandObjects?.delete) parser.commandObjects.delete(name);
            }
        } else if (this.registration?.kind === 'legacy') {
            const unregister = this.registration.context.unregisterSlashCommand;
            if (typeof unregister === 'function') for (const name of this.names) unregister(name);
        }
        this.names = [];
        this.registration = null;
        return true;
    }

    async _run(name, ...args) {
        const action = this.actions[name];
        if (typeof action !== 'function') throw new Error('This command is not available in the current Next build: ' + name);
        return action(...args);
    }

    async handle(raw = '') {
        const parts = normalizeArgument(raw).trim().split(/\s+/).filter(Boolean);
        const command = (parts.shift() || 'help').toLowerCase();
        const argument = parts.join(' ');
        try {
            switch (command) {
                case 'help': return HELP;
                case 'status': return JSON.stringify(await this.getStatus());
                case 'ingest':
                case 'scan': return JSON.stringify(await this._run('ingest'));
                case 'wkw':
                case 'extract': return JSON.stringify(await this._run('wkw'));
                case 'recap': return JSON.stringify(await this._run('recap'));
                case 'sync':
                case 'lorebook': return JSON.stringify(await this._run('sync'));
                case 'preview': return JSON.stringify(await this._run('preview', argument));
                case 'migrate': return JSON.stringify(await this._run('migrate'));
                case 'reset': return JSON.stringify(await this._run('reset'));
                case 'reconcile': {
                    const recordId = parts.shift();
                    if (!recordId) throw new Error('Usage: /nm reconcile <recordId> [json proposed fields]');
                    const rawJson = parts.join(' ');
                    let proposed = {};
                    if (rawJson) {
                        try { proposed = JSON.parse(rawJson); }
                        catch (error) { throw new Error('Invalid reconciliation JSON: ' + String(error?.message || error)); }
                    }
                    if (!proposed || typeof proposed !== 'object' || Array.isArray(proposed)) {
                        throw new Error('Reconciliation proposed fields must be a JSON object');
                    }
                    return JSON.stringify(await this._run('reconcile', recordId, proposed));
                }
                default: return HELP;
            }
        } catch (error) {
            const message = String(error?.message || error);
            try { this.notify('error', message); } catch { /* host notification is best effort */ }
            return 'Error: ' + message;
        }
    }

    async handleClip(raw = '') {
        const text = normalizeArgument(raw);
        if (!text) return 'Error: Provide text to /nm-clip <text>.';
        try { return JSON.stringify(await this._run('clip', text)); }
        catch (error) {
            const message = String(error?.message || error);
            try { this.notify('error', message); } catch { /* best effort */ }
            return 'Error: ' + message;
        }
    }
}
