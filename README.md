Nexus Memory for SillyTavern

A mobile-friendly, prefix-cache-safe multi-tier memory, epistemic tracking, and dynamic wiki extension for SillyTavern.

Key Features

• Prefix-Cache Protection (Cache-Lock + Static/Dynamic Split): Separates static canon/chapters from dynamic live depth to preserve prompt caching on providers like DeepSeek, Claude, OpenRouter, and Sarvam.
• 6 Structured Memory Tiers: Automatically tracks Rolling Recaps, Chapter Archives, Dynamic Wiki, Character States, Secrets & Known By, and Pinned Canon with per-tier token budgets and a segmented visual token bar.
• Epistemic Boundaries (knownBy / unknownTo): Prevents NPC omniscience by tracking who actually witnessed events or secrets and filtering context by characters present in the scene.
• Multi-Backend Routing & Failover: Route Fast Extraction, Heavy Chapter Merge / Contradiction Audit, and /nm-clip across separate Connection Manager profiles, OpenAI-compatible endpoints, or Gemini REST with automatic failover.
• Safety Nets & Inspector UI: Includes automatic scene checkpoints, swipe/delete rollback, manual-edit protection, an interactive Diff Review modal, duplicate scanning, and World Info (Lorebook) auto-sync.
• Slash Commands: /nm-scan, /nm-clip <text>, /nm-pin <fact>, and /nm-status.

Installation

1. Open SillyTavern -> Extensions tab (stacked blocks icon) -> Install extension.
2. Paste the repository URL:text
https://github.com/princesparrow2004/SillyTavern-NexusMemory
Use code with caution.
3. Click Install for all users (or Install just for me).

Quick Start (3 Steps)

1. Open Extensions -> Nexus Memory and expand Multi-Backend LLM Routing.
2. Select your preferred Connection Manager Profile for Fast Task (extraction) and Heavy Task (chapter merges & audits), or leave Mode C Fallback enabled to use your active SillyTavern API.
3. Chat normally—or click Inspector & Wiki anytime to view, edit, pin, or audit your story's memory.
