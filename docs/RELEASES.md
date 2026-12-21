# Stable release channel

The `stable` branch is the recommended installation/update channel. The `main` branch is the development branch.

## Installing from stable

In SillyTavern, open **Extensions → Install Extension**, enter:

`https://github.com/princesparrow2004/SillyTavern-NexusMemory`

and select the `stable` branch in the branch selector before installing.

SillyTavern's extension manifest uses `auto_update: true` as a boolean that enables automatic updates when the SillyTavern package version changes. It does not select a Git branch. The branch is selected separately during installation; an installation made from `stable` remains on that branch when Git updates it.

Do not change `auto_update` to the string `"stable"`: that is not the manifest field's documented type. Keep it set to `true` and install from the `stable` branch.

## Release promotion

1. Work on a short-lived branch and open a PR to `main`.
2. Merge only after the full GitHub Actions test suite and JavaScript syntax check pass.
3. Wait for the post-merge `main` workflow run to pass.
4. Only then move the `stable` branch to that verified commit.
