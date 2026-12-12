# Orca Personal Build Branch

This orphan default branch (`personal-build`) automates personal macOS (`arm64`) builds of [`stablyai/orca`](https://github.com/stablyai/orca) anchored to the **latest official Orca release** (`releases/latest`) and merged with open feature PRs until upstream merges them:

- [PR #60939](https://github.com/stablyai/orca/pull/60939): Custom **Open in** app icons, Positron preset, and OS file manager icons
- [PR #61138](https://github.com/stablyai/orca/pull/61138): Visual **Orchestration Charts** builder (`Hierarchy` & `Pipeline`) and **Live Team Map**

Upstream auto-update checks (`stablyai/orca` release feed) are disabled on versions containing `-personal.` so official updates do not overwrite this build.

## Pre-build Conflict Check & Notifications

- **Official release tracking**: checks hourly (`15 * * * *`) against `stablyai/orca` `releases/latest` (or an optional `official_tag` input on manual dispatch).
- **Pre-build conflict gate (`verify-conflicts`)**: tests merging both enabled PRs onto the official release tag and applying `disable-upstream-updater.mjs` on `ubuntu-latest` before starting the macOS build. Unresolvable conflicts fail immediately instead of wasting macOS runner minutes.
- **Email notifications**: each completed build publishes a versioned non-prerelease GitHub Release (`v<official>-personal.<date>.<sha>`, triggering **Watch -> Releases** emails) alongside the moving `personal-latest` prerelease alias used by `update-orca-personal`.

## Trigger a build

- **Automatic**: checks hourly at `:15` UTC whenever `stablyai/orca` publishes a new official release or either unmerged PR moves.
- **Manual**:
  ```bash
  gh workflow run personal-mac-build.yml --repo ntluong95/orca -f force_rebuild=true
  ```

## Install / Update on macOS (Apple Silicon)

```bash
update-orca-personal          # install or update /Applications/Orca.app
update-orca-personal --check  # check current vs latest personal build
```
