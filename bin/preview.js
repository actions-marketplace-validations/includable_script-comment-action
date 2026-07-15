#!/usr/bin/env node
'use strict'

// Local dry-run: runs a script and renders the PR comment this action would
// post, without posting anything.
//
// Usage:
//   node bin/preview.js 'npm run lint --silent'
//   node bin/preview.js --header 'Lint results' --comment-id lint 'npm run lint --silent'
//
// Options:
//   --header <text>       optional heading shown at the top of the comment
//   --comment-id <id>     sticky-comment identifier (default: script-comment)
//   --cwd <dir>           directory to run the script in
//
// The comment markdown is printed to stdout; the process exits with the
// script's exit code, mirroring whether the action would pass or fail.

const {
  buildMarker,
  runScript,
  buildCommentBody,
} = require('../src/script-comment.js')

function usageAndExit() {
  console.error(
    'Usage: preview.js [--header <text>] [--comment-id <id>] [--cwd <dir>] <script>'
  )
  process.exit(2)
}

function parseArgs(argv) {
  const args = { header: '', commentId: 'script-comment', cwd: undefined, positional: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--header') {
      args.header = argv[++i]
      if (args.header === undefined) usageAndExit()
    } else if (argv[i] === '--comment-id') {
      args.commentId = argv[++i]
      if (!args.commentId) usageAndExit()
    } else if (argv[i] === '--cwd') {
      args.cwd = argv[++i]
      if (!args.cwd) usageAndExit()
    } else {
      args.positional.push(argv[i])
    }
  }
  if (args.positional.length !== 1) usageAndExit()
  return args
}

function main() {
  const { header, commentId, cwd, positional } = parseArgs(process.argv.slice(2))
  const marker = buildMarker(commentId)
  const { output, exitCode } = runScript(positional[0], { cwd })

  console.error(
    `Script exited with code ${exitCode} — the action would ${exitCode === 0 ? 'pass' : 'FAIL'}.\n`
  )

  if (!output.trim()) {
    console.error('No output: the action would DELETE its comment (or do nothing if none exists).')
  } else {
    console.error('The action would post/update this comment:')
    console.error('─'.repeat(72))
    console.log(buildCommentBody({ marker, header, output }))
    console.error('─'.repeat(72))
  }

  process.exit(exitCode)
}

try {
  main()
} catch (err) {
  console.error(err.message || err)
  process.exit(1)
}
