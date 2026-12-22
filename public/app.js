import { NeuralView } from './neural.js';

const $ = (id) => document.getElementById(id);
const TEAMS = { lead: 'Leads', research: 'Research', build: 'Build', data: 'Data', design: 'Design', quality: 'Checks', words: 'Writing' };
const PROVIDERS = { auto: 'Empty: use Groq by description', claude: 'Claude (my subscription)', chatgpt: 'ChatGPT (my subscription)', gemini: 'Gemini (my subscription)', groq: 'Groq key', 'gemini-api': 'Gemini API key' };
const SHORT = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', groq: 'Groq' };
const TASK_STATES = { waiting: 'Waiting', working: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const JOB_STATES = { planning: 'Making a plan', working: 'Working', done: 'Finished', partly: 'Finished, some tasks failed', failed: 'Did not work', stopped: 'Stopped' };
const KINDS = { task: 'gives a task to', question: 'asks', answer: 'answers', result: 'sends results to', message: 'tells' };

let state;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.style.cssText = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false && child !== ''));
  return node;
}

async function send(action, body = {}) {
  const response = await fetch(`/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('The app is not answering. Is it still running?'); });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Something went wrong.');
  return result;
}

// Runs an action from a button, shows it is busy, and prints any problem next to it.
async function press(button, out, work, busyText) {
  const label = button.textContent;
  button.disabled = true;
  if (busyText) button.textContent = busyText;
  out.textContent = '';
  try { return await work(); } catch (error) { out.textContent = error.message; return undefined; } finally { button.disabled = false; button.textContent = label; }
}

const agentOf = (id) => state.agents.find((agent) => agent.id === id);
const nameOf = (id) => (id === 'you' ? 'You' : agentOf(id)?.name ?? id);
const dot = (provider) => el('span', { class: provider ? 'dot' : 'dot off', style: provider ? `--c:var(--${provider})` : '' });

/* Text from models becomes page elements, never HTML. */
function inline(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map((part) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return el('strong', {}, part.slice(2, -2));
    if (/^`[^`]+`$/.test(part)) return el('code', {}, part.slice(1, -1));
    return part;
  });
}
const ITEM = /^\s*([-*•]|\d+[.)])\s+/;
function rich(text) {
  const box = el('div', { class: 'text' });
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      box.append(el('pre', {}, code.join('\n')));
    } else if (/^#{1,6}\s/.test(line)) box.append(el('h3', {}, inline(line.replace(/^#+\s*/, ''))));
    else if (ITEM.test(line)) {
      const list = el(/^\s*\d/.test(line) ? 'ol' : 'ul');
      for (; i < lines.length && ITEM.test(lines[i]); i++) list.append(el('li', {}, inline(lines[i].replace(ITEM, ''))));
      i--;
      box.append(list);
    } else if (line.trim()) box.append(el('p', {}, inline(line)));
  }
  return box;
}

/* ---- network ---- */
const net = new NeuralView($('net'), { label: $('net-name'), onPick: (id) => openAgent(id) });
const bigNet = new NeuralView($('net-big'), { label: $('net-big-name'), onPick: (id) => { $('big').close(); openAgent(id); }, detail: 2 });
$('net-grow').onclick = () => $('big').showModal();

/* ---- main page ---- */
function drawLinks() {
  const words = { ready: 'connected', missing: 'not installed', 'signed-out': 'not signed in', checking: 'checking', error: 'problem' };
  const items = Object.entries(state.connections).map(([id, link]) => ({ id, name: link.label, on: link.state === 'ready', text: words[link.state] }));
  items.push({ id: 'groq', name: 'Groq', on: Boolean(state.keys.groq), text: state.keys.groq ? 'connected' : 'no key' });
  if (state.keys.gemini) items.push({ id: 'gemini', name: 'Gemini API', on: true, text: 'connected' });
  $('links').replaceChildren(...items.map((item) => el('span', {}, dot(item.on ? item.id : ''), `${item.name} ${item.text}`)));
}

function shownModel(agent) {
  if (!agent.uses) return 'Not connected';
  return `${SHORT[agent.uses.provider]}${agent.uses.model ? `, ${agent.uses.model.split('/').at(-1)}` : ''}`;
}

function agentCard(agent) {
  const now = { working: agent.detail || 'Working', waiting: agent.detail, failed: `Failed: ${agent.detail}`, done: 'Done' }[agent.state];
  return el('button', { class: `agent ${agent.state}`, id: `card-${agent.id}`, onclick: () => openAgent(agent.id), title: now || agent.description },
    dot(agent.uses?.provider), el('span', { class: 'name' }, el('b', {}, agent.name), ` ${agent.role}`),
    el('span', { class: 'line' }, now || shownModel(agent)));
}

function drawAgents() {
  $('agents').replaceChildren(...Object.entries(TEAMS).map(([team, title]) => {
    const members = state.agents.filter((agent) => agent.team === team);
    const values = new Set(members.map((agent) => agent.provider));
    const one = values.size === 1;
    const pick = el('select', {}, !one && el('option', { value: '', disabled: true, selected: true }, 'Mixed'),
      Object.entries(PROVIDERS).map(([value, label]) => el('option', { value, selected: one && values.has(value) }, label)));
    pick.onchange = () => send('assign', { ids: members.map((agent) => agent.id), provider: pick.value }).catch((error) => { $('goal-error').textContent = error.message; });
    return el('section', { class: 'team' },
      el('div', { class: 'team-head' }, el('h2', {}, `${title} (${members.length})`), el('label', {}, 'Whole team uses', pick)),
      el('ul', { class: 'agents' }, members.map((agent) => el('li', {}, agentCard(agent)))));
  }));
  const old = $('goal-agent').value;
  $('goal-agent').replaceChildren(el('option', { value: '' }, 'the team lead, who picks agents'), ...state.agents.map((agent) => el('option', { value: agent.id }, `only ${agent.name}, ${agent.role}`)));
  $('goal-agent').value = old;
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

function jobBody(job) {
  return [
    job.answer && rich(job.answer),
    job.tasks.length > 0 && el('ul', { class: 'steps' }, job.tasks.map((task) => el('li', {},
      el('span', { class: `state ${task.state}` }, TASK_STATES[task.state]),
      el('span', {}, el('b', {}, nameOf(task.agent)), ` ${cut(task.task, 220)}`),
      task.result && (job.tasks.length > 1 || !job.answer)
        ? el('details', {}, el('summary', {}, `Report${task.uses ? ` (${[SHORT[task.uses.provider], task.uses.model].filter(Boolean).join(', ')})` : ''}`), rich(task.result)) : null))),
  ];
}

function drawMission() {
  const { mission, missions } = state;
  const opened = new Set([...document.querySelectorAll('#mission details[open]')].map((node) => node.dataset.key));
  const parts = [];
  if (!state.agents.some((agent) => agent.uses)) {
    const checking = Object.values(state.connections).some((link) => link.state === 'checking');
    parts.push(el('div', { class: 'notice' }, el('b', {}, checking ? 'Looking for your sign-ins' : 'Connect one account to begin'),
      el('p', { class: 'soft' }, 'Add a free Groq key, or sign in to Claude, ChatGPT or Gemini. One is enough for all fifty agents.'),
      el('button', { class: 'main-button', onclick: () => openSetup('connections') }, 'Open connections')));
  }
  if (mission) parts.push(el('article', { class: 'job' }, el('h2', {}, JOB_STATES[mission.state]), el('p', { class: 'job-goal' }, mission.goal), jobBody(mission)));
  const earlier = missions.filter((job) => job.id !== mission?.id);
  if (earlier.length) {
    parts.push(el('details', { class: 'earlier' }, el('summary', {}, `Earlier goals (${earlier.length})`),
      earlier.map((job) => el('details', { class: 'job' }, el('summary', {}, `${new Date(job.startedAt).toLocaleString()}: ${cut(job.goal, 90)}`), jobBody(job)))));
  }
  $('mission').replaceChildren(...parts);
  // Keep reports open while the page updates itself.
  document.querySelectorAll('#mission details').forEach((node, index) => {
    node.dataset.key = `${mission?.id}-${index}`;
    if (opened.has(node.dataset.key)) node.open = true;
  });
  $('stop').hidden = !state.busy;
  $('run').disabled = state.busy;
  $('run').textContent = state.busy ? 'Agents are working' : 'Start';
}

function feedItem(item) {
  if (item.kind === 'notice') return el('li', {}, el('p', {}, item.text));
  const row = el('li', {}, el('button', { onclick: () => row.classList.toggle('open') },
    el('span', { class: 'who' }, dot(item.from === 'you' ? '' : agentOf(item.from)?.uses?.provider), nameOf(item.from), el('span', { class: 'what' }, KINDS[item.kind]), nameOf(item.to)),
    el('p', {}, item.text)));
  return row;
}
function drawFeed() {
  $('feed').replaceChildren(...(state.feed.length ? [...state.feed].reverse().map(feedItem) : [el('li', { class: 'soft' }, 'Nothing yet. Start a goal and the agents’ messages show up here.')]));
}

function commandRow(item) {
  return el('details', { id: `cmd-${item.id}` },
    el('summary', {}, el('span', { class: `state ${item.state}` }, item.state), ' ', el('span', { class: 'by' }, nameOf(item.agent)), ' ', item.command),
    el('pre', {}, item.output || (item.state === 'running' ? 'Still running' : 'No output')));
}
function drawCommands() {
  $('commands').replaceChildren(...(state.commands.length ? state.commands.map(commandRow) : ['Commands that agents run show up here, with their output.']));
  $('command-count').textContent = state.commands.length ? `(${state.commands.length})` : '';
}

function drawAll() {
  drawLinks(); drawAgents(); drawMission(); drawFeed(); drawCommands();
  net.setAgents(state.agents);
  bigNet.setAgents(state.agents);
}

$('goal-form').onsubmit = async (event) => {
  event.preventDefault();
  $('goal-error').textContent = '';
  const goal = $('goal').value;
  net.clear();
  bigNet.clear();
  try {
    await send('start', { goal, agent: $('goal-agent').value });
    $('goal').value = '';
  } catch (error) { $('goal-error').textContent = error.message; }
};
$('goal').addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) $('goal-form').requestSubmit(); });
$('stop').onclick = () => send('stop').catch((error) => { $('goal-error').textContent = error.message; });

/* ---- setup ---- */
const errorLine = (text = '') => el('p', { class: 'error', role: 'alert' }, text);
const again = async (name, message) => { await load(); openSetup(name, message); };

const SETUP = {
  connections: ['Connections', () => {
    const tools = Object.entries(state.connections).map(([id, link]) => {
      const out = errorLine();
      const about = {
        ready: 'Connected with your own sign-in.', 'signed-out': 'Installed, but not signed in.', checking: 'Checking.', error: `Could not check it. ${link.detail ?? ''}`,
        missing: id === 'gemini' ? 'Needs Google’s Antigravity tool. Personal Gemini plans work through it now.' : `Needs the official ${id === 'chatgpt' ? 'Codex' : 'Claude Code'} tool.`,
      };
      const go = (label, action) => {
        const button = el('button', { onclick: () => press(button, out, async () => { await send(action, { tool: id }); $('setup').close(); showTerminal(true, 'shell'); shell.focus(); }) }, label);
        return button;
      };
      return el('div', { class: 'block' },
        el('div', { class: 'spread' }, el('h3', { class: 'who' }, dot(link.state === 'ready' ? id : ''), `${link.label} subscription`),
          el('div', { class: 'row' }, link.state === 'signed-out' && go('Sign in', 'signIn'), link.state === 'missing' && link.install && go('Put install command in terminal', 'install'),
            link.state === 'missing' && el('a', { href: link.installPage, target: '_blank', rel: 'noreferrer' }, 'Install page'))),
        el('p', { class: 'soft' }, about[link.state]), out);
    });
    const checkOut = errorLine();
    const check = el('button', { onclick: () => press(check, checkOut, async () => { await send('check'); await again('connections'); }, 'Checking') }, 'Check sign-ins again');
    const keyBlock = (provider, title, about, link) => {
      const out = errorLine();
      const input = el('input', { type: 'password', autocomplete: 'off', placeholder: 'Paste the key here', 'aria-label': `${title} key` });
      const save = el('button', { class: 'main-button' }, 'Save key');
      const form = el('form', { class: 'row' }, input, save);
      form.onsubmit = async (event) => { event.preventDefault(); if (await press(save, out, () => send('key', { provider, key: input.value }), 'Checking')) await again('connections'); };
      const remove = el('button', { onclick: () => press(remove, out, async () => { await send('removeKey', { provider }); await again('connections'); }) }, 'Remove key');
      return el('div', { class: 'block' }, el('h3', { class: 'who' }, dot(state.keys[provider] ? provider : ''), title),
        el('p', { class: 'soft' }, about, ' ', el('a', { href: link, target: '_blank', rel: 'noreferrer' }, 'Get a key')),
        state.keys[provider] ? el('div', { class: 'row' }, `Saved key ending in ${state.keys[provider].slice(1)}, ${state.models[provider].length} models`, remove) : form, out);
    };
    return [
      keyBlock('groq', 'Groq', 'Used by every agent you leave empty. On a free Groq account nothing is charged, but there are limits per minute and per day.', 'https://console.groq.com/keys'),
      ...tools, el('div', { class: 'row last' }, check), checkOut,
      keyBlock('gemini', 'Gemini API key (optional)', 'Another way to use Gemini, without the Antigravity tool.', 'https://aistudio.google.com/apikey'),
      el('p', { class: 'soft' }, 'Keys are saved only on this computer, in the app’s data folder. Your Claude, ChatGPT and Gemini sign-ins stay inside their own tools.'),
    ];
  }],

  models: ['Models', () => {
    const blocks = ['groq', 'gemini'].filter((provider) => state.keys[provider]).flatMap((provider) => state.models[provider].map((model) => {
      const out = errorLine();
      const users = state.agents.filter((agent) => agent.uses?.type === 'api' && agent.uses.provider === provider && agent.uses.model === model.id);
      const note = el('textarea', { rows: 2, value: model.note, 'aria-label': `What ${model.id} is good at`, placeholder: 'For example: fast and good at short writing' });
      const save = el('button', { onclick: () => press(save, out, async () => { await send('modelNote', { provider, model: model.id, note: note.value }); await again('models', 'Saved.'); }) }, 'Save');
      return el('div', { class: 'block' }, el('div', { class: 'spread' }, el('h3', {}, model.id), el('span', { class: 'soft' }, `${users.length} agents`)), note,
        el('div', { class: 'row' }, save, el('span', { class: 'soft' }, users.slice(0, 8).map((agent) => agent.name).join(', ') + (users.length > 8 ? ' and more' : ''))), out);
    }));
    return [
      el('p', { class: 'soft' }, 'Describe what each model is good at. Every empty agent gets the model whose description fits its own description best, and moves to the next one when a limit is reached.'),
      ...(blocks.length ? blocks : [el('div', { class: 'block' }, el('p', {}, 'Add a Groq key first. Its models show up here.'), el('button', { onclick: () => openSetup('connections') }, 'Open connections'))]),
    ];
  }],

  skills: ['Skills', () => {
    const out = errorLine();
    const address = el('input', { placeholder: 'owner/repository or a GitHub address', 'aria-label': 'Repository' });
    const add = el('button', { class: 'main-button' }, 'Install');
    const install = el('form', { class: 'row' }, address, add);
    const after = (result) => result && again('skills', `Added ${result.added.join(', ')}.`);
    install.onsubmit = async (event) => { event.preventDefault(); after(await press(add, out, () => send('addSkill', { address: address.value }), 'Installing')); };
    const name = el('input', { 'aria-label': 'Name', placeholder: 'Name' });
    const about = el('input', { 'aria-label': 'When to use it', placeholder: 'When should an agent use it?' });
    const body = el('textarea', { rows: 6, 'aria-label': 'Instructions', placeholder: 'Instructions, step by step' });
    const write = el('button', {}, 'Add skill');
    const writeOut = errorLine();
    const own = el('form', {}, [name, about, body, write].map((part) => el('div', { class: 'field' }, part)), writeOut);
    own.onsubmit = async (event) => { event.preventDefault(); after(await press(write, writeOut, () => send('addSkill', { name: name.value, description: about.value, body: body.value }))); };
    return [
      el('p', { class: 'soft' }, 'A skill is a page of instructions (SKILL.md). Agents see the ones that fit their task. Install only from people you trust, because agents follow these instructions without asking you.'),
      install, out, el('details', { class: 'block' }, el('summary', {}, 'Write your own skill'), own),
      ...state.skills.map((skill) => {
        const rowOut = errorLine();
        const remove = el('button', { 'aria-label': `Remove ${skill.name}`, onclick: () => press(remove, rowOut, async () => { await send('removeSkill', { name: skill.name }); await again('skills'); }) }, 'Remove');
        return el('div', { class: 'block' }, el('div', { class: 'spread' }, el('h3', {}, skill.name), skill.builtIn ? el('span', { class: 'soft' }, 'Built in') : remove), el('p', { class: 'soft' }, skill.description), rowOut);
      }),
    ];
  }],

  plugins: ['Plugins', () => {
    const out = errorLine();
    const address = el('input', { placeholder: 'owner/repository or a GitHub address', 'aria-label': 'Repository' });
    const add = el('button', { class: 'main-button' }, 'Install');
    const install = el('form', { class: 'row' }, address, add);
    install.onsubmit = async (event) => {
      event.preventDefault();
      const result = await press(add, out, () => send('addPlugin', { address: address.value }), 'Installing');
      if (result) again('plugins', `Installed ${result.added.join(', ')}. Switch it on to use it.`);
    };
    return [
      el('p', { class: 'soft' }, 'A plugin is code that gives agents a new tool. It can do anything this app can do on your computer, so a new one stays off until you switch it on. Agents that use Groq or a Gemini API key can use plugins. Agents on a subscription use the tools built into Claude, ChatGPT or Gemini.'),
      install, out,
      ...state.plugins.map((plugin) => {
        const rowOut = errorLine(plugin.problem ? `This plugin did not start: ${plugin.problem}` : '');
        const box = el('input', { type: 'checkbox', checked: plugin.on });
        box.onchange = async () => { try { await send('plugin', { name: plugin.name, on: box.checked }); await again('plugins'); } catch (error) { rowOut.textContent = error.message; } };
        const remove = el('button', { 'aria-label': `Remove ${plugin.name}`, onclick: () => press(remove, rowOut, async () => { await send('removePlugin', { name: plugin.name }); await again('plugins'); }) }, 'Remove');
        return el('div', { class: 'block' }, el('div', { class: 'spread' }, el('label', { class: 'switch' }, box, el('h3', {}, plugin.name)), plugin.builtIn ? el('span', { class: 'soft' }, 'Built in') : remove),
          el('p', { class: 'soft' }, plugin.description, plugin.tools.length > 0 && ` Tools: ${plugin.tools.join(', ')}.`), rowOut);
      }),
    ];
  }],

  settings: ['Settings', () => {
    const { settings } = state;
    const out = errorLine();
    const field = (label, help, input) => el('label', { class: 'field' }, el('span', {}, label), input, el('small', { class: 'soft' }, help));
    const number = (value, min, max) => el('input', { type: 'number', min, max, value });
    const workspace = el('input', { value: settings.workspace });
    const maxAgents = number(settings.maxAgents, 1, 50);
    const parallel = number(settings.parallel, 1, 10);
    const maxSteps = number(settings.maxSteps, 3, 60);
    const save = el('button', { class: 'main-button' }, 'Save settings');
    const form = el('form', {},
      field('Work folder', 'Agents make and change files here. Auto mode is always on, so pick a folder made for this.', workspace),
      field('Agents per goal', 'The most agents the lead may use for one goal, up to 49 plus the lead. More agents use up free limits faster.', maxAgents),
      field('Agents at the same time', 'For Groq and Gemini API agents. Each subscription runs two at a time.', parallel),
      field('Steps per agent', 'An agent on Groq or the Gemini API stops after this many steps.', maxSteps),
      el('div', { class: 'field' }, save), out);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const values = { workspace: workspace.value, maxAgents: maxAgents.value, parallel: parallel.value, maxSteps: maxSteps.value };
      if (await press(save, out, () => send('settings', values))) await again('settings', 'Saved.');
    };
    return [form];
  }],
};

function openSetup(name, message = '') {
  const [title, build] = SETUP[name];
  $('setup-title').textContent = title;
  $('setup-body').replaceChildren(...(message ? [el('p', { role: 'status' }, el('b', {}, message))] : []), ...build());
  if (!$('setup').open) $('setup').showModal();
}
document.querySelectorAll('[data-open]').forEach((button) => { button.onclick = () => openSetup(button.dataset.open); });
document.querySelectorAll('[data-close]').forEach((button) => { button.onclick = () => button.closest('dialog').close(); });
document.querySelectorAll('dialog').forEach((dialog) => dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); }));

function openAgent(id) {
  const agent = agentOf(id);
  const out = errorLine();
  const field = (label, input) => el('label', { class: 'field' }, el('span', {}, label), input);
  const name = el('input', { value: agent.name, maxLength: 40 });
  const role = el('input', { value: agent.role, maxLength: 60 });
  const description = el('textarea', { rows: 3, value: agent.description, maxLength: 600 });
  const provider = el('select', {}, Object.entries(PROVIDERS).map(([value, label]) => el('option', { value, selected: value === agent.provider }, label)));
  const modelBox = el('div');
  let model = null;
  const drawModel = () => {
    const kind = provider.value;
    const value = kind === agent.provider ? agent.model : '';
    model = null;
    if (kind === 'auto') return modelBox.replaceChildren();
    if (kind === 'groq' || kind === 'gemini-api') {
      const list = state.models[kind === 'groq' ? 'groq' : 'gemini'];
      model = el('select', {}, el('option', { value: '' }, 'Best match for the description'), list.map((entry) => el('option', { value: entry.id, selected: entry.id === value }, entry.id)));
    } else model = el('input', { value, placeholder: 'Leave empty for the usual model' });
    return modelBox.replaceChildren(field('Model', model));
  };
  provider.onchange = drawModel;
  drawModel();
  const boxes = state.skills.map((skill) => el('input', { type: 'checkbox', value: skill.name, checked: agent.skills.includes(skill.name) }));
  const save = el('button', { class: 'main-button' }, 'Save agent');
  const reset = el('button', { type: 'button', onclick: () => press(reset, out, async () => { await send('resetAgent', { id }); await load(); openAgent(id); }) }, 'Undo my changes');
  const { uses } = agent;
  const why = !uses ? 'Not connected to anything yet.' : [
    `Uses ${shownModel(agent)} now.`,
    uses.how === 'not-connected' && 'The connection you picked is not ready, so another one is used.',
    uses.matched.length && `Picked because both are about: ${uses.matched.join(', ')}.`,
  ].filter(Boolean).join(' ');
  const doing = agent.state !== 'idle' && agent.detail ? `${{ failed: 'Failed', done: 'Finished' }[agent.state] ?? 'Now'}: ${agent.detail}` : '';
  const form = el('form', {}, field('Name', name), field('Role', role), field('Description (this also picks the model)', description), field('Connection', provider), modelBox,
    el('div', { class: 'field' }, el('span', {}, 'Always give these skills'), el('div', { class: 'checks' }, state.skills.map((skill, i) => el('label', { title: skill.description }, boxes[i], skill.name)))),
    el('div', { class: 'field row' }, save, reset), out);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const skills = boxes.filter((box) => box.checked).map((box) => box.value);
    const values = { id, name: name.value, role: role.value, description: description.value, provider: provider.value, model: model?.value ?? '', skills };
    if (await press(save, out, () => send('agent', values))) { await load(); $('agent').close(); }
  };
  $('agent-title').textContent = `${agent.name}, ${agent.role}`;
  $('agent-body').replaceChildren(el('p', { class: 'soft' }, why), el('p', {}, doing), form);
  if (!$('agent').open) $('agent').showModal();
}

/* ---- terminal ---- */
const shell = new window.Terminal({ fontFamily: '"Cascadia Mono", Consolas, Menlo, monospace', fontSize: 13, scrollback: 5000, theme: { background: '#0a0f10', foreground: '#d5dedb', cursor: '#62cdb5', selectionBackground: '#2f4a4a' } });
const fit = new window.FitAddon.FitAddon();
shell.loadAddon(fit);
shell.open($('shell'));
let shellSocket;
const sendShell = (message) => { if (shellSocket?.readyState === 1) shellSocket.send(JSON.stringify(message)); };
shell.onData((data) => sendShell({ in: data }));
shell.onResize(({ cols, rows }) => sendShell({ cols, rows }));
const refit = () => { if ($('shell').clientWidth) fit.fit(); };
new ResizeObserver(refit).observe($('shell'));

function showTerminal(open, tab) {
  $('term').classList.toggle('closed', !open);
  $('term-hide').textContent = open ? 'Hide' : 'Show';
  $('term-hide').setAttribute('aria-expanded', open);
  if (tab) {
    for (const name of ['shell', 'commands']) {
      $(name).hidden = name !== tab;
      $(`tab-${name}`).setAttribute('aria-selected', name === tab);
      $(`tab-${name}`).tabIndex = name === tab ? 0 : -1;
    }
  }
  refit();
  $('commands').scrollTop = $('commands').scrollHeight;
}
$('term-hide').onclick = () => showTerminal($('term').classList.contains('closed'));
for (const [name, other] of [['shell', 'commands'], ['commands', 'shell']]) {
  $(`tab-${name}`).onclick = () => showTerminal(true, name);
  $(`tab-${name}`).onkeydown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    showTerminal(true, other);
    $(`tab-${other}`).focus();
  };
}

/* ---- live updates ---- */
let loading = null;
let stale = false;
function load() {
  stale = true;
  loading ??= (async () => {
    try {
      while (stale) {
        stale = false;
        const response = await fetch('/api/state');
        if (!response.ok) throw new Error(await response.text());
        state = await response.json();
      }
      drawAll();
    } finally { loading = null; }
  })();
  return loading;
}

const HANDLE = {
  refresh: () => load().catch(() => {}),
  agent({ id, state: now, detail }) {
    const agent = agentOf(id);
    Object.assign(agent, { state: now, detail });
    const card = $(`card-${id}`);
    const focused = document.activeElement === card;
    const fresh = agentCard(agent);
    card?.replaceWith(fresh);
    if (focused) fresh.focus();
    net.setState(id, now);
    bigNet.setState(id, now);
  },
  feed({ item }) {
    if (state.feed.some((other) => other.id === item.id)) return;
    state.feed.push(item);
    if (state.feed.length === 1) $('feed').replaceChildren();
    $('feed').prepend(feedItem(item));
    net.signal(item.from, item.to);
    bigNet.signal(item.from, item.to);
  },
  command({ item }) {
    const at = state.commands.findIndex((entry) => entry.id === item.id);
    const box = $('commands');
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const fresh = commandRow(item);
    if (at >= 0) {
      state.commands[at] = item;
      const old = $(`cmd-${item.id}`);
      fresh.open = Boolean(old?.open);
      old?.replaceWith(fresh);
    } else {
      state.commands.push(item);
      if (state.commands.length === 1) box.replaceChildren();
      box.append(fresh);
      $('command-count').textContent = `(${state.commands.length})`;
    }
    if (atEnd) box.scrollTop = box.scrollHeight;
  },
  mission({ mission }) { state.mission = mission; drawMission(); },
};

function connect() {
  const events = new WebSocket(`ws://${location.host}/events`);
  events.onopen = async () => {
    try { await load(); } catch { events.close(); return; }
    $('lost').hidden = true;
    shell.reset();
    shellSocket = new WebSocket(`ws://${location.host}/terminal`);
    shellSocket.onmessage = ({ data }) => shell.write(JSON.parse(data).out);
    shellSocket.onopen = () => { refit(); sendShell({ cols: shell.cols, rows: shell.rows }); };
  };
  events.onmessage = ({ data }) => { const event = JSON.parse(data); if (state) HANDLE[event.type]?.(event); };
  events.onclose = () => { $('lost').hidden = false; shellSocket?.close(); setTimeout(connect, 2000); };
}
if (innerWidth <= 860 || innerHeight < 620) showTerminal(false);
connect();
