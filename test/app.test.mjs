// Runs the whole app against a pretend Groq server and stand-in official tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createApp } from '../server/index.mjs';
import { ApiModels } from '../server/api-models.mjs';
import { fakeGroq, tempFolder, KEY } from './helpers.mjs';

let nextPort = 47000 + Math.floor(Math.random() * 1500);

async function setup(t, answer, { key = true } = {}) {
  const groq = await fakeGroq(answer);
  process.env.FIFTY_GROQ_URL = groq.url;
  const root = tempFolder();
  const port = nextPort++;
  const app = await createApp({ dataDir: path.join(root, 'data'), port, checkTools: false });
  for (const id of Object.keys(app.connections)) app.connections[id] = { state: 'missing' };
  t.after(async () => { await app.close(); await groq.close(); });
  const base = `http://127.0.0.1:${port}`;
  const headers = { cookie: `${app.cookie}=${app.pass}`, origin: base, 'content-type': 'application/json' };
  const post = async (name, body = {}, extra = {}) => { const r = await fetch(`${base}/api/${name}`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) }); return { code: r.status, body: await r.json() }; };
  const state = async () => (await fetch(`${base}/api/state`, { headers })).json();
  if (key) assert.equal((await post('key', { provider: 'groq', key: KEY })).code, 200);
  return { app, groq, base, headers, post, state, workspace: path.join(root, 'workspace') };
}

const isPlan = (body) => body.messages[0].content.startsWith('You lead a team of AI agents. Split');
const isFinal = (body) => body.messages[0].content.startsWith('You lead a team of AI agents. Write');
const plan = (...tasks) => JSON.stringify({ tasks });

test('a goal is planned, worked on by several agents and answered', async (t) => {
  const { app, groq, post, state, workspace } = await setup(t, (body) => {
    if (isPlan(body)) return plan({ id: 't1', agent: 'writer', task: 'Write hello.txt', needs: [] }, { id: 't2', agent: 'checker', task: 'Check hello.txt', needs: ['t1'] });
    if (isFinal(body)) return 'All done: hello.txt';
    const text = body.messages[0].content;
    if (text.includes('asks you:')) return 'Use a friendly tone.';
    const results = body.messages.filter((message) => message.role === 'tool');
    if (text.startsWith('You are Sofia')) {
      if (results.length === 0) return { calls: [['ask_agent', { agent: 'editor', question: 'Which tone?' }], ['tell_agent', { agent: 'checker', message: 'File is hello.txt' }]] };
      if (results.length === 2) { assert.match(results[0].content, /friendly/); return { calls: [['write_file', { path: 'hello.txt', content: 'Hello friend' }]] }; }
      return 'I wrote hello.txt';
    }
    assert.match(text, /I wrote hello\.txt/, 'the second agent gets the first result');
    if (results.length === 0) { assert.match(JSON.stringify(body.messages), /File is hello\.txt/); return { calls: [['run_command', { command: process.platform === 'win32' ? 'Get-Content hello.txt' : 'cat hello.txt' }], ['run_command', { command: 'shutdown /s' }]] }; }
    assert.match(results[0].content, /Hello friend/);
    assert.match(results[1].content, /Refused/);
    return 'The file is correct';
  });
  assert.equal((await post('start', { goal: 'Say hello' })).code, 200);
  assert.equal((await post('start', { goal: 'Again' })).code, 400, 'only one goal at a time');
  await app.engine.finished;
  const after = await state();
  assert.equal(after.mission.state, 'done', after.mission.answer);
  assert.equal(after.mission.answer, 'All done: hello.txt');
  assert.deepEqual(after.mission.tasks.map((task) => task.state), ['done', 'done']);
  assert.equal(fs.readFileSync(path.join(workspace, 'hello.txt'), 'utf8'), 'Hello friend');
  const talk = after.feed.filter((item) => item.from).map((item) => `${item.from}>${item.to}:${item.kind}`);
  for (const expected of ['you>lead:task', 'lead>writer:task', 'writer>editor:question', 'editor>writer:answer', 'writer>checker:message', 'writer>checker:result', 'checker>lead:result']) assert.ok(talk.includes(expected), expected);
  assert.deepEqual(after.commands.filter((item) => item.agent === 'checker').map((item) => item.state), ['ok', 'refused']);
  assert.ok(!JSON.stringify(after).includes(KEY), 'the key is never sent to the page');
  assert.ok(!JSON.stringify(groq.requests).includes(KEY));
  assert.equal(after.missions.length, 1);
});

test('a failed task is reported as failed, not hidden', async (t) => {
  const { app, post } = await setup(t, (body) => {
    if (isPlan(body)) return plan({ id: 'a', agent: 'writer', task: 'one' }, { id: 'b', agent: 'editor', task: 'two' });
    if (isFinal(body)) { assert.match(body.messages[0].content, /\[writer, failed\]/); return 'One part failed.'; }
    if (body.messages[0].content.startsWith('You are Sofia')) return { status: 400, message: 'broken' };
    return 'fine';
  });
  await post('start', { goal: 'x' });
  await app.engine.finished;
  assert.equal(app.engine.mission.state, 'partly');
});

test('stop really stops the agents and their commands', async (t) => {
  const { app, post, workspace } = await setup(t, () => ({ calls: [['run_command', { command: 'node -e "setTimeout(()=>require(\'fs\').writeFileSync(\'late.txt\',\'x\'),4000)"' }]] }));
  await post('start', { goal: 'slow', agent: 'automation' });
  while (!app.engine.commands.length) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 1200));
  await post('stop');
  await app.engine.finished;
  assert.equal(app.engine.mission.state, 'stopped');
  await new Promise((r) => setTimeout(r, 4500));
  assert.equal(fs.existsSync(path.join(workspace, 'late.txt')), false);
});

test('a used up model is swapped for another, and broken tool calls are survived', async (t) => {
  const seen = [];
  const { app, post } = await setup(t, (body, count) => {
    seen.push(body.model);
    if (count === 1) return { status: 429, message: 'slow down', headers: { 'retry-after': '30' } };
    if (count === 2) return { status: 400, code: 'tool_use_failed', message: 'bad call' };
    if (count === 3) return { calls: [['write_file', '{"path": "a.txt", "content": "cut o']] };
    if (count === 4) { assert.doesNotThrow(() => JSON.parse(body.messages.find((m) => m.tool_calls).tool_calls[0].function.arguments)); return { calls: [['no_such_tool', {}]] }; }
    assert.match(body.messages.at(-1).content, /no tool called/);
    return 'recovered';
  });
  await post('start', { goal: 'x', agent: 'architect' });
  await app.engine.finished;
  assert.equal(app.engine.mission.answer, 'recovered');
  assert.equal(seen[0], 'openai/gpt-oss-120b');
  assert.notEqual(seen[1], seen[0]);
});

test('when every free limit is used up the person is told', async (t) => {
  const { app, post } = await setup(t, () => ({ status: 429, message: 'daily limit', headers: { 'retry-after': '3000' } }));
  await post('start', { goal: 'x', agent: 'writer' });
  await app.engine.finished;
  assert.equal(app.engine.mission.state, 'failed');
  assert.match(app.engine.mission.answer, /limit is used up.*50 minutes/);
});

test('long work is shortened to fit, and calls stay paired with results', async (t) => {
  let biggest = 0;
  const { app, post } = await setup(t, (body, count) => {
    biggest = Math.max(biggest, JSON.stringify(body.messages).length);
    const open = new Set();
    for (const message of body.messages) {
      for (const call of message.tool_calls ?? []) open.add(call.id);
      if (message.role === 'tool') assert.ok(open.delete(message.tool_call_id), 'result without a call');
    }
    assert.equal(open.size, 0, 'call without a result');
    return count < 11 ? { calls: [['write_file', { path: `f${count}.txt`, content: 'word '.repeat(1100) }], ['read_file', { path: `f${count}.txt` }]] } : 'ok';
  });
  await post('start', { goal: 'x', agent: 'writer' });
  await app.engine.finished;
  assert.equal(app.engine.mission.answer, 'ok');
  assert.ok(biggest < 26000, `biggest request was ${biggest}`);
});

test('an agent on a subscription uses the official tool, and falls back to Groq', async (t) => {
  const { app, post, workspace, state } = await setup(t, () => 'groq did it');
  const tool = path.join(tempFolder(), 'claude.mjs');
  fs.writeFileSync(tool, `
    let input = ''; for await (const part of process.stdin) input += part;
    const say = (x) => console.log(JSON.stringify(x));
    if (input.includes('FAIL')) { say({ type: 'result', is_error: true, result: 'usage limit' }); process.exit(1); }
    if (process.env.ANTHROPIC_API_KEY || !process.argv.includes('auto')) throw new Error('wrong setup');
    (await import('node:fs')).writeFileSync('made.txt', 'x');
    say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'Write', input: { file_path: 'made.txt' } }] } });
    say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '1', content: 'saved' }] } });
    say({ type: 'result', is_error: false, result: 'claude did it\\n@editor: please read made.txt' });`);
  process.env.FIFTY_CLAUDE_PATH = tool;
  process.env.ANTHROPIC_API_KEY = 'must-not-be-used';
  t.after(() => { delete process.env.FIFTY_CLAUDE_PATH; delete process.env.ANTHROPIC_API_KEY; });
  app.connections.claude = { state: 'ready' };
  await post('assign', { ids: ['writer'], provider: 'claude' });
  await post('start', { goal: 'make a file', agent: 'writer' });
  await app.engine.finished;
  assert.equal(app.engine.mission.answer, 'claude did it');
  assert.ok(fs.existsSync(path.join(workspace, 'made.txt')));
  const after = await state();
  assert.deepEqual([after.commands[0].command, after.commands[0].state], ['Write made.txt', 'ok']);
  assert.ok(after.feed.some((item) => item.from === 'writer' && item.to === 'editor'));
  assert.equal(after.agents.find((agent) => agent.id === 'editor').uses.provider, 'groq', 'empty agents stay on Groq');
  await post('start', { goal: 'FAIL', agent: 'writer' });
  await app.engine.finished;
  assert.equal(app.engine.mission.answer, 'groq did it');
  assert.ok(app.engine.feed.some((item) => item.kind === 'notice' && /usage limit/.test(item.text)));
});

test('with only a subscription, all fifty agents use it', async (t) => {
  const { app, post, state } = await setup(t, () => 'x', { key: false });
  assert.ok((await state()).agents.every((agent) => agent.uses === null));
  assert.match((await post('start', { goal: 'x' })).body.error, /Nothing is connected/);
  app.connections.chatgpt = { state: 'ready' };
  assert.ok((await state()).agents.every((agent) => agent.uses.provider === 'chatgpt'));
});

test('other web pages and programs without the pass are kept out', async (t) => {
  const { base, headers, post } = await setup(t, () => 'x');
  assert.equal((await fetch(`${base}/api/state`)).status, 403);
  assert.equal((await fetch(`${base}/enter?pass=wrong`, { redirect: 'manual' })).status, 403);
  assert.equal((await post('stop', {}, { origin: 'https://evil.example' })).code, 403);
  assert.equal((await fetch(`${base}/api/stop`, { method: 'POST', headers: { cookie: headers.cookie } })).status, 403);
  assert.equal((await fetch(`${base}/..%2fdata%2fconfig.json`, { headers })).status, 404);
  const tries = [{ cookie: headers.cookie, origin: 'https://evil.example' }, { origin: base }];
  for (const wrong of tries) {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/terminal`, { headers: wrong });
    assert.equal(await new Promise((resolve) => { socket.on('open', () => resolve('open')); socket.on('error', () => resolve('refused')); }), 'refused');
  }
});

test('the terminal is a real shell', async (t) => {
  const { base, headers } = await setup(t, () => 'x');
  const socket = new WebSocket(`${base.replace('http', 'ws')}/terminal`, { headers });
  let text = '';
  socket.on('message', (raw) => { text += JSON.parse(raw).out; });
  await new Promise((resolve) => socket.on('open', resolve));
  await new Promise((r) => setTimeout(r, 2500));
  socket.send(JSON.stringify({ in: `node -p "40+2+'!'"\r` }));
  for (let i = 0; i < 60 && !text.includes('42!'); i++) await new Promise((r) => setTimeout(r, 200));
  assert.match(text, /42!/);
  socket.close();
});

test('settings, agents and notes are checked, saved and used', async (t) => {
  const { app, post, state, workspace } = await setup(t, () => 'x');
  assert.equal((await post('key', { provider: 'groq', key: 'wrong-key-000000' })).code, 400);
  assert.equal((await state()).keys.groq, '…3456', 'a wrong key does not replace a good one');
  assert.equal((await post('settings', { workspace, maxAgents: 99, parallel: 3, maxSteps: 12 })).code, 400);
  assert.equal((await post('settings', { workspace, maxAgents: 50, parallel: 2, maxSteps: 9 })).code, 200);
  await post('modelNote', { provider: 'groq', model: 'qwen/qwen3.8-27b', note: 'blog posts, stories, articles, writing and content' });
  assert.equal((await state()).agents.find((agent) => agent.id === 'writer').uses.model, 'qwen/qwen3.8-27b');
  const edited = { id: 'writer', name: 'Zed', role: 'Poet', description: 'Writes poems', provider: 'groq', model: 'openai/gpt-oss-20b', skills: ['plain-writing', 'missing'] };
  assert.equal((await post('agent', edited)).code, 200);
  const writer = (await state()).agents.find((agent) => agent.id === 'writer');
  assert.deepEqual([writer.name, writer.uses.model, writer.skills], ['Zed', 'openai/gpt-oss-20b', ['plain-writing']]);
  assert.equal((await post('agent', { ...edited, model: '--bad flag' })).code, 400);
  await post('resetAgent', { id: 'writer' });
  assert.equal(app.store.agent('writer').name, 'Sofia');
  assert.equal((await post('constructor')).code, 404);
});

test('plugins add tools only while they are switched on', async (t) => {
  let tools;
  const { app, post, state } = await setup(t, (body) => { tools = body.tools.map((entry) => entry.function.name); return 'ok'; });
  const folder = path.join(app.plugins.installed, 'dice');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'plugin.json'), '{"name":"dice","description":"Rolls"}');
  fs.writeFileSync(path.join(folder, 'index.mjs'), "export default { tools: [{ name: 'roll_dice', description: 'Roll', run: () => '4' }] };");
  await post('start', { goal: 'x', agent: 'writer' }); await app.engine.finished;
  assert.ok(tools.includes('read_web_page') && !tools.includes('roll_dice'));
  await post('plugin', { name: 'dice', on: true });
  assert.deepEqual((await state()).plugins.find((plugin) => plugin.name === 'dice').tools, ['roll_dice']);
  await post('start', { goal: 'x', agent: 'writer' }); await app.engine.finished;
  assert.ok(tools.includes('roll_dice'));
  fs.writeFileSync(path.join(folder, 'index.mjs'), 'throw new Error("oops")');
  await post('plugin', { name: 'dice', on: true });
  assert.equal((await state()).plugins.find((plugin) => plugin.name === 'dice').problem, 'oops');
  assert.equal((await post('removePlugin', { name: 'dice' })).code, 200);
});

test('waiting for a limit can be stopped', async () => {
  const groq = await fakeGroq(() => ({ status: 429, headers: { 'retry-after': '60' } }));
  process.env.FIFTY_GROQ_URL = groq.url;
  const stopper = new AbortController();
  setTimeout(() => stopper.abort(new Error('Stopped')), 300);
  await assert.rejects(new ApiModels().chat({ provider: 'groq', key: KEY, models: ['m'], messages: [], signal: stopper.signal }), /Stopped/);
  await groq.close();
});
