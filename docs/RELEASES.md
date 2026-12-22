# Installation and release branches

- `main` is the tested, installable branch and the repository default branch.
- `dev` is the integration branch for approved development work.
- All implementation work is made on a short-lived branch created from `dev`, then proposed through a pull request into `dev`.
- Merge a work-branch PR into `dev` only after its GitHub Actions test and syntax-check workflow is green; wait for the post-merge `dev` workflow to pass.
- Do not merge `dev` into `main` unless the user explicitly says **release**. That release PR must pass CI before merge, and post-merge `main` CI must pass before treating the new `main` commit as installable.
- The `stable` branch is no longer part of the release workflow. Its GitHub ref remains pending deletion; do not recreate or promote it.

## Installing

In SillyTavern, open **Extensions → Install Extension** and enter this repository URL:

`https://github.com/princesparrow2004/SillyTavern-NexusMemory`

The repository default branch is `main`; do not add a branch suffix or select a development branch for normal installation.

Keep `auto_update: true` in the extension manifest. It enables SillyTavern's update behavior; it does not select a Git branch.
