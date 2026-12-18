# Repository Navigation & Project State

Canonical project map for future work in this repository.

## Canonical generation locations

- **V1:** repository root runtime files. Historical behavioural baseline; preserve.
- **V2:** `v2/`. Modular reference implementation; preserve as historical source.
- **V3:** `v3/`. Active clean-room development generation, including source, tests, architecture, parity audit, repair tracker and acceptance docs.
- **V4:** `v4/`. V4 implementation based directly on V1 commit 52a09bb51b2e4650b48d351a1001c51a51f50d70. Working files: v4/index.js, v4/settings.html, v4/style.css, v4/manifest.json; master checklist: v4/IMPLEMENTATION_CHECKLIST.md; project entry point: v4/README.md.

## Important entry points

| Need | Start with |
|---|---|
| Understand the whole repository | `README.md` |
| V3 implementation | `v3/README.md` |
| V3 technical architecture | `v3/ARCHITECTURE.md` |
| V3 known issues and live retests | `v3/REPAIR_TRACKER.md` |
| V3 parity against older generations | `v3/FEATURE_PARITY.md` |
| V3 release gates | `v3/ACCEPTANCE.md` |
| V3 CI definition | `.github/workflows/nexus-v3.yml` |
| V2 implementation record | `IMPLEMENTATION_SPEC.md` |
| V4 project overview | `v4/README.md` |
| V4 work plan and completion tracking | `v4/IMPLEMENTATION_CHECKLIST.md` |

## Naming and safety rules

- Never call V3 "Next" in project documentation; `next/` was a temporary folder name and has been renamed to `v3/`.
- The current working branch remains `greenfield-next` for continuity; branch name and generation name are intentionally distinct.
- `main` and `archive-v1-v2` remain strictly read-only.
- V3 CI and stability checks must remain intact.
- V4 work must not silently alter V1/V2 or weaken V3 safeguards.
- Record evidence and commit references when updating project status.
