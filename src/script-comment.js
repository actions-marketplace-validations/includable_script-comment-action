"use strict";

const { spawnSync } = require("node:child_process");

// GitHub rejects comment bodies over 65536 characters.
const MAX_BODY_LENGTH = 65536;
const TRUNCATION_NOTICE =
  "\n\n<sub>Output truncated to fit GitHub's comment size limit.</sub>";

// Hidden marker used to find our own comment among all PR comments. The id
// lets multiple instances of this action keep separate sticky comments.
function buildMarker(id) {
  const clean = (id || "script-comment").trim();
  if (!/^[\w.-]+$/.test(clean)) {
    throw new Error(
      "`comment-id` may only contain letters, digits, `_`, `.` and `-`",
    );
  }
  return `<!-- script-comment-action:${clean} -->`;
}

// Run the script the same way a `shell: bash` step would, capturing stdout
// as the comment body. stderr passes through to the action log.
function runScript(script, { cwd } = {}) {
  const result = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", script],
    {
      cwd: cwd || process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  return {
    output: result.stdout || "",
    exitCode: result.status === null ? 1 : result.status,
  };
}

function buildCommentBody({ marker, header, output }) {
  const lines = [marker];
  if (header) lines.push(`### ${header}`, "");
  lines.push(output.trim());
  let body = lines.join("\n");
  if (body.length > MAX_BODY_LENGTH) {
    body =
      body.slice(0, MAX_BODY_LENGTH - TRUNCATION_NOTICE.length) +
      TRUNCATION_NOTICE;
  }
  return body;
}

async function findExistingComment(github, { owner, repo, issue_number, marker }) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number,
    per_page: 100,
  });
  return comments.find((c) => c.body && c.body.includes(marker));
}

async function run({ github, context, core }) {
  // Inputs are passed via SCRIPT_COMMENT_* env vars rather than the
  // conventional INPUT_* names: the runner auto-exposes github-script's own
  // `with:` inputs as INPUT_* (notably INPUT_SCRIPT = the JS glue code),
  // which would override anything we set in the step's `env:`.
  const script = process.env.SCRIPT_COMMENT_SCRIPT;
  if (!script || !script.trim()) {
    core.setFailed("The `script` input is required.");
    return;
  }

  const marker = buildMarker(process.env.SCRIPT_COMMENT_ID);
  const header = process.env.SCRIPT_COMMENT_HEADER || "";

  const { output, exitCode } = runScript(script, {
    cwd: process.env.SCRIPT_COMMENT_WORKING_DIRECTORY || undefined,
  });
  core.setOutput("exit-code", exitCode);
  core.info(`Script exited with code ${exitCode} (${output.length} bytes of output).`);

  const pr = context.payload.pull_request;
  if (pr) {
    await syncComment({ github, core, context, pr, marker, header, output });
  } else {
    core.warning(
      `Not a pull_request event (got "${context.eventName}"); skipping the PR comment.`,
    );
    if (output.trim()) core.info(`Script output:\n${output.trim()}`);
  }

  if (exitCode !== 0) {
    core.setFailed(`Script exited with code ${exitCode}.`);
  }
}

async function syncComment({ github, core, context, pr, marker, header, output }) {
  const { owner, repo } = context.repo;

  const existing = await findExistingComment(github, {
    owner,
    repo,
    issue_number: pr.number,
    marker,
  });

  if (!output.trim()) {
    if (existing) {
      await github.rest.issues.deleteComment({
        owner,
        repo,
        comment_id: existing.id,
      });
      core.info(`Deleted comment ${existing.id} (script produced no output).`);
    } else {
      core.info("Script produced no output; no comment posted.");
    }
  } else {
    const body = buildCommentBody({ marker, header, output });

    if (existing) {
      if (existing.body === body) {
        core.info(`Comment ${existing.id} is already up to date.`);
      } else {
        await github.rest.issues.updateComment({
          owner,
          repo,
          comment_id: existing.id,
          body,
        });
        core.info(`Updated comment ${existing.id}.`);
      }
    } else {
      const { data } = await github.rest.issues.createComment({
        owner,
        repo,
        issue_number: pr.number,
        body,
      });
      core.info(`Created comment ${data.id}.`);
    }
  }
}

module.exports = run;
module.exports.MAX_BODY_LENGTH = MAX_BODY_LENGTH;
module.exports.buildMarker = buildMarker;
module.exports.runScript = runScript;
module.exports.buildCommentBody = buildCommentBody;
module.exports.findExistingComment = findExistingComment;
