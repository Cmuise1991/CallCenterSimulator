// Files a classmate's report as an issue on the project's GitHub repo, so nobody needs a
// GitHub account. The repo is public, so everything sent here is public too.

const KINDS = {
  bug: { label: 'bug', prefix: 'Bug' },
  idea: { label: 'enhancement', prefix: 'Idea' },
  other: { label: 'question', prefix: 'Feedback' },
};

export const ISSUE_LIMITS = { titleMin: 3, titleMax: 120, detailsMax: 4000, nameMax: 60 };

export class IssueError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// One line, no control characters, and no "@name" that would notify a GitHub user.
const oneLine = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const noMentions = (text) => text.replace(/@/g, '@​');

// Checks and tidies what the page sent. Throws IssueError(400) with a message for the person.
export function cleanReport(input) {
  const kind = Object.hasOwn(KINDS, input?.kind) ? input.kind : 'other';
  const title = oneLine(input?.title);
  const details = String(input?.details ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  const name = oneLine(input?.name);
  if (title.length < ISSUE_LIMITS.titleMin) throw new IssueError(400, title ? `The title is too short. Use at least ${ISSUE_LIMITS.titleMin} characters.` : 'Add a title.');
  if (title.length > ISSUE_LIMITS.titleMax) throw new IssueError(400, `Keep the title under ${ISSUE_LIMITS.titleMax} characters.`);
  if (!details) throw new IssueError(400, 'Describe what happened.');
  if (details.length > ISSUE_LIMITS.detailsMax) throw new IssueError(400, `Keep the description under ${ISSUE_LIMITS.detailsMax} characters.`);
  if (name.length > ISSUE_LIMITS.nameMax) throw new IssueError(400, `Keep the name under ${ISSUE_LIMITS.nameMax} characters.`);
  return { kind, title, details, name };
}

export function buildIssue(report) {
  const { kind, title, details, name } = cleanReport(report);
  return {
    title: noMentions(`[${KINDS[kind].prefix}] ${title}`),
    body: [
      noMentions(details),
      '',
      '---',
      `Reported by: ${name ? noMentions(name) : 'not given'}`,
      'Sent from the report form on the simulator page.',
    ].join('\n'),
    labels: [KINDS[kind].label],
  };
}

export function createIssueReporter({ token, repo, fetchImpl = fetch }) {
  return {
    listUrl: `https://github.com/${repo}/issues`,
    async submit(report) {
      const issue = buildIssue(report);
      let res;
      try {
        res = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json',
            'User-Agent': 'call-simulator',
          },
          body: JSON.stringify(issue),
        });
      } catch (err) {
        throw new IssueError(502, `GitHub could not be reached: ${err.message}`);
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new IssueError(502, `GitHub refused the report (${res.status}): ${json.message ?? 'no reason given'}`);
      return { number: json.number, url: json.html_url };
    },
  };
}
