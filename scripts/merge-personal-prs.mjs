#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'

function git(args, { capture = true, allowFailure = false, env } = {}) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: capture ? 'pipe' : 'inherit',
    ...(env ? { env } : {})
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

function orderedUnionKeys(ours, theirs, baseObj, preserveOursOrder) {
  const all = new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(baseObj)])
  if (!preserveOursOrder) {
    return Array.from(all).sort()
  }
  const oursKeys = Object.keys(ours)
  const extraKeys = Array.from(all)
    .filter((key) => !Object.hasOwn(ours, key))
    .sort()
  return [...oursKeys, ...extraKeys]
}

function mergeJson3Way(base, ours, theirs, keyPath = '', options = {}) {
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
    const preserveOursOrder = options.preserveTopLevelOrder === true && keyPath === ''
    const keys = orderedUnionKeys(ours, theirs, baseObj, preserveOursOrder)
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
          childPath,
          options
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

function mergePackageJson3Way(base, ours, theirs) {
  if (!isPlainObject(ours) || !isPlainObject(theirs)) {
    throw new Error('Expected plain JSON objects in package.json')
  }
  const merged = mergeJson3Way(base, ours, theirs, '', { preserveTopLevelOrder: true })
  // Always retain the official base release version on personal builds.
  if (typeof ours.version === 'string') {
    merged.version = ours.version
  }
  return merged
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

function resolveUnmergedFiles(unmerged) {
  const unresolved = []
  let needsLockfileRefresh = false
  for (const filePath of unmerged) {
    if (filePath === 'pnpm-lock.yaml') {
      console.log(
        'Resolving mechanical conflict in pnpm-lock.yaml (taking upstream + refreshing lockfile).'
      )
      git(['checkout', '--ours', 'pnpm-lock.yaml'])
      git(['add', 'pnpm-lock.yaml'])
      needsLockfileRefresh = true
    } else if (filePath === 'package.json') {
      console.log('Resolving conflict in package.json via 3-way JSON merge (keeping base version).')
      try {
        resolveJsonConflict3Way(filePath, mergePackageJson3Way)
        needsLockfileRefresh = true
      } catch (error) {
        console.error('Failed 3-way merge of package.json:', error)
        unresolved.push(filePath)
      }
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
  return { unresolved, needsLockfileRefresh }
}

function resolveTargetCommit(forkUrl, branch, pinnedSha) {
  const remoteRef = `refs/remotes/fork/${branch}`
  git(['fetch', '--no-tags', forkUrl, `refs/heads/${branch}:${remoteRef}`], { capture: false })
  if (pinnedSha && /^[0-9a-f]{40}$/i.test(pinnedSha)) {
    const hasPinned = git(['cat-file', '-e', `${pinnedSha}^{commit}`], { allowFailure: true })
    if (hasPinned.status === 0) {
      return pinnedSha
    }
  }
  return remoteRef
}

function resolveBaseOnUpstream(upstreamMainRef, targetCommit) {
  const mb = git(['merge-base', upstreamMainRef, targetCommit], { allowFailure: true })
  if (mb.status !== 0) {
    return null
  }
  const sha = mb.stdout.trim()
  return sha || null
}

function applyPr(spec, { forkUrl, upstreamMainRef }) {
  const { prNumber, branch, sha } = spec
  console.log(`\n==> Applying PR #${prNumber} (${branch})`)
  const prevHead = git(['rev-parse', 'HEAD']).stdout.trim()
  const targetCommit = resolveTargetCommit(forkUrl, branch, sha)
  const baseSha = resolveBaseOnUpstream(upstreamMainRef, targetCommit)
  const baseIsAncestor =
    baseSha !== null &&
    git(['merge-base', '--is-ancestor', baseSha, 'HEAD'], { allowFailure: true }).status === 0

  let mode = 'merge'
  let applyResult
  if (baseSha && !baseIsAncestor) {
    // Isolate only PR changes on top of its origin/main base so unreleased main commits stay out.
    mode = 'cherry-pick'
    console.log(
      `Upstream base ${baseSha.slice(0, 11)} is ahead of current HEAD; cherry-picking PR delta only.`
    )
    const squashedCommit = git([
      'commit-tree',
      `${targetCommit}^{tree}`,
      '-p',
      baseSha,
      '-m',
      `Apply PR #${prNumber} (${branch})`
    ]).stdout.trim()
    applyResult = git(['cherry-pick', '--no-edit', '--allow-empty', squashedCommit], {
      capture: true,
      allowFailure: true
    })
  } else {
    applyResult = git(['merge', '--no-edit', targetCommit], {
      capture: true,
      allowFailure: true
    })
  }

  let needsLockfileRefresh = false
  if (applyResult.status !== 0) {
    const unmerged = git(['diff', '--name-only', '--diff-filter=U'])
      .stdout.split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    if (unmerged.length === 0) {
      git([mode, '--abort'], { allowFailure: true })
      throw new Error(
        `PR #${prNumber} ${mode} failed without unmerged files:\n${applyResult.stdout}\n${applyResult.stderr}`
      )
    }

    const resolved = resolveUnmergedFiles(unmerged)
    needsLockfileRefresh = resolved.needsLockfileRefresh
    if (resolved.unresolved.length > 0) {
      git([mode, '--abort'], { allowFailure: true })
      return {
        ok: false,
        prNumber,
        branch,
        mode,
        files: resolved.unresolved
      }
    }

    if (mode === 'cherry-pick') {
      const hasStaged = git(['diff', '--cached', '--name-only']).stdout.trim().length > 0
      if (hasStaged) {
        git(['-c', 'core.editor=true', 'cherry-pick', '--continue'], {
          capture: false,
          env: { ...process.env, GIT_EDITOR: 'true' }
        })
      } else {
        git(['cherry-pick', '--skip'], { capture: false })
      }
    } else {
      git(['commit', '--no-edit'], { capture: false })
    }
    console.log(`Applied PR #${prNumber} (${mode}) after resolving mechanical conflicts.`)
  } else {
    console.log(`Applied PR #${prNumber} (${mode}) cleanly.`)
  }

  const changedFiles = git(['diff', '--name-only', prevHead, 'HEAD'])
    .stdout.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (changedFiles.includes('package.json')) {
    needsLockfileRefresh = true
  }

  return { ok: true, prNumber, branch, mode, needsLockfileRefresh }
}

const forkUrl = process.env.FORK_URL || 'https://github.com/ntluong95/orca.git'
const upstreamMainRef = process.env.UPSTREAM_MAIN_REF || 'origin/main'
const specsRaw = process.env.PR_SPECS || '[]'
const specs = JSON.parse(specsRaw)
const verifyOnly = process.env.VERIFY_ONLY === 'true'
const officialTag = process.env.OFFICIAL_TAG || 'HEAD'

git(['config', 'user.name', 'ntluong95-bot'])
git(['config', 'user.email', 'ph.ntluong95@gmail.com'])

let lockfileNeedsRefresh = false
const failures = []

for (const spec of specs) {
  const outcome = applyPr(spec, { forkUrl, upstreamMainRef })
  if (!outcome.ok) {
    failures.push(outcome)
    console.error(
      `::error::PR #${outcome.prNumber} (${outcome.branch}) has unresolvable ${outcome.mode} conflicts against ${officialTag}: ${outcome.files.join(', ')}`
    )
    if (!verifyOnly) {
      break
    }
    continue
  }
  if (outcome.needsLockfileRefresh) {
    lockfileNeedsRefresh = true
  }
}

if (failures.length > 0) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = failures
      .map(
        (f) =>
          `| PR #${f.prNumber} | \`${f.branch}\` | ${f.mode} | ${f.files.map((file) => `\`${file}\``).join(', ')} |`
      )
      .join('\n')
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Pre-Build Conflict Check Failed (\`${officialTag}\`)\n\n| PR | Branch | Mode | Conflicting Files |\n| --- | --- | --- | --- |\n${rows}\n`
    )
  }
  process.exit(1)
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
