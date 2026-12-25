import type { Issue, IssueTracker, LinearTeam, LinearUser } from '../src/linear.js';

const statuses = ['Backlog', 'Todo', 'In Progress', 'Done', 'Canceled', 'Duplicate'].map((name) => ({ id: `status-${name}`, name }));

export const teams: LinearTeam[] = [
  { id: 'team-devc', key: 'DEVC', name: 'Development', statuses },
  { id: 'team-ops', key: 'OPS', name: 'Operations', statuses },
];
export const users: LinearUser[] = [
  { id: 'user-can', name: 'Can Özfuttu', displayName: 'can' },
  { id: 'user-yagiz', name: 'Yağız Demir', displayName: 'yagiz' },
];

/** Linear, but in memory. */
export class FakeTracker implements IssueTracker {
  readonly issues: Issue[] = [];

  async directory() {
    return { teams, users };
  }

  async createIssue(input: Parameters<IssueTracker['createIssue']>[0]): Promise<Issue> {
    const key = teams.find((team) => team.id === input.teamId)?.key;
    const identifier = `${key}-${416 + this.issues.length}`;
    const issue: Issue = { identifier, title: input.title, url: `https://linear.app/x/issue/${identifier}`, status: 'Todo', assignee: nameOf(input.assigneeId) };
    this.issues.push(issue);
    return { ...issue };
  }

  async updateIssue(identifier: string, changes: Parameters<IssueTracker['updateIssue']>[1]): Promise<Issue> {
    const issue = this.issues.find((i) => i.identifier === identifier.toUpperCase());
    if (!issue) throw new Error(`Linear: Entity not found: ${identifier}`);
    if (changes.title) issue.title = changes.title;
    if (changes.assigneeId !== undefined) issue.assignee = nameOf(changes.assigneeId);
    if (changes.statusId) issue.status = statuses.find((status) => status.id === changes.statusId)?.name ?? '?';
    return { ...issue };
  }

  async findIssues(): Promise<Issue[]> {
    return this.issues;
  }

  async teamIdOf(identifier: string): Promise<string> {
    return teams.find((team) => identifier.toUpperCase().startsWith(`${team.key}-`))?.id ?? '';
  }
}

function nameOf(userId: string | null | undefined): string | null {
  return users.find((user) => user.id === userId)?.name ?? null;
}
