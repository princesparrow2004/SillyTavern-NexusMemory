# Repository Navigation & Project State

Canonical map for the active Nexus Memory V4 repository.

## Active runtime

- **V4:** `v4/`; root `index.js` loads `v4/index.js`, and root `manifest.json` loads `v4/style.css`.
- **V1:** behavioural/source baseline restored from commit `52a09bb51b2e4650b48d351a1001c51a51f50d70`.
- **V2:** legacy reference implementation, preserved on `archive/main-before-v4-promotion` and `archive-v1-v2`.
- **V3:** historical/development generation under `v3/`, retained on `greenfield-next`.

## Important entry points

| Need | Start with |
|---|---|
| Active extension | `index.js`, `manifest.json`, `v4/` |
| V2 historical implementation record | `IMPLEMENTATION_SPEC.md` |
| V3 implementation | `v3/README.md` |
| V3 architecture and acceptance | `v3/ARCHITECTURE.md`, `v3/ACCEPTANCE.md` |
| V3 CI definition | `.github/workflows/nexus-v3.yml` |
| V4 overview | `v4/README.md` |
| V4 stage checklist | `v4/IMPLEMENTATION_CHECKLIST.md` |
| V4 CI definition | `.github/workflows/nexus-v4.yml` |

## Branch layout

- `main` is the active V4 branch.
- `greenfield-next` is retained as the ongoing development branch.
- `archive/main-before-v4-promotion` preserves the former `main` head (`95a1a9bae3b09ed49faea61fa133b3f44a0a91dd`) and legacy V2 root.
- `archive-v1-v2` remains the historical V1/V2 archive.

The V2 regression workflow is scoped to `archive/main-before-v4-promotion`; it must not assert that V2 remains the active root on V4 `main`. V3 CI remains scoped to `greenfield-next`. V4 CI runs on both `greenfield-next` and `main`.

## Current acceptance status

- Stage 5: implemented and CI-verified.
- Stage 6 automated regression: 87/87 passed.
- Live SillyTavern acceptance: outstanding; do not claim release readiness until verified in a real host instance.
- Stage 4: administratively closed by explicit user override; live verification was waived and is not claimed.
