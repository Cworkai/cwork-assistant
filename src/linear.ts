export interface LinearStatus {
  id: string;
  name: string;
}

export interface LinearTeam {
  id: string;
  key: string;
  name: string;
  statuses: LinearStatus[];
}

export interface LinearUser {
  id: string;
  name: string;
  displayName: string;
}

export interface NewIssue {
  teamId: string;
  title: string;
  description?: string;
  assigneeId?: string;
  /** 1 = urgent, 2 = high, 3 = medium, 4 = low. */
  priority?: number;
}

/** Fields that are left out stay as they are. */
export interface IssueChanges {
  title?: string;
  /** `null` removes the assignee. */
  assigneeId?: string | null;
  statusId?: string;
  priority?: number;
}

export interface Issue {
  identifier: string;
  title: string;
  url: string;
  status: string;
  assignee: string | null;
}

export interface IssueTracker {
  directory(): Promise<{ teams: LinearTeam[]; users: LinearUser[] }>;
  createIssue(issue: NewIssue): Promise<Issue>;
  /** `identifier` is the number people use, such as "WEB-12". */
  updateIssue(identifier: string, changes: IssueChanges): Promise<Issue>;
  findIssues(text: string): Promise<Issue[]>;
  teamIdOf(identifier: string): Promise<string>;
}

interface RawIssue {
  identifier: string;
  title: string;
  url: string;
  state: { name: string };
  assignee: { name: string } | null;
}

const ISSUE_FIELDS = 'identifier title url state { name } assignee { name }';

export const QUERIES = {
  directory: `query {
    teams(first: 50) { nodes { id key name states(first: 50) { nodes { id name } } } }
    users(first: 200) { nodes { id name displayName active } }
  }`,
  create: `mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
  update: `mutation ($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
  find: `query ($term: String!) { searchIssues(term: $term, first: 10) { nodes { ${ISSUE_FIELDS} } } }`,
  team: 'query ($id: String!) { issue(id: $id) { team { id } } }',
};

export class Linear implements IssueTracker {
  constructor(
    private readonly apiKey: string,
    private readonly url = 'https://api.linear.app/graphql',
  ) {}

  async directory(): Promise<{ teams: LinearTeam[]; users: LinearUser[] }> {
    const data = await this.request<{
      teams: { nodes: Array<Omit<LinearTeam, 'statuses'> & { states: { nodes: LinearStatus[] } }> };
      users: { nodes: Array<LinearUser & { active: boolean }> };
    }>(QUERIES.directory);
    return {
      teams: data.teams.nodes.map(({ id, key, name, states }) => ({ id, key, name, statuses: states.nodes })),
      users: data.users.nodes.filter((user) => user.active).map(({ id, name, displayName }) => ({ id, name, displayName })),
    };
  }

  async createIssue(input: NewIssue): Promise<Issue> {
    const { issueCreate } = await this.request<{ issueCreate: { success: boolean; issue: RawIssue | null } }>(QUERIES.create, { input });
    if (!issueCreate.success || !issueCreate.issue) throw new Error('Linear did not create the issue');
    return toIssue(issueCreate.issue);
  }

  async updateIssue(identifier: string, { statusId, ...changes }: IssueChanges): Promise<Issue> {
    const { issueUpdate } = await this.request<{ issueUpdate: { success: boolean; issue: RawIssue | null } }>(QUERIES.update, {
      id: identifier,
      input: { ...changes, stateId: statusId },
    });
    if (!issueUpdate.success || !issueUpdate.issue) throw new Error('Linear did not update the issue');
    return toIssue(issueUpdate.issue);
  }

  async findIssues(text: string): Promise<Issue[]> {
    const data = await this.request<{ searchIssues: { nodes: RawIssue[] } }>(QUERIES.find, { term: text });
    return data.searchIssues.nodes.map(toIssue);
  }

  async teamIdOf(identifier: string): Promise<string> {
    const data = await this.request<{ issue: { team: { id: string } } }>(QUERIES.team, { id: identifier });
    return data.issue.team.id;
  }

  private async request<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: this.apiKey },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => null)) as { data?: T; errors?: Array<{ message: string }> } | null;
    if (body?.errors?.length) throw new Error(`Linear: ${body.errors.map((error) => error.message).join('; ')}`);
    if (!response.ok || !body?.data) throw new Error(`Linear: HTTP ${response.status}`);
    return body.data;
  }
}

function toIssue({ identifier, title, url, state, assignee }: RawIssue): Issue {
  return { identifier, title, url, status: state.name, assignee: assignee?.name ?? null };
}
