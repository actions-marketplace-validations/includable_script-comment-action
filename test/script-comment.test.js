'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const run = require('../src/script-comment.js')
const {
  buildMarker,
  runScript,
  buildCommentBody,
  MAX_BODY_LENGTH,
} = require('../src/script-comment.js')

test('buildMarker embeds the id and rejects unsafe characters', () => {
  assert.strictEqual(buildMarker('lint'), '<!-- script-comment-action:lint -->')
  assert.strictEqual(buildMarker(''), '<!-- script-comment-action:script-comment -->')
  assert.throws(() => buildMarker('a b'), /comment-id/)
  assert.throws(() => buildMarker('-->'), /comment-id/)
})

test('runScript captures stdout and exit code', () => {
  const ok = runScript('echo hello; echo world')
  assert.strictEqual(ok.output, 'hello\nworld\n')
  assert.strictEqual(ok.exitCode, 0)

  const fail = runScript('echo broken; exit 3')
  assert.strictEqual(fail.output, 'broken\n')
  assert.strictEqual(fail.exitCode, 3)
})

test('runScript stops at the first failing command (bash -e)', () => {
  const { output, exitCode } = runScript('false; echo unreachable')
  assert.strictEqual(output, '')
  assert.notStrictEqual(exitCode, 0)
})

test('buildCommentBody starts with the marker and includes the header', () => {
  const body = buildCommentBody({
    marker: '<!-- m -->',
    header: 'Results',
    output: 'all good\n',
  })
  assert.ok(body.startsWith('<!-- m -->\n### Results\n\nall good'))

  const noHeader = buildCommentBody({ marker: '<!-- m -->', header: '', output: 'x' })
  assert.strictEqual(noHeader, '<!-- m -->\nx')
})

test('buildCommentBody truncates to the GitHub size limit', () => {
  const body = buildCommentBody({
    marker: '<!-- m -->',
    header: '',
    output: 'y'.repeat(MAX_BODY_LENGTH * 2),
  })
  assert.ok(body.length <= MAX_BODY_LENGTH)
  assert.ok(body.endsWith('truncated to fit GitHub\'s comment size limit.</sub>'))
})

// Minimal stand-ins for the objects actions/github-script provides.
function makeMocks({ existingComments = [], eventName = 'pull_request' } = {}) {
  const calls = { created: [], updated: [], deleted: [], failed: [], warnings: [], outputs: {} }
  const github = {
    paginate: async () => existingComments,
    rest: {
      issues: {
        listComments: () => {},
        createComment: async (params) => {
          calls.created.push(params)
          return { data: { id: 999 } }
        },
        updateComment: async (params) => calls.updated.push(params),
        deleteComment: async (params) => calls.deleted.push(params),
      },
    },
  }
  const core = {
    info: () => {},
    warning: (msg) => calls.warnings.push(msg),
    setOutput: (k, v) => (calls.outputs[k] = v),
    setFailed: (msg) => calls.failed.push(msg),
  }
  const context = {
    eventName,
    repo: { owner: 'me', repo: 'proj' },
    payload:
      eventName === 'pull_request' ? { pull_request: { number: 12 } } : {},
  }
  return { github, core, context, calls }
}

async function runWithEnv(env, mocks) {
  const saved = {}
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    await run(mocks)
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const BASE_ENV = {
  SCRIPT_COMMENT_SCRIPT: undefined,
  SCRIPT_COMMENT_ID: undefined,
  SCRIPT_COMMENT_HEADER: undefined,
  SCRIPT_COMMENT_WORKING_DIRECTORY: undefined,
}

test('run creates a comment and passes when the script succeeds', async () => {
  const mocks = makeMocks()
  await runWithEnv({ ...BASE_ENV, SCRIPT_COMMENT_SCRIPT: 'echo report' }, mocks)
  assert.strictEqual(mocks.calls.created.length, 1)
  assert.ok(mocks.calls.created[0].body.includes('report'))
  assert.strictEqual(mocks.calls.outputs['exit-code'], 0)
  assert.deepStrictEqual(mocks.calls.failed, [])
})

test('run posts the comment and fails the action on a non-zero exit', async () => {
  const mocks = makeMocks()
  await runWithEnv({ ...BASE_ENV, SCRIPT_COMMENT_SCRIPT: 'echo problems found; exit 2' }, mocks)
  assert.strictEqual(mocks.calls.created.length, 1)
  assert.strictEqual(mocks.calls.outputs['exit-code'], 2)
  assert.match(mocks.calls.failed[0], /exited with code 2/)
})

test('run deletes the existing comment when output is empty', async () => {
  const marker = buildMarker('script-comment')
  const mocks = makeMocks({
    existingComments: [{ id: 7, body: `${marker}\nold output` }],
  })
  await runWithEnv({ ...BASE_ENV, SCRIPT_COMMENT_SCRIPT: 'true' }, mocks)
  assert.deepStrictEqual(mocks.calls.deleted.map((d) => d.comment_id), [7])
  assert.strictEqual(mocks.calls.created.length, 0)
})

test('run updates the existing comment in place', async () => {
  const marker = buildMarker('script-comment')
  const mocks = makeMocks({
    existingComments: [{ id: 7, body: `${marker}\nold output` }],
  })
  await runWithEnv({ ...BASE_ENV, SCRIPT_COMMENT_SCRIPT: 'echo new output' }, mocks)
  assert.strictEqual(mocks.calls.updated.length, 1)
  assert.strictEqual(mocks.calls.updated[0].comment_id, 7)
  assert.ok(mocks.calls.updated[0].body.includes('new output'))
})

test('run outside a PR skips the comment but still reports success', async () => {
  const mocks = makeMocks({ eventName: 'push' })
  await runWithEnv({ ...BASE_ENV, SCRIPT_COMMENT_SCRIPT: 'echo report' }, mocks)
  assert.strictEqual(mocks.calls.created.length, 0)
  assert.strictEqual(mocks.calls.outputs['exit-code'], 0)
  assert.deepStrictEqual(mocks.calls.failed, [])
  assert.match(mocks.calls.warnings[0], /skipping the PR comment/)
})

test('run outside a PR still fails on a non-zero exit', async () => {
  const mocks = makeMocks({ eventName: 'workflow_dispatch' })
  await runWithEnv({ ...BASE_ENV, SCRIPT_COMMENT_SCRIPT: 'echo problems; exit 5' }, mocks)
  assert.strictEqual(mocks.calls.created.length, 0)
  assert.strictEqual(mocks.calls.outputs['exit-code'], 5)
  assert.match(mocks.calls.failed[0], /exited with code 5/)
})

test('run fails without posting when script input is missing', async () => {
  const mocks = makeMocks()
  await runWithEnv(BASE_ENV, mocks)
  assert.match(mocks.calls.failed[0], /`script` input is required/)
  assert.strictEqual(mocks.calls.created.length, 0)
})
