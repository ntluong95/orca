# Orca Personal Build Branch

This orphan default branch (`personal-build`) automates personal macOS (`arm64`) builds of [`stablyai/orca`](https://github.com/stablyai/orca) synced with upstream `main` and merged with open feature PRs until upstream merges them:

- [PR #60939](https://github.com/stablyai/orca/pull/60939): Custom **Open in** app icons, Positron preset, and OS file manager icons
- [PR #61138](https://github.com/stablyai/orca/pull/61138): Visual **Orchestration Charts** builder (`Hierarchy` & `Pipeline`) and **Live Team Map**

Upstream auto-update checks (`stablyai/orca` release feed) are disabled on versions containing `-personal.` so official updates do not overwrite this build.

## Trigger a build

- **Automatic**: runs daily at `04:00 UTC` whenever upstream `main` or either unmerged PR moves.
- **Manual**:
  ```bash
  gh workflow run personal-mac-build.yml --repo ntluong95/orca -f force_rebuild=true
  ```

## Install / Update on macOS (Apple Silicon)

```bash
update-orca-personal          # install or update /Applications/Orca.app
update-orca-personal --check  # check current vs latest personal build
```
