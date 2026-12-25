import Anthropic from '@anthropic-ai/sdk';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { Issue, IssueTracker, LinearTeam, LinearUser } from './linear.js';

export type Effort = 'low' | 'medium' | 'high';

export interface Agent {
  /** Does what was asked and returns what Cora should say. */
  handle(command: string, language: string): Promise<string>;
}

export interface AgentOptions {
  client: Anthropic;
  model: string;
  effort: Effort;
  tracker: IssueTracker;
  teams: readonly LinearTeam[];
  users: readonly LinearUser[];
  /** Used when nobody names a team. */
  defaultTeam: LinearTeam;
  onIssueSaved(issue: Issue, change: 'created' | 'updated'): void;
}

type Message = Anthropic.Beta.BetaMessageParam;

/** Far more than a meeting needs. After this many messages Cora starts over with an empty memory. */
const MAX_REMEMBERED_MESSAGES = 400;

export function createAgent(options: AgentOptions): Agent {
  const { client } = options;
  const system = systemPrompt(options);
  const tools = linearTools(options);

  /**
   * Everything so far, including tool calls and their results. Without those, Claude sees itself claiming to have
   * created an issue with no sign that it did, and creates it again. Claude also rejects a history whose earlier
   * messages were edited or removed, so this only ever grows, or starts over.
   */
  let history: Message[] = [];
  let previous: Promise<unknown> = Promise.resolve();

  async function handle(command: string, language: string): Promise<string> {
    if (history.length > MAX_REMEMBERED_MESSAGES) history = [];
    const sent: Message[] = [...history, { role: 'user', content: `[language: ${language}] ${command}` }];
    const runner = client.beta.messages.toolRunner({
      model: options.model,
      max_tokens: 16_000,
      max_iterations: 8,
      output_config: { effort: options.effort },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
      system,
      tools,
      messages: sent,
      thread: false,
    });

    try {
      const message = await runner.runUntilDone();
      if (message.stop_reason !== 'end_turn') throw new Error(`Claude stopped early: ${message.stop_reason}`);
      const reply = message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join(' ')
        .trim();
      if (!reply) throw new Error('Claude had nothing to say');
      history = [...runner.params.messages];
      return reply;
    } catch (error) {
      history = error instanceof Anthropic.BadRequestError ? [] : afterFailure(history, sent, runner.params.messages);
      throw error;
    }
  }

  return {
    // One at a time, so "assign it to Yağız instead" waits until there is an issue to assign.
    handle(command, language) {
      const result = previous.then(() => handle(command, language));
      previous = result.catch(() => {});
      return result;
    },
  };
}

/** Keeps what the tools already did, so that asking again doesn't do it twice. Otherwise forgets the failed request. */
function afterFailure(before: Message[], sent: readonly Message[], now: readonly Message[]): Message[] {
  const kept = now.at(-1)?.role === 'assistant' ? now.slice(0, -1) : [...now];
  return kept.length > sent.length ? kept : before;
}

function linearTools({ tracker, teams, users, defaultTeam, onIssueSaved }: AgentOptions) {
  const checkAssignee = (id: string | null | undefined): void => {
    if (id && !users.some((user) => user.id === id)) throw new Error('That assignee_id is not in the list of people');
  };
  const describe = (issue: Issue): string =>
    `${issue.identifier}: ${issue.title} (status: ${issue.status}, assignee: ${issue.assignee ?? 'nobody'})`;

  const priority = z.number().int().min(1).max(4).optional().describe('1 urgent, 2 high, 3 medium, 4 low. Only if urgency was mentioned.');

  return [
    betaZodTool({
      name: 'create_linear_issue',
      description:
        'Creates a new issue (task, bug, to-do) in Linear, the team’s issue tracker. It is visible to the whole team right away. ' +
        'Call it once for each new issue that was asked for. To change an issue that already exists, use update_linear_issue.',
      inputSchema: z.object({
        title: z.string().min(1).describe('Short title in the language of the request'),
        description: z.string().optional().describe('Details that were mentioned but don’t fit in the title. Leave out if there are none.'),
        team_key: z.string().optional().describe(`Key of the team. Leave out for ${defaultTeam.key}.`),
        assignee_id: z.string().optional().describe('Linear user id, only if someone was named'),
        priority,
      }),
      run: async (input) => {
        const team = input.team_key ? teams.find((t) => t.key === input.team_key) : defaultTeam;
        if (!team) throw new Error(`There is no team "${input.team_key}". Teams: ${teams.map((t) => t.key).join(', ')}`);
        checkAssignee(input.assignee_id);
        const issue = await tracker.createIssue({
          teamId: team.id,
          title: input.title,
          description: input.description,
          assigneeId: input.assignee_id,
          priority: input.priority,
        });
        onIssueSaved(issue, 'created');
        return `Created ${describe(issue)}`;
      },
    }),
    betaZodTool({
      name: 'update_linear_issue',
      description:
        'Changes an existing Linear issue: who it is assigned to, its status, title or priority. Only the fields you pass are changed. ' +
        'To close an issue that isn’t needed, set its status to the team’s canceled or duplicate status.',
      inputSchema: z.object({
        issue: z.string().regex(/^[A-Za-z0-9]+-\d+$/).describe(`Issue number, such as ${defaultTeam.key}-123`),
        assignee_id: z.string().nullable().optional().describe('Linear user id, or null to unassign'),
        status: z.string().optional().describe('Name of one of the statuses of the issue’s team'),
        title: z.string().min(1).optional(),
        priority,
      }),
      run: async ({ issue: identifier, assignee_id, status, title, priority }) => {
        checkAssignee(assignee_id);
        let statusId: string | undefined;
        if (status) {
          const teamId = await tracker.teamIdOf(identifier);
          const statuses = teams.find((team) => team.id === teamId)?.statuses ?? [];
          statusId = statuses.find((s) => s.name.toLowerCase() === status.toLowerCase())?.id;
          if (!statusId) throw new Error(`There is no status "${status}". Statuses: ${statuses.map((s) => s.name).join(', ')}`);
        }
        const issue = await tracker.updateIssue(identifier, { title, assigneeId: assignee_id, statusId, priority });
        onIssueSaved(issue, 'updated');
        return `Updated ${describe(issue)}`;
      },
    }),
    betaZodTool({
      name: 'find_linear_issues',
      description: 'Searches Linear by words or meaning and returns up to 10 issues. Use it when someone refers to an issue you don’t know the number of.',
      inputSchema: z.object({ text: z.string().min(1).describe('What the issue is about') }),
      run: async ({ text }) => {
        const issues = await tracker.findIssues(text);
        return issues.length > 0 ? issues.map(describe).join('\n') : 'No issues found';
      },
    }),
  ];
}

function systemPrompt({ teams, users, defaultTeam }: AgentOptions): string {
  return `You are Cora, the voice assistant in Cwork's team meetings. Someone said your name and then a request. You receive it as text from speech recognition, and your answer is read aloud to everyone in the meeting.

How to answer:
- Answer in the language given in [language: ...]. The team speaks Turkish and English, often mixed. Keep product names and technical terms the way they were said.
- Use one short, natural sentence, or two if needed. No lists, markdown, links or emoji, because they are read aloud.
- After changing something in Linear, say the issue number and what changed, and leave out what people already know.

How to work:
- Speech recognition makes mistakes. If a word looks wrong but the meaning is clear, use the word that was meant.
- Do what was asked without asking for confirmation. If something essential is missing, such as what the task is about, ask one short question.
- "It", "that task" or "the task" usually means the issue from the previous request. Change that issue; don't create another one for the same thing.
- You can't delete issues. If asked to, say so and offer to cancel the issue instead, and cancel it only after a yes.
- If only a number is said, it belongs to ${defaultTeam.key}.
- Only say you did something if a tool result shows it, now or earlier in the conversation. If you have no tool for a request, say you can't do that yet.

Linear teams (key: name; statuses), default ${defaultTeam.key}:
${teams.map((team) => `- ${team.key}: ${team.name}; ${team.statuses.map((status) => status.name).join(', ')}`).join('\n')}

People in Linear (id: name):
${users.map((user) => `- ${user.id}: ${user.name}${user.displayName === user.name ? '' : ` (${user.displayName})`}`).join('\n')}`;
}
