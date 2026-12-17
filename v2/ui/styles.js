export const UI_STYLES = `
.nmv2-root {
    --nmv2-bg: #0a0b0e;
    --nmv2-panel: #12141c;
    --nmv2-panel-strong: #181b26;
    --nmv2-card: #12141c;
    --nmv2-input: #12141c;
    --nmv2-border: #232738;
    --nmv2-border-strong: #343a52;
    --nmv2-text: #f8fafc;
    --nmv2-muted: #94a3b8;
    --nmv2-accent: #8b5cf6;
    --nmv2-accent-2: #6366f1;
    --nmv2-ok: #10b981;
    --nmv2-warn: #f59e0b;
    --nmv2-danger: #f43f5e;
    --nmv2-info: #06b6d4;
    --nmv2-entity: #3b82f6;
    --nmv2-fact: #10b981;
    --nmv2-event: #f97316;
    --nmv2-relationship: #ec4899;
    --nmv2-knowledge: #a855f7;
    --nmv2-radius: 10px;
    box-sizing: border-box;
    color: var(--nmv2-text);
    color-scheme: dark;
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
    box-shadow: 0 0 0 1px rgba(99, 102, 241, 0.06), 0 12px 32px rgba(0, 0, 0, 0.45);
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
.nmv2-brand strong { font-size: 15px; color: var(--nmv2-text); }
.nmv2-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--nmv2-border);
    background: var(--nmv2-panel-strong);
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
.nmv2-dot.nmv2-ok { background: var(--nmv2-ok); box-shadow: 0 0 8px rgba(16, 185, 129, 0.55); }
.nmv2-dot.nmv2-warn { background: var(--nmv2-warn); box-shadow: 0 0 8px rgba(245, 158, 11, 0.55); }
.nmv2-dot.nmv2-danger { background: var(--nmv2-danger); box-shadow: 0 0 8px rgba(244, 63, 94, 0.55); }
.nmv2-header-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.nmv2-btn {
    appearance: none;
    border: 1px solid var(--nmv2-border);
    background: var(--nmv2-panel-strong);
    color: var(--nmv2-text);
    border-radius: 8px;
    padding: 7px 10px;
    min-height: 38px;
    font: inherit;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    transition: background 140ms ease, border-color 140ms ease, box-shadow 140ms ease, transform 80ms ease;
}
.nmv2-btn:hover { background: #1f2330; border-color: var(--nmv2-border-strong); }
.nmv2-btn:active { transform: translateY(1px); background: #151822; }
.nmv2-btn:focus-visible { outline: 2px solid var(--nmv2-accent); outline-offset: 2px; box-shadow: 0 0 0 4px rgba(139, 92, 246, 0.22); }
.nmv2-btn[disabled], .nmv2-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
    background: #12141c;
    color: #64748b;
    border-color: #1c2030;
    box-shadow: none;
    transform: none;
}
.nmv2-btn-primary {
    border-color: transparent;
    background: linear-gradient(135deg, #6366f1, #8b5cf6);
    color: #ffffff;
    box-shadow: 0 2px 10px rgba(99, 102, 241, 0.28);
}
.nmv2-btn-primary:hover {
    background: linear-gradient(135deg, #7477f5, #9b6ff8);
    border-color: transparent;
    box-shadow: 0 4px 16px rgba(139, 92, 246, 0.38);
}
.nmv2-btn-primary:active { background: linear-gradient(135deg, #4f52e0, #7c4fe0); }
.nmv2-btn-primary:focus-visible { outline-color: #c4b5fd; }
.nmv2-btn-primary[disabled], .nmv2-btn-primary:disabled {
    background: #2a2d45;
    color: #94a3b8;
    border-color: #343a52;
    box-shadow: none;
}
.nmv2-btn-danger { border-color: rgba(244, 63, 94, 0.55); background: rgba(244, 63, 94, 0.12); color: #fecdd3; }
.nmv2-btn-danger:hover { background: rgba(244, 63, 94, 0.2); border-color: rgba(244, 63, 94, 0.8); }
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
    background: var(--nmv2-panel);
    color: var(--nmv2-text);
    overflow-wrap: anywhere;
}
.nmv2-banner-success { border-color: rgba(16, 185, 129, 0.55); background: rgba(16, 185, 129, 0.12); color: #d1fae5; }
.nmv2-banner-error { border-color: rgba(244, 63, 94, 0.55); background: rgba(244, 63, 94, 0.12); color: #ffe4e6; }
.nmv2-banner button { background: transparent; border: 0; color: inherit; font-size: 18px; line-height: 1; cursor: pointer; min-width: 32px; min-height: 32px; }
.nmv2-banner button:focus-visible { outline: 2px solid var(--nmv2-accent); outline-offset: 2px; }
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
    background: var(--nmv2-panel-strong);
    color: var(--nmv2-text);
    font-size: 11px;
    white-space: nowrap;
}
.nmv2-pill-ok { border-color: rgba(16, 185, 129, 0.55); background: rgba(16, 185, 129, 0.14); color: #a7f3d0; }
.nmv2-pill-warn { border-color: rgba(245, 158, 11, 0.55); background: rgba(245, 158, 11, 0.14); color: #fde68a; }
.nmv2-pill-danger { border-color: rgba(244, 63, 94, 0.55); background: rgba(244, 63, 94, 0.14); color: #fecdd3; }
.nmv2-pill-info { border-color: rgba(6, 182, 212, 0.55); background: rgba(6, 182, 212, 0.14); color: #a5f3fc; }
.nmv2-pill-muted { color: var(--nmv2-muted); background: rgba(148, 163, 184, 0.08); }
.nmv2-pill-entity { border-color: rgba(59, 130, 246, 0.55); background: rgba(59, 130, 246, 0.14); color: #bfdbfe; }
.nmv2-pill-fact { border-color: rgba(16, 185, 129, 0.55); background: rgba(16, 185, 129, 0.14); color: #a7f3d0; }
.nmv2-pill-event { border-color: rgba(249, 115, 22, 0.55); background: rgba(249, 115, 22, 0.14); color: #fed7aa; }
.nmv2-pill-relationship { border-color: rgba(236, 72, 153, 0.55); background: rgba(236, 72, 153, 0.14); color: #fbcfe8; }
.nmv2-pill-knowledge_claim { border-color: rgba(168, 85, 247, 0.55); background: rgba(168, 85, 247, 0.14); color: #e9d5ff; }
.nmv2-nav {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 5px;
    width: 100%;
    min-width: 0;
    padding: 2px 0;
}
.nmv2-nav-item {
    box-sizing: border-box;
    min-width: 0;
    width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: clip;
    overflow-wrap: normal;
    text-align: center;
    padding: 7px 2px;
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    border: 1px solid var(--nmv2-border);
    background: var(--nmv2-panel-strong);
    color: var(--nmv2-text);
    border-radius: 999px;
    min-height: 38px;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
    transition: background 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
}
.nmv2-nav-item:hover { background: #1f2330; border-color: var(--nmv2-border-strong); }
.nmv2-nav-item:focus-visible { outline: 2px solid var(--nmv2-accent); outline-offset: 2px; box-shadow: 0 0 0 4px rgba(139, 92, 246, 0.22); }
.nmv2-nav-item.active {
    border-color: transparent;
    background: linear-gradient(135deg, #6366f1, #8b5cf6);
    color: #ffffff;
    box-shadow: 0 2px 10px rgba(99, 102, 241, 0.3);
}
.nmv2-nav-item.active:hover { background: linear-gradient(135deg, #7477f5, #9b6ff8); }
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
.nmv2-section > summary, .nmv2-section-title { font-weight: 600; font-size: 13px; color: var(--nmv2-text); }
.nmv2-section > summary { cursor: pointer; }
.nmv2-section > summary::marker { color: var(--nmv2-accent); }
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
    background: var(--nmv2-input);
    color: var(--nmv2-text);
    caret-color: var(--nmv2-accent);
    padding: 8px 9px;
    min-height: 40px;
    font: inherit;
    font-size: 16px;
    touch-action: manipulation;
    transition: border-color 140ms ease, box-shadow 140ms ease;
}
.nmv2-input::placeholder, .nmv2-textarea::placeholder { color: var(--nmv2-muted); opacity: 1; }
.nmv2-select option { background: #12141c; color: #f8fafc; }
.nmv2-textarea { min-height: 84px; resize: vertical; }
.nmv2-input:focus, .nmv2-select:focus, .nmv2-textarea:focus {
    outline: 2px solid var(--nmv2-accent);
    outline-offset: 1px;
    border-color: var(--nmv2-accent);
    box-shadow: 0 0 0 3px rgba(139, 92, 246, 0.18);
}
.nmv2-input:disabled, .nmv2-select:disabled, .nmv2-textarea:disabled {
    background: #0f1117;
    color: #64748b;
    border-color: #1c2030;
    opacity: 1;
    cursor: not-allowed;
}
.nmv2-check { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; cursor: pointer; color: var(--nmv2-text); }
.nmv2-check input { width: 18px; height: 18px; accent-color: var(--nmv2-accent); }
.nmv2-check input:focus-visible { outline: 2px solid var(--nmv2-accent); outline-offset: 2px; }
.nmv2-hint { color: var(--nmv2-muted); font-size: 12px; overflow-wrap: anywhere; }
.nmv2-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.nmv2-pre {
    margin: 0;
    padding: 8px;
    border: 1px solid var(--nmv2-border);
    border-radius: 8px;
    background: #0a0b0e;
    color: var(--nmv2-text);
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
    background: var(--nmv2-card);
    padding: 9px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
}
.nmv2-card-clickable { cursor: pointer; touch-action: manipulation; }
.nmv2-card-clickable:hover {
    border-color: var(--nmv2-accent);
    background: var(--nmv2-panel-strong);
    box-shadow: 0 0 0 1px rgba(139, 92, 246, 0.18), 0 4px 14px rgba(0, 0, 0, 0.3);
}
.nmv2-card-clickable:focus-visible { outline: 2px solid var(--nmv2-accent); outline-offset: 2px; }
.nmv2-card-title { font-weight: 600; color: var(--nmv2-text); overflow-wrap: anywhere; }
.nmv2-editor, [data-region="record-editor"], [data-region="wkw-editor"] {
    box-sizing: border-box;
    min-width: 0;
    max-width: 100%;
    width: 100%;
}
.nmv2-editor input, .nmv2-editor select, .nmv2-editor textarea,
[data-region="record-editor"] input, [data-region="record-editor"] select, [data-region="record-editor"] textarea,
[data-region="wkw-editor"] input, [data-region="wkw-editor"] select, [data-region="wkw-editor"] textarea {
    box-sizing: border-box;
    min-width: 0;
    max-width: 100%;
}
.nmv2-card-text { color: var(--nmv2-text); white-space: pre-wrap; overflow-wrap: anywhere; }
.nmv2-list { display: flex; flex-direction: column; gap: 8px; }
.nmv2-empty { color: var(--nmv2-muted); padding: 10px; text-align: center; }
.nmv2-split { display: grid; gap: 10px; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); align-items: start; }
.nmv2-editor {
    border-color: var(--nmv2-accent);
    box-shadow: 0 0 0 1px rgba(139, 92, 246, 0.25), 0 0 18px rgba(139, 92, 246, 0.12);
}
.nmv2-kv { display: grid; grid-template-columns: minmax(110px, 0.35fr) minmax(0, 1fr); gap: 4px 8px; font-size: 12px; }
.nmv2-kv dt { color: var(--nmv2-muted); }
.nmv2-kv dd { margin: 0; color: var(--nmv2-text); overflow-wrap: anywhere; white-space: pre-wrap; }
.nmv2-type-chip { border: 1px solid var(--nmv2-border-strong); border-radius: 999px; background: rgba(148, 163, 184, 0.07); }
.nmv2-type-entity { border: 1px solid rgba(59, 130, 246, 0.65); background: rgba(59, 130, 246, 0.12); }
.nmv2-type-fact { border: 1px solid rgba(16, 185, 129, 0.65); background: rgba(16, 185, 129, 0.12); }
.nmv2-type-event { border: 1px solid rgba(249, 115, 22, 0.65); background: rgba(249, 115, 22, 0.12); }
.nmv2-type-relationship { border: 1px solid rgba(236, 72, 153, 0.65); background: rgba(236, 72, 153, 0.12); }
.nmv2-type-knowledge_claim { border: 1px solid rgba(168, 85, 247, 0.65); background: rgba(168, 85, 247, 0.12); }
.nmv2-stat-protected { border-left: 3px solid var(--nmv2-warn); }
.nmv2-stat-conflict { border-left: 3px solid var(--nmv2-danger); }
.nmv2-stat-v1 { border-left: 3px solid var(--nmv2-info); }
.nmv2-v1 { border-left: 3px solid var(--nmv2-info); }
.nmv2-modal-layer {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(0, 0, 0, 0.75);
    touch-action: pan-y;
}
.nmv2-modal {
    width: 100%;
    max-width: 480px;
    max-height: 85dvh;
    max-height: min(85dvh, 85vh);
    margin: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    border: 1px solid var(--nmv2-border);
    border-radius: 12px;
    background: var(--nmv2-panel);
    color: var(--nmv2-text);
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(99, 102, 241, 0.12);
    padding: 12px;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
}
.nmv2-modal-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.nmv2-modal-title { font-weight: 600; font-size: 14px; color: var(--nmv2-text); }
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
    .nmv2-modal-layer { padding: max(16px, env(safe-area-inset-top)) 12px max(16px, env(safe-area-inset-bottom)); }
    .nmv2-modal { max-height: 85dvh; max-height: min(85dvh, 85vh); padding: 10px; }
    .nmv2-nav { gap: 3px; grid-template-columns: repeat(5, minmax(0, 1fr)); }
    .nmv2-nav-item { min-height: 44px; font-size: 10px; padding-inline: 1px; border-radius: 8px; }
    .nmv2-btn { min-height: 44px; }
    .nmv2-input, .nmv2-select, .nmv2-textarea { min-height: 44px; }
}
@media (max-width: 390px) {
    .nmv2-nav { gap: 2px; }
    .nmv2-nav-item { font-size: 9px; padding-inline: 0; letter-spacing: -0.15px; }
}
@media (prefers-reduced-motion: reduce) {
    .nmv2-root *, .nmv2-root *::before, .nmv2-root *::after {
        scroll-behavior: auto !important;
        transition: none !important;
        animation: none !important;
    }
}
`;
