import { changedFileStats, measurePrSize, PR_LIMITS } from "../review/check-added-patterns.mjs";

const REPO_ID = 1157069949;
const APPROVER_ID = 3755031; // GitHub account HamedMP
const LABEL = "eng756-area-size-exception";
const CUTOFF = Date.parse("2026-12-14T22:59:00Z");
const SHA = /^[a-f0-9]{40}$/;
const CI_PATH = /^(?:\.github\/|scripts\/(?:ci|review)\/)/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function utc(value) {
  if (typeof value !== "string" || !UTC.test(value)) return NaN;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString() === value.replace("Z", ".000Z")
    ? millis : NaN;
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function parseGrants(json) {
  if (json.length > 4096) return [];
  let grants;
  try {
    grants = JSON.parse(json);
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
  if (!Array.isArray(grants) || grants.length > 5 || new Set(grants.map(grant => grant?.pr)).size !== grants.length) {
    return [];
  }
  return grants.filter(grant => positiveInt(grant?.pr)
    && typeof grant.head === "string" && SHA.test(grant.head)
    && typeof grant.base === "string" && SHA.test(grant.base)
    && typeof grant.baseRef === "string" && grant.baseRef.length > 0
    && positiveInt(grant.files) && Number.isSafeInteger(grant.additions) && grant.additions >= 0
    && positiveInt(grant.labelEventId) && positiveInt(grant.approvalCommentId)
    && grant.approverId === APPROVER_ID
    && utc(grant.expiresAt) <= CUTOFF);
}

function matchesPull(pull, grant) {
  return pull?.number === grant.pr && pull.state === "open" && pull.draft === false
    && pull.head?.sha === grant.head && pull.base?.sha === grant.base && pull.base.ref === grant.baseRef
    && pull.head.repo?.id === REPO_ID && pull.base.repo?.id === REPO_ID
    && pull.labels?.some(label => label.name === LABEL);
}

function matchesApproval(comment, grant, repository, now) {
  const { pr, head, base, baseRef, files, additions, labelEventId, expiresAt } = grant;
  const receipt = JSON.stringify({ pr, head, base, baseRef, files, additions, labelEventId, expiresAt });
  return comment?.id === grant.approvalCommentId
    && comment.issue_url?.toLowerCase() === `https://api.github.com/repos/${repository.toLowerCase()}/issues/${pr}`
    && comment.user?.id === APPROVER_ID && comment.user?.type === "User"
    && comment.created_at === comment.updated_at && utc(comment.created_at) <= now
    && comment.body === `ENG-756 PR Size approval\n${receipt}`;
}

function currentLabelApproval(ghApi, repository, grant) {
  const pages = ghApi(`repos/${repository}/issues/${grant.pr}/events?per_page=100`, ["--paginate", "--slurp"]);
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) return null;
  const events = pages.flat().filter(event => event?.label?.name === LABEL
    && (event.event === "labeled" || event.event === "unlabeled"));
  if (!events.every(event => positiveInt(event.id) && Number.isFinite(utc(event.created_at)))) return null;
  const latest = events.sort((left, right) => utc(right.created_at) - utc(left.created_at) || right.id - left.id)[0];
  if (latest?.id !== grant.labelEventId || latest.event !== "labeled"
    || latest.actor?.id !== APPROVER_ID || latest.actor?.type !== "User") return null;
  return latest;
}

export function readEng756SizeException({ repository, number, pull, ghApi, policy }) {
  if (repository.toLowerCase() !== "hamedmp/matrix-os" || process.env.GITHUB_EVENT_NAME !== "pull_request") return null;
  const grant = parseGrants(policy).find(entry => entry.pr === Number(number));
  if (!grant || !matchesPull(pull, grant) || Date.now() >= utc(grant.expiresAt)) return null;

  const stats = changedFileStats({ diffArgs: [`${grant.base}...HEAD`] });
  const measured = measurePrSize(stats);
  if (measured.files <= PR_LIMITS.files && measured.additions <= PR_LIMITS.additions) return null;
  if (measured.files > grant.files || measured.additions > grant.additions) return null;
  // An area carry may not change CI policy. numstat keeps only the destination
  // for renames, so inspect both paths separately with rename detection off.
  const paths = changedFileStats({ diffArgs: ["--no-renames", `${grant.base}...HEAD`] });
  if (paths.some(({ path }) => CI_PATH.test(path))) return null;

  if (!currentLabelApproval(ghApi, repository, grant)) return null;
  const approval = ghApi(`repos/${repository}/issues/comments/${grant.approvalCommentId}`);
  if (!matchesApproval(approval, grant, repository, Date.now())) return null;
  const current = ghApi(`repos/${repository}/pulls/${number}`);
  if (!matchesPull(current, grant)) return null;
  // An active label alone cannot distinguish the approved application from a
  // remove/reapply between the earlier event read and the final live PR read.
  const latest = currentLabelApproval(ghApi, repository, grant);
  const now = Date.now();
  if (!latest || utc(latest.created_at) > now || now >= utc(grant.expiresAt)) return null;
  return { ...grant, measured };
}
