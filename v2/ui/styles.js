export const UI_STYLES = `
.nmv2-root {
    --nmv2-bg: var(--SmartThemeBlurTintColor, rgba(18, 22, 30, 0.96));
    --nmv2-panel: var(--SmartThemeBodyColor, rgba(255, 255, 255, 0.04));
    --nmv2-panel-strong: rgba(255, 255, 255, 0.08);
    --nmv2-border: var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.14));
    --nmv2-text: var(--SmartThemeBodyColor, #e6edf7);
    --nmv2-muted: var(--SmartThemeEmColor, #9aa7b8);
    --nmv2-accent: var(--SmartThemeQuoteColor, #38bdf8);
    --nmv2-ok: #34d399;
    --nmv2-warn: #fbbf24;
    --nmv2-danger: #f87171;
    --nmv2-radius: 10px;
    box-sizing: border-box;
    color: var(--nmv2-text);
    font-size: 13px;
    line-height: 1.45;
    width: 100%;
    max-width: 100%;
    overflow-wrap: anywhere;
}
.nmv2-root *, .nmv2-root *::before, .nmv2-root *::after { box-sizing: border-box; }
.nmv2-root [hidden] { display: none !important; }
.nmv2-shell {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border: 1px solid var(--nmv2-border);
    border-radius: var(--nmv2-radius);
    background: var(--nmv2-bg);
    padding: 10px;
    max-height: min(86vh, 980px);
    overflow: hidden;
}
.nmv2-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
}
.nmv2-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
.nmv2-brand strong { font-size: 15px; }
.nmv2-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--nmv2-border);
    color: var(--nmv2-muted);
    font-size: 11px;
    white-space: nowrap;
}
.nmv2-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--nmv2-muted);
    flex: 0 0 auto;
}
.nmv2-dot.nmv2-ok { background: var(--nmv2-ok); }
.nmv2-dot.nmv2-warn { background: var(--nmv2-warn); }
.nmv2-dot.nmv2-danger { background: var(--nmv2-danger); }
.nmv2-header-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.nmv2-btn {
    appearance: none;
    border: 1px solid var(--nmv2-border);
    background: var(--nmv2-panel);
    color: var(--nmv2-text);
    border-radius: 8px;
    padding: 7px 10px;
    min-height: 38px;
    font: inherit;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    transition: background 120ms ease, border-color 120ms ease;
}
.nmv2-btn:hover { background: var(--nmv2-panel-strong); }
.nmv2-btn:active { transform: translateY(1px); }
.nmv2-btn:focus-visible { outline: 2px solid var(--nmv2-accent); outline-offset: 2px; }
.nmv2-btn[disabled] { opacity: 0.55; cursor: not-allowed; }
.nmv2-btn-primary { border-color: var(--nmv2-accent); background: rgba(56, 189, 248, 0.14); }
.nmv2-btn-danger { border-color: rgba(248, 113, 113, 0.6); color: #fecaca; }
.nmv2-btn-small { min-height: 32px; padding: 4px 8px; font-size: 12px; }
.nmv2-banners { display: flex; flex-direction: column; gap: 6px; }
.nmv2-banner {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--nmv2-border);
    overflow-wrap: anywhere;
}
.nmv2-banner-success { border-color: rgba(52, 211, 153, 0.55); background: rgba(52, 211, 153, 0.12); }
.nmv2-banner-error { border-color: rgba(248, 113, 113, 0.55); background: rgba(248, 113, 113, 0.12); }
.nmv2-banner button { background: transparent; border: 0; color: inherit; font-size: 18px; line-height: 1; cursor: pointer; min-width: 32px; min-height: 32px; }
.nmv2-status {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    padding: 6px 8px;
    border: 1px solid var(--nmv2-border);
    border-radius: 8px;
    background: var(--nmv2-panel);
    color: var(--nmv2-muted);
    font-size: 12px;
}
.nmv2-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1px solid var(--nmv2-border);
    background: rgba(255, 255, 255, 0.03);
    color: var(--nmv2-text);
    font-size: 11px;
    white-space: nowrap;
}
.nmv2-pill-ok { border-color: rgba(52, 211, 153, 0.5); color: #a7f3d0; }
.nmv2-pill-warn { border-color: rgba(251, 191, 36, 0.5); color: #fde68a; }
.nmv2-pill-danger { border-color: rgba(248, 113, 113, 0.5); color: #fecaca; }
.nmv2-pill-muted { color: var(--nmv2-muted); }
.nmv2-nav {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 2px;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: thin;
    touch-action: pan-x;
}
.nmv2-nav-item {
    flex: 0 0 auto;
    border: 1px solid var(--nmv2-border);
    background: var(--nmv2-panel);
    color: var(--nmv2-text);
    border-radius: 999px;
    padding: 7px 11px;
    min-height: 38px;
    font: inherit;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
}
.nmv2-nav-item.active { border-color: var(--nmv2-accent); background: rgba(56, 189, 248, 0.16); }
.nmv2-main {
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    padding-right: 2px;
    min-height: 0;
}
.nmv2-section {
    border: 1px solid var(--nmv2-border);
    border-radius: 8px;
    background: var(--nmv2-panel);
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
}
.nmv2-section > summary, .nmv2-section-title { font-weight: 600; font-size: 13px; }
.nmv2-section-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.nmv2-grid { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); }
.nmv2-grid-2 { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
.nmv2-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.nmv2-row-between { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
.nmv2-grow { flex: 1 1 180px; min-width: 0; }
.nmv2-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.nmv2-field > span, .nmv2-label { color: var(--nmv2-muted); font-size: 12px; }
.nmv2-input, .nmv2-select, .nmv2-textarea {
    width: 100%;
    min-width: 0;
    border: 1px solid var(--nmv2-border);
    border-radius: 8px;
    background: rgba(0, 0, 0, 0.18);
    color: var(--nmv2-text);
    padding: 8px 9px;
    min-height: 40px;
    font: inherit;
    font-size: 16px;
    touch-action: manipulation;
}
.nmv2-textarea { min-height: 84px; resize: vertical; }
.nmv2-input:focus, .nmv2-select:focus, .nmv2-textarea:focus { outline: 2px solid var(--nmv2-accent); outline-offset: 1px; }
.nmv2-check { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; cursor: pointer; }
.nmv2-check input { width: 18px; height: 18px; }
.nmv2-hint { color: var(--nmv2-muted); font-size: 12px; overflow-wrap: anywhere; }
.nmv2-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.nmv2-pre {
    margin: 0;
    padding: 8px;
    border: 1px solid var(--nmv2-border);
    border-radius: 8px;
    background: rgba(0, 0, 0, 0.22);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 320px;
    overflow: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
}
.nmv2-card {
    border: 1px solid var(--nmv2-border);
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.025);
    padding: 9px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
}
.nmv2-card-clickable { cursor: pointer; touch-action: manipulation; }
.nmv2-card-clickable:hover { border-color: var(--nmv2-accent); }
.nmv2-card-title { font-weight: 600; overflow-wrap: anywhere; }
.nmv2-card-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.nmv2-list { display: flex; flex-direction: column; gap: 8px; }
.nmv2-empty { color: var(--nmv2-muted); padding: 10px; text-align: center; }
.nmv2-split { display: grid; gap: 10px; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); align-items: start; }
.nmv2-editor { border-color: var(--nmv2-accent); }
.nmv2-kv { display: grid; grid-template-columns: minmax(110px, 0.35fr) minmax(0, 1fr); gap: 4px 8px; font-size: 12px; }
.nmv2-kv dt { color: var(--nmv2-muted); }
.nmv2-kv dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.nmv2-modal-layer {
    position: fixed;
    inset: 0;
    z-index: 100000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
    background: rgba(0, 0, 0, 0.62);
    touch-action: pan-y;
}
.nmv2-modal {
    width: min(920px, 100%);
    max-height: min(90vh, 900px);
    display: flex;
    flex-direction: column;
    gap: 8px;
    border: 1px solid var(--nmv2-border);
    border-radius: 12px;
    background: var(--nmv2-bg);
    color: var(--nmv2-text);
    padding: 12px;
    overflow: hidden;
}
.nmv2-modal-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.nmv2-modal-title { font-weight: 600; font-size: 14px; }
.nmv2-modal-body { overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.nmv2-modal-footer { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.nmv2-compact .nmv2-shell { padding: 7px; gap: 6px; }
.nmv2-compact .nmv2-section, .nmv2-compact .nmv2-card { padding: 7px; }
.nmv2-compact .nmv2-btn, .nmv2-compact .nmv2-nav-item { min-height: 32px; padding: 4px 8px; }
.nmv2-compact .nmv2-input, .nmv2-compact .nmv2-select, .nmv2-compact .nmv2-textarea { min-height: 34px; padding: 5px 7px; }
.nmv2-busy { opacity: 0.75; }
@media (max-width: 720px) {
    .nmv2-shell { max-height: none; padding: 8px; }
    .nmv2-main { overflow: visible; }
    .nmv2-split { grid-template-columns: minmax(0, 1fr); }
    .nmv2-grid, .nmv2-grid-2 { grid-template-columns: minmax(0, 1fr); }
    .nmv2-kv { grid-template-columns: minmax(0, 1fr); }
    .nmv2-modal { max-height: 94vh; padding: 10px; }
    .nmv2-btn, .nmv2-nav-item { min-height: 44px; }
    .nmv2-input, .nmv2-select, .nmv2-textarea { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
    .nmv2-root *, .nmv2-root *::before, .nmv2-root *::after {
        scroll-behavior: auto !important;
        transition: none !important;
        animation: none !important;
    }
}
`;
