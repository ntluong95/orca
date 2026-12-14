#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const GROUPS_FILE = 'config/build-plugins/main-chunk-groups.ts'
const BUDGET_GUARD_FILE = 'config/build-plugins/main-chunk-budget-guard.ts'
const MIN_PRE_SPLIT_BUDGET_KIB = 3072

if (!existsSync(GROUPS_FILE) || !existsSync(BUDGET_GUARD_FILE)) {
  console.log('[patch-personal-build-guards] chunk budget guard files not present; skipping')
  process.exit(0)
}

const groupsSource = readFileSync(GROUPS_FILE, 'utf8')
if (groupsSource.includes('cli-profile-startup')) {
  console.log(
    '[patch-personal-build-guards] upstream cli-profile-startup split already present; skipping'
  )
  process.exit(0)
}

const budgetSource = readFileSync(BUDGET_GUARD_FILE, 'utf8')
const pattern = /('orca-profiles\/profile-index-store'\s*:\s*)(\d+)(\s*\*\s*1024)/
const match = budgetSource.match(pattern)
if (!match) {
  console.log('[patch-personal-build-guards] profile-index-store budget pattern not found; skipping')
  process.exit(0)
}

const currentKib = Number(match[2])
if (currentKib >= MIN_PRE_SPLIT_BUDGET_KIB) {
  console.log(
    `[patch-personal-build-guards] profile-index-store budget already ${currentKib} KiB (>= ${MIN_PRE_SPLIT_BUDGET_KIB} KiB); skipping`
  )
  process.exit(0)
}

const updated = budgetSource.replace(pattern, `$1${MIN_PRE_SPLIT_BUDGET_KIB}$3`)
writeFileSync(BUDGET_GUARD_FILE, updated)
console.log(
  `[patch-personal-build-guards] raised pre-split profile-index-store budget from ${currentKib} KiB to ${MIN_PRE_SPLIT_BUDGET_KIB} KiB`
)
