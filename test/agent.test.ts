import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { createAgent } from '../src/agent.js';
import { Linear } from '../src/linear.js';
import { FakeTracker, teams, users } from './fakeTracker.js';

type Json = Record<string, any>;

/** Answers each request with the next reply and records what was sent. */
async function fakeApi(t: TestContext, replies: Json[]): Promise<{ url: string; requests: Json[] }> {
  const requests: Json[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ headers: request.headers, body: JSON.parse(body) });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(replies.shift() ?? { error: 'no reply left' }));
  }).listen(0);
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

const message = (stop_reason: string, content: Json[]): Json => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-6',
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
  content,
});
const toolUse = (name: string, input: Json): Json => message('tool_use', [{ type: 'tool_use', id: `toolu_${name}`, name, input }]);
const says = (text: string): Json => message('end_turn', [{ type: 'text', text }]);

function agentFor(url: string, tracker = new FakeTracker()) {
  return createAgent({
    client: new Anthropic({ apiKey: 'test', baseURL: url, maxRetries: 0 }),
    model: 'claude-opus-5-6',
    effort: 'low',
    teams,
    users,
    defaultTeam: teams[0]!,
    tracker,
    onIssueSaved: () => {},
  });
}

test('remembers what the tools did, so a follow-up changes the same issue', async (t) => {
  const { url, requests } = await fakeApi(t, [
    toolUse('create_linear_issue', { title: 'Ana sayfadaki hatayı düzelt', assignee_id: 'user-can' }),
    says('DEVC-416’yı açtım.'),
    toolUse('update_linear_issue', { issue: 'DEVC-416', assignee_id: 'user-yagiz', status: 'in progress' }),
    says('DEVC-416 artık Yağız’da.'),
  ]);
  const tracker = new FakeTracker();
  const agent = agentFor(url, tracker);

  assert.equal(await agent.handle('ana sayfadaki hata için Can’a görev aç', 'tr'), 'DEVC-416’yı açtım.');
  assert.equal(await agent.handle('Yağız’a ata, in progress yap', 'tr'), 'DEVC-416 artık Yağız’da.');
  assert.deepEqual(
    tracker.issues.map(({ identifier, assignee, status }) => [identifier, assignee, status]),
    [['DEVC-416', 'Yağız Demir', 'In Progress']],
  );

  const [first, second, third] = requests.map((request) => request.body);
  assert.deepEqual(first.output_config, { effort: 'low' });
  assert.equal(first.fallbacks, 'default');
  assert.deepEqual(third.messages.map((m: Json) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.deepEqual(third.messages.slice(0, 3), second.messages, 'earlier messages are sent back unchanged');
  assert.equal(third.messages[1].content[0].name, 'create_linear_issue');
  assert.match(third.messages[2].content[0].content, /^Created DEVC-416: .*assignee: Can Özfuttu/);
  assert.equal(third.messages[3].content[0].text, 'DEVC-416’yı açtım.');
});

test('a second request waits for the first', async (t) => {
  const { url, requests } = await fakeApi(t, [toolUse('create_linear_issue', { title: 'x' }), says('Açtım.'), says('Tamam.')]);
  const agent = agentFor(url);
  assert.deepEqual(await Promise.all([agent.handle('task aç', 'tr'), agent.handle('Yağız’a ver', 'tr')]), ['Açtım.', 'Tamam.']);
  assert.equal(requests[2]?.body.messages.length, 5);
});

test('after a failure, remembers issues that were created but forgets a request that did nothing', async (t) => {
  const { url, requests } = await fakeApi(t, [
    message('refusal', []),
    toolUse('create_linear_issue', { title: 'x' }),
    message('refusal', []),
    says('DEVC-416 zaten açık.'),
  ]);
  const agent = agentFor(url);
  await assert.rejects(agent.handle('birinci', 'tr'), /stopped early: refusal/);
  await assert.rejects(agent.handle('task aç', 'tr'), /stopped early: refusal/);
  assert.equal(requests[1]?.body.messages.length, 1, 'the first request is gone');
  await agent.handle('açıldı mı?', 'tr');
  assert.match(JSON.stringify(requests[3]?.body.messages), /Created DEVC-416/);
});

test('made-up teams, people and statuses go back to Claude instead of to Linear', async (t) => {
  const { url, requests } = await fakeApi(t, [
    toolUse('create_linear_issue', { title: 'x', team_key: 'NOPE' }),
    toolUse('create_linear_issue', { title: 'x', assignee_id: 'someone-else' }),
    toolUse('update_linear_issue', { issue: 'DEVC-1', status: 'Sleeping' }),
    says('Hangi ekip?'),
  ]);
  const tracker = new FakeTracker();
  assert.equal(await agentFor(url, tracker).handle('task aç', 'tr'), 'Hangi ekip?');
  assert.equal(tracker.issues.length, 0);
  for (const request of requests.slice(1)) assert.equal(request.body.messages.at(-1).content[0].is_error, true);
  assert.match(requests[3]?.body.messages.at(-1).content[0].content, /Statuses: Backlog, Todo, In Progress/);
});

test('Linear: sends the key, reads issues and surfaces errors', async (t) => {
  const raw = { identifier: 'WEB-1', title: 'x', url: 'https://linear.app/x', state: { name: 'Todo' }, assignee: null };
  const issue = { identifier: 'WEB-1', title: 'x', url: 'https://linear.app/x', status: 'Todo', assignee: null };
  const { url, requests } = await fakeApi(t, [
    { data: { issueCreate: { success: true, issue: raw } } },
    { data: { issueUpdate: { success: true, issue: raw } } },
    {
      data: {
        teams: { nodes: [{ id: 't', key: 'WEB', name: 'Web', states: { nodes: [{ id: 's', name: 'Todo' }] } }] },
        users: { nodes: [{ id: '1', name: 'A', displayName: 'a', active: true }, { id: '2', name: 'B', displayName: 'b', active: false }] },
      },
    },
    { errors: [{ message: 'Authentication required' }] },
  ]);
  const linear = new Linear('lin_key', url);
  assert.deepEqual(await linear.createIssue({ teamId: 't', title: 'x' }), issue);
  assert.equal(requests[0]?.headers.authorization, 'lin_key');
  assert.deepEqual(await linear.updateIssue('WEB-1', { assigneeId: null, statusId: 's' }), issue);
  assert.deepEqual(requests[1]?.body.variables, { id: 'WEB-1', input: { assigneeId: null, stateId: 's' } });
  assert.deepEqual(await linear.directory(), {
    teams: [{ id: 't', key: 'WEB', name: 'Web', statuses: [{ id: 's', name: 'Todo' }] }],
    users: [{ id: '1', name: 'A', displayName: 'a' }],
  });
  await assert.rejects(linear.findIssues('x'), /Authentication required/);
});
