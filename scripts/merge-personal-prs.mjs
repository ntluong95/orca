#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'

function git(args, { capture = true, allowFailure = false } = {}) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: capture ? 'pipe' : 'inherit'
  })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0 && !allowFailure) {
    const details = capture ? `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim() : ''
    throw new Error(`git ${args.join(' ')} failed (${result.status}): ${details}`)
  }
  return result
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function mergeJson3Way(base, ours, theirs, keyPath = '') {
  if (deepEqual(ours, theirs)) {
    return ours
  }
  if (deepEqual(base, ours)) {
    return theirs
  }
  if (deepEqual(base, theirs)) {
    return ours
  }
  if (isPlainObject(ours) && isPlainObject(theirs)) {
    const baseObj = isPlainObject(base) ? base : {}
    const merged = {}
    const keys = Array.from(
      new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(baseObj)])
    ).sort()
    for (const key of keys) {
      const hasOurs = Object.hasOwn(ours, key)
      const hasTheirs = Object.hasOwn(theirs, key)
      const hasBase = Object.hasOwn(baseObj, key)
      const childPath = keyPath ? `${keyPath}.${key}` : key

      if (hasOurs && hasTheirs) {
        merged[key] = mergeJson3Way(
          hasBase ? baseObj[key] : undefined,
          ours[key],
          theirs[key],
          childPath
        )
      } else if (hasOurs) {
        // Keep upstream unless theirs explicitly deleted an existing base key.
        if (!hasBase || !deepEqual(baseObj[key], ours[key])) {
          merged[key] = ours[key]
        }
      } else if (hasTheirs) {
        // Add keys introduced on theirs; avoid re-adding keys upstream deleted intentionally.
        if (!hasBase) {
          merged[key] = theirs[key]
        }
      }
    }
    return merged
  }
  throw new Error(`Conflicting leaf values at JSON path "${keyPath || '<root>'}"`)
}

function mergeStringSet3Way(base, ours, theirs) {
  const baseSet = new Set(Array.isArray(base) ? base : [])
  const oursSet = new Set(Array.isArray(ours) ? ours : [])
  const theirsSet = new Set(Array.isArray(theirs) ? theirs : [])
  const merged = new Set()
  for (const item of oursSet) {
    if (!baseSet.has(item) || theirsSet.has(item)) {
      merged.add(item)
    }
  }
  for (const item of theirsSet) {
    if (!baseSet.has(item)) {
      merged.add(item)
    }
  }
  return Array.from(merged).sort()
}

function mergeProtectedCopyKeys3Way(base, ours, theirs) {
  if (!isPlainObject(ours) || !isPlainObject(theirs)) {
    throw new Error('Expected plain JSON objects in protected-copy-keys.json')
  }
  const baseObj = isPlainObject(base) ? base : {}
  return {
    keys: mergeStringSet3Way(baseObj.keys, ours.keys, theirs.keys),
    prefixes: mergeStringSet3Way(baseObj.prefixes, ours.prefixes, theirs.prefixes)
  }
}

function resolveJsonConflict3Way(filePath, merger) {
  const baseJson = readGitStageJson(1, filePath)
  const oursJson = readGitStageJson(2, filePath)
  const theirsJson = readGitStageJson(3, filePath)
  if (oursJson === undefined || theirsJson === undefined) {
    throw new Error(`Missing git stage JSON content while resolving ${filePath}`)
  }
  const mergedJson = merger(baseJson, oursJson, theirsJson)
  if (mergedJson === undefined) {
    throw new Error(`3-way JSON merge produced undefined for ${filePath}`)
  }
  writeFileSync(filePath, `${JSON.stringify(mergedJson, null, 2)}\n`)
  git(['add', filePath])
}

function readGitStageJson(stage, filePath) {
  const res = git(['show', `:${stage}:${filePath}`], { allowFailure: true })
  if (res.error) {
    throw res.error
  }
  if (res.status !== 0) {
    return undefined
  }
  return JSON.parse(res.stdout)
}

const forkUrl = process.env.FORK_URL || 'https://github.com/ntluong95/orca.git'
const specsRaw = process.env.PR_SPECS || '[]'
const specs = JSON.parse(specsRaw)

git(['config', 'user.name', 'ntluong95-bot'])
git(['config', 'user.email', 'ph.ntluong95@gmail.com'])

let lockfileNeedsRefresh = false

for (const spec of specs) {
  const { prNumber, branch } = spec
  const remoteRef = `refs/remotes/fork/${branch}`
  console.log(`\n==> Merging PR #${prNumber} (${branch})`)
  git(['fetch', '--no-tags', forkUrl, `refs/heads/${branch}:${remoteRef}`], { capture: false })

  const mergeResult = git(['merge', '--no-edit', remoteRef], { capture: true, allowFailure: true })
  if (mergeResult.status === 0) {
    console.log(`Merged PR #${prNumber} cleanly.`)
    continue
  }

  const unmerged = git(['diff', '--name-only', '--diff-filter=U'])
    .stdout.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  if (unmerged.length === 0) {
    git(['merge', '--abort'], { allowFailure: true })
    throw new Error(
      `PR #${prNumber} merge failed without unmerged files:\n${mergeResult.stdout}\n${mergeResult.stderr}`
    )
  }

  const unresolved = []
  for (const filePath of unmerged) {
    if (filePath === 'pnpm-lock.yaml') {
      console.log('Resolving mechanical conflict in pnpm-lock.yaml (taking upstream + refreshing lockfile).')
      git(['checkout', '--ours', 'pnpm-lock.yaml'])
      git(['add', 'pnpm-lock.yaml'])
      lockfileNeedsRefresh = true
    } else if (
      filePath === 'src/renderer/src/i18n/locales/en.json' ||
      filePath === 'src/shared/plugins/languages/protected-copy-keys.json'
    ) {
      const merger =
        filePath === 'src/renderer/src/i18n/locales/en.json'
          ? mergeJson3Way
          : mergeProtectedCopyKeys3Way
      console.log(`Resolving mechanical conflict in ${filePath} via 3-way JSON merge.`)
      try {
        resolveJsonConflict3Way(filePath, merger)
      } catch (error) {
        console.error(`Failed 3-way merge of ${filePath}:`, error)
        unresolved.push(filePath)
      }
    } else {
      unresolved.push(filePath)
    }
  }

  if (unresolved.length > 0) {
    console.error(`::error::PR #${prNumber} (${branch}) has unresolvable merge conflicts in: ${unresolved.join(', ')}`)
    git(['merge', '--abort'], { allowFailure: true })
    process.exit(1)
  }

  git(['commit', '--no-edit'], { capture: false })
  console.log(`Merged PR #${prNumber} after resolving mechanical conflicts.`)
}

const mergedSha = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
  encoding: 'utf8'
}).trim()

console.log(`\nMerge complete. HEAD=${mergedSha}, lockfile_refresh=${lockfileNeedsRefresh}`)

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `lockfile_refresh=${lockfileNeedsRefresh}\nmerged_sha=${mergedSha}\n`
  )
}
