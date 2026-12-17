import { UI_STYLES } from './styles.js';

export function renderV2Template({ rootId = 'nexus-memory-v2-settings' } = {}) {
    return `
<style id="nexus-memory-v2-styles">${UI_STYLES}</style>
<div id="${rootId}" class="nmv2-root" data-nmv2-root>
    <div class="nmv2-shell">
        <header class="nmv2-header">
            <div class="nmv2-brand">
                <span class="nmv2-dot" data-nmv2-status-dot></span>
                <strong>Nexus Memory v2</strong>
                <span class="nmv2-badge">Canonical</span>
            </div>
            <div class="nmv2-header-actions">
                <button type="button" class="nmv2-btn nmv2-btn-small" data-action="refresh">Refresh</button>
                <button type="button" class="nmv2-btn nmv2-btn-small" data-action="toggle-compact">Compact</button>
            </div>
        </header>
        <div class="nmv2-banners">
            <div class="nmv2-banner nmv2-banner-success" data-nmv2-success hidden>
                <span data-nmv2-success-text></span>
                <button type="button" data-action="dismiss-success" aria-label="Dismiss success message">×</button>
            </div>
            <div class="nmv2-banner nmv2-banner-error" data-nmv2-error hidden>
                <span data-nmv2-error-text></span>
                <button type="button" data-action="dismiss-error" aria-label="Dismiss error message">×</button>
            </div>
        </div>
        <div class="nmv2-status" data-nmv2-status></div>
        <nav class="nmv2-nav" data-nmv2-nav aria-label="Nexus Memory v2 navigation"></nav>
        <main class="nmv2-main" data-nmv2-main></main>
        <div class="nmv2-modal-layer" data-nmv2-modal hidden></div>
    </div>
</div>`;
}
