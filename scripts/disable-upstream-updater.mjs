#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs'

const TARGET_FILES = [
  'src/main/updater/lifecycle/updater-setup.ts',
  'src/main/updater/lifecycle/updater-scheduling.ts',
  'src/main/updater/lifecycle/updater-menu-checks.ts'
]

const SEARCH = 'if (!app.isPackaged) {'
const REPLACEMENT = "if (!app.isPackaged || app.getVersion().includes('-personal.')) {"

for (const filePath of TARGET_FILES) {
  const source = readFileSync(filePath, 'utf8')
  if (source.includes(REPLACEMENT)) {
    console.log(`[disable-upstream-updater] already patched: ${filePath}`)
    continue
  }
  const occurrences = source.split(SEARCH).length - 1
  if (occurrences === 0) {
    throw new Error(
      `[disable-upstream-updater] Expected "${SEARCH}" in ${filePath} so personal builds skip upstream auto-updates, but found 0 matches.`
    )
  }
  const updated = source.replaceAll(SEARCH, REPLACEMENT)
  writeFileSync(filePath, updated)
  console.log(`[disable-upstream-updater] patched ${occurrences} occurrence(s) in ${filePath}`)
}
