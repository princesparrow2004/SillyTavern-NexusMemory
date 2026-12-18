# Nexus Memory

The active SillyTavern extension generation on `main` is **Nexus Memory V4**.

## Active version

- Runtime entry point: root `index.js`, which loads `v4/index.js`.
- Extension manifest: root `manifest.json`.
- V4 settings and runtime: `v4/`.
- V4 project status and acceptance gates: [v4/README.md](v4/README.md) and [v4/IMPLEMENTATION_CHECKLIST.md](v4/IMPLEMENTATION_CHECKLIST.md).

## Generation and branch map

| Branch | Purpose |
|---|---|
| `main` | Active V4 extension |
| `greenfield-next` | Development branch retained for continued V3/V4 work |
| `archive/main-before-v4-promotion` | Preserves the exact former `main` head before V4 promotion; legacy V2 root and its tests |
| `archive-v1-v2` | Historical V1/V2 archive |

The V4 promotion was performed on 2026-12-18. The former `main` head `95a1a9bae3b09ed49faea61fa133b3f44a0a91dd` is preserved on `archive/main-before-v4-promotion`. The old V2 release-gate workflow is scoped to that archive branch so it does not incorrectly require V2 to remain the active root generation.

## Stage status

- Stages 1–3: complete and user live-verified.
- Stage 4: administratively closed by explicit user override; live verification waived, not claimed.
- Stage 5: implementation complete and CI-verified.
- Stage 6: automated regression complete (87/87 tests); live SillyTavern acceptance remains outstanding.

**V4 is not marked release-ready until live acceptance is performed in a real SillyTavern instance.**

## Historical references

- V2 implementation record: [IMPLEMENTATION_SPEC.md](IMPLEMENTATION_SPEC.md).
- V3 documentation and implementation: `v3/`.
- V4 implementation and tests: `v4/`.
