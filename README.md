# Nexus Memory — Project Index

This repository contains multiple generations of Nexus Memory. Use this index as the canonical starting point; do not assume that the repository root is the current development generation.

## Generation map

| Generation | Location | Purpose | Status |
|---|---|---|---|
| V1 | Repository root runtime files | Original, battle-tested implementation and behavioural baseline | Preserved; do not modify during V3/V4 work |
| V2 | `v2/` | Modular implementation with canonical domain model and expanded memory semantics | Archived/reference generation |
| V3 | `v3/` | Clean-room successor with read-only transcript integration, scoped persistence and current stability/CI work | Active development; not release-ready |
| V4 | `v4/` | V1-led redesign with selectively recovered V2 semantics and V3 safety/engineering | Planning only; implementation has not started |

## Start here

- **V3 implementation and documentation:** [v3/README.md](v3/README.md)
- **V3 architecture:** [v3/ARCHITECTURE.md](v3/ARCHITECTURE.md)
- **V3 repair/stability tracker:** [v3/REPAIR_TRACKER.md](v3/REPAIR_TRACKER.md)
- **V3 feature parity audit:** [v3/FEATURE_PARITY.md](v3/FEATURE_PARITY.md)
- **V3 release acceptance gates:** [v3/ACCEPTANCE.md](v3/ACCEPTANCE.md)
- **V3 CI workflow:** [.github/workflows/nexus-v3.yml](.github/workflows/nexus-v3.yml)
- **V2 persistent implementation record:** [IMPLEMENTATION_SPEC.md](IMPLEMENTATION_SPEC.md)
- **V4 project overview:** [v4/README.md](v4/README.md)
- **V4 master checklist:** [v4/IMPLEMENTATION_CHECKLIST.md](v4/IMPLEMENTATION_CHECKLIST.md)

## Working rules

1. When referring to a generation, use only V1, V2, V3 or V4—not the temporary folder name `next`.
2. V3 source and documentation live under `v3/`; V4 planning and implementation live under `v4/`.
3. Keep `main` and `archive-v1-v2` read-only unless the user explicitly authorizes otherwise.
4. Keep V3's existing stability and CI coverage intact while V4 is planned or developed.
5. Never mark work complete without evidence. Distinguish code written, CI-verified and live SillyTavern-verified.
6. Update this index when canonical project locations or status change.

## Branch note

The current V3/V4 working branch is `greenfield-next` for historical continuity. The branch name is not the generation name: its V3 code is under `v3/`, and V4 planning is under `v4/`.
