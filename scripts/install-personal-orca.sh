#!/usr/bin/env bash
set -euo pipefail

REPO_OWNER_SLASH_NAME="ntluong95/orca"
RELEASE_TAG="personal-latest"
MANIFEST_URL="https://github.com/${REPO_OWNER_SLASH_NAME}/releases/download/${RELEASE_TAG}/build-manifest.json"
ZIP_URL="https://github.com/${REPO_OWNER_SLASH_NAME}/releases/download/${RELEASE_TAG}/orca-macos-arm64.zip"
APP_DEST="/Applications/Orca.app"

CHECK_ONLY=false
FORCE_INSTALL=false

for arg in "$@"; do
  case "$arg" in
    --check)
      CHECK_ONLY=true
      ;;
    --force)
      FORCE_INSTALL=true
      ;;
    -h|--help)
      cat <<'EOF'
Usage: update-orca-personal [--check] [--force]

Checks or installs the latest personal macOS arm64 Orca build from:
  https://github.com/ntluong95/orca/releases/tag/personal-latest

Options:
  --check   Print installed vs latest build metadata without modifying /Applications/Orca.app
  --force   Download and reinstall even if the installed version already matches
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "This updater supports macOS Apple Silicon (arm64) only." >&2
  exit 1
fi

read_installed_version() {
  local plist="${APP_DEST}/Contents/Info.plist"
  if [[ ! -f "$plist" ]]; then
    echo "none"
    return
  fi
  /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$plist" 2>/dev/null || echo "unknown"
}

manifest_json="$(curl -fsSL "$MANIFEST_URL" 2>/dev/null || true)"
if [[ -z "$manifest_json" ]]; then
  echo "No personal build found yet at ${MANIFEST_URL}." >&2
  echo "Trigger a build with: gh workflow run personal-mac-build.yml --repo ${REPO_OWNER_SLASH_NAME}" >&2
  exit 1
fi

parsed_info="$(node -e '
const m = JSON.parse(process.argv[1]);
const prs = (m.includedPrs || []).map((p) => `#${p}`).join(", ") || "none";
console.log([m.version || "-", m.officialTag || "-", m.upstreamSha || "-", m.mergedSha || "-", m.builtAt || "-", prs].join("\t"));
' "$manifest_json")"

IFS=$'\t' read -r latest_version official_tag upstream_sha merged_sha built_at included_prs <<< "$parsed_info"
installed_version="$(read_installed_version)"

echo "Installed : ${installed_version}"
echo "Latest    : ${latest_version}"
if [[ "$official_tag" != "-" ]]; then
  echo "Official  : ${official_tag}"
fi
echo "Upstream  : ${upstream_sha} (merged ${merged_sha})"
echo "PRs       : ${included_prs}"
echo "Built at  : ${built_at}"

if [[ "$CHECK_ONLY" == "true" ]]; then
  exit 0
fi

if [[ "$FORCE_INSTALL" != "true" && "$installed_version" == "$latest_version" ]]; then
  echo "Already up to date."
  exit 0
fi

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/orca-personal-update.XXXXXX")"
backup_app=""

cleanup() {
  if [[ -n "$backup_app" && -d "$backup_app" && ! -d "$APP_DEST" ]]; then
    mv "$backup_app" "$APP_DEST" 2>/dev/null || true
  fi
  rm -rf "$work_dir"
}
trap cleanup EXIT

zip_path="${work_dir}/orca-macos-arm64.zip"
extract_dir="${work_dir}/extract"
mkdir -p "$extract_dir"

echo "Downloading ${ZIP_URL}..."
curl -fL --progress-bar "$ZIP_URL" -o "$zip_path"

echo "Extracting bundle..."
ditto -x -k "$zip_path" "$extract_dir"

staged_app="${extract_dir}/Orca.app"
if [[ ! -x "${staged_app}/Contents/MacOS/Orca" ]]; then
  echo "Extracted archive does not contain a valid Orca.app executable." >&2
  exit 1
fi

if pgrep -x "Orca" >/dev/null 2>&1; then
  echo "Quitting running Orca..."
  osascript -e 'tell application "Orca" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do
    if ! pgrep -x "Orca" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
  if pgrep -x "Orca" >/dev/null 2>&1; then
    echo "Orca is still running. Close Orca manually and re-run update-orca-personal." >&2
    exit 1
  fi
fi

if [[ -d "$APP_DEST" ]]; then
  backup_app="${work_dir}/Orca.previous.app"
  mv "$APP_DEST" "$backup_app"
fi

mv "$staged_app" "$APP_DEST"
backup_app=""

xattr -cr "$APP_DEST" || true

echo "Updated ${APP_DEST} to ${latest_version}."
echo "Launch with: open -a Orca"
