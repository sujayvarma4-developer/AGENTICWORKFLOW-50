// Local web server. Only this computer can reach it, and only with the private
// pass in data/access-token, because the page controls a real terminal.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { APP_DIR, DATA_DIR, Store } from './store.mjs';
import { Skills, Plugins } from './extensions.mjs';
import { ApiModels, listModels } from './api-models.mjs';
import { TOOLS, MODEL_NAME, runTool, toolStatus } from './cli.mjs';
import { Engine } from './engine.mjs';
import { Terminal } from './terminal.mjs';
import { checkWorkspace } from './safety.mjs';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const VENDOR = {
  '/vendor/xterm.js': '@xterm/xterm/lib/xterm.js',
  '/vendor/xterm.css': '@xterm/xterm/css/xterm.css',
  '/vendor/fit.js': '@xterm/addon-fit/lib/addon-fit.js',
};
const PROVIDERS = new Set(['auto', 'claude', 'chatgpt', 'gemini', 'gemini-api', 'groq']);

class BadRequest extends Error {}
const need = (ok, message) => { if (!ok) throw new BadRequest(message); };

export async function createApp({ dataDir = DATA_DIR, port = 4650, checkTools = true } = {}) {
  const store = new Store(dataDir);
  const skills = new Skills(dataDir);
  const plugins = new Plugins(dataDir, store);
  await plugins.load();
  const api = new ApiModels();
  const connections = Object.fromEntries(Object.keys(TOOLS).map((id) => [id, { state: 'checking' }]));
  const engine = new Engine({ store, skills, plugins, api, runTool, connections });
  const terminal = new Terminal(() => store.workspace());
  const pass = store.accessToken();
  const cookie = `fifty_${port}`;
  const watchers = new Set();
  const tell = (event) => { const text = JSON.stringify(event); for (const socket of watchers) socket.send(text); };
  const refresh = () => tell({ type: 'refresh' });
  engine.on('event', tell);

  async function checkConnections() {
    await Promise.all(Object.keys(TOOLS).map(async (id) => { connections[id] = await toolStatus(id); }));
    refresh();
  }
  if (checkTools) checkConnections().catch((error) => console.error('Could not check the sign-ins:', error.message));

  function state() {
    const { config } = store;
    return {
      agents: store.agents().map((agent) => {
        const route = engine.route(agent);
        return { ...agent, ...(engine.status.get(agent.id) ?? { state: 'idle', detail: '' }), uses: route && { provider: route.provider, type: route.type, model: route.model, how: route.how, matched: route.matched } };
      }),
      connections: Object.fromEntries(Object.entries(TOOLS).map(([id, tool]) => [id, { ...connections[id], label: tool.label, installPage: tool.installPage, install: tool.install }])),
      keys: { groq: config.keys.groq ? `…${config.keys.groq.slice(-4)}` : '', gemini: config.keys.gemini ? `…${config.keys.gemini.slice(-4)}` : '' },
      models: { groq: engine.modelsFor('groq'), gemini: engine.modelsFor('gemini') },
      skills: skills.list().map(({ body, ...rest }) => rest),
      plugins: plugins.list(),
      settings: { ...config.settings, workspace: store.workspace() },
      busy: Boolean(engine.stopper),
      mission: engine.mission,
      missions: store.missions,
      feed: engine.feed,
      commands: engine.commands,
    };
  }

  const number = (value, low, high, name) => {
    const result = Number(value);
    need(Number.isInteger(result) && result >= low && result <= high, `${name} must be between ${low} and ${high}.`);
    return result;
  };

  const actions = {
    async start({ goal, agent }) { return { id: await engine.start(goal, agent) }; },
    stop() { engine.stop(); },
    async check() { await checkConnections(); },

    async key({ provider, key }) {
      need(provider === 'groq' || provider === 'gemini', 'Unknown service.');
      const clean = String(key ?? '').trim();
      need(/^[\x21-\x7e]{10,300}$/.test(clean), 'That does not look like an API key.');
      const list = await listModels(provider, clean);
      need(list.length, 'The key works, but it gives access to no chat models.');
      api.forget(provider);
      store.config.keys[provider] = clean;
      store.config.models[provider].list = list;
      store.save();
      return { models: list.length };
    },
    removeKey({ provider }) {
      need(provider === 'groq' || provider === 'gemini', 'Unknown service.');
      store.config.keys[provider] = '';
      store.config.models[provider].list = [];
      store.save();
    },
    async refreshModels({ provider }) {
      need(store.config.keys[provider], 'Add a key first.');
      store.config.models[provider].list = await listModels(provider, store.config.keys[provider]);
      api.forget(provider);
      store.save();
    },
    modelNote({ provider, model, note }) {
      need(store.config.models[provider]?.list.includes(model), 'Unknown model.');
      store.config.models[provider].notes[model] = String(note ?? '').trim().slice(0, 600);
      store.save();
    },

    agent({ id, name, role, description, provider, model, skills: pinned }) {
      need(store.agent(id), 'That agent does not exist.');
      need(String(name ?? '').trim() && String(role ?? '').trim() && String(description ?? '').trim(), 'Name, role and description cannot be empty.');
      need(PROVIDERS.has(provider), 'Pick a connection.');
      need(!model || MODEL_NAME.test(model), 'That model name is not valid.');
      const known = new Set(skills.list().map((skill) => skill.name));
      store.updateAgent(id, {
        name: String(name).trim().slice(0, 40), role: String(role).trim().slice(0, 60), description: String(description).trim().slice(0, 600),
        provider, model: provider === 'auto' ? '' : String(model ?? ''), skills: (Array.isArray(pinned) ? pinned : []).filter((skill) => known.has(skill)).slice(0, 10),
      });
    },
    resetAgent({ id }) { need(store.agent(id), 'That agent does not exist.'); store.resetAgent(id); },
    assign({ ids, provider }) {
      need(PROVIDERS.has(provider), 'Pick a connection.');
      need(Array.isArray(ids) && ids.length && ids.every((id) => store.agent(id)), 'Pick at least one agent.');
      for (const id of ids) store.config.agents[id] = { ...store.config.agents[id], provider, model: '' };
      store.save();
    },

    async addSkill({ address, name, description, body }) { return { added: address ? await skills.addRepo(address) : skills.addText(name, description, body) }; },
    removeSkill({ name }) { skills.remove(String(name)); },
    async addPlugin({ address }) { return { added: await plugins.addRepo(address) }; },
    async plugin({ name, on }) { await plugins.toggle(String(name), on); },
    async removePlugin({ name }) { await plugins.drop(String(name)); },

    settings({ workspace, maxAgents, parallel, maxSteps }) {
      need(!engine.stopper, 'Wait until the agents finish before changing settings.');
      const next = { maxAgents: number(maxAgents, 1, 50, 'Agents per goal'), parallel: number(parallel, 1, 10, 'Agents at the same time'), maxSteps: number(maxSteps, 3, 60, 'Steps per agent') };
      if (path.resolve(String(workspace ?? '')) !== store.workspace()) next.workspace = checkWorkspace(String(workspace));
      Object.assign(store.config.settings, next);
      store.save();
    },
    async signIn({ tool }) {
      need(TOOLS[tool], 'Unknown tool.');
      await terminal.type(`${TOOLS[tool].signIn}\r`);
    },
    // Typed but not started, so the person presses Enter themselves.
    async install({ tool }) {
      need(TOOLS[tool]?.install, 'Install this one from its website.');
      await terminal.type(TOOLS[tool].install);
    },
  };

  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const same = (value) => {
    const a = Buffer.from(String(value ?? ''));
    const b = Buffer.from(pass);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const allowed = (request) => {
    const found = (request.headers.cookie ?? '').split(/;\s*/).find((part) => part.startsWith(`${cookie}=`));
    return hosts.has(request.headers.host) && same(found?.slice(cookie.length + 1));
  };
  const sameSite = (request) => request.headers.origin === `http://${request.headers.host}`;

  async function readBody(request) {
    let text = '';
    for await (const part of request) { text += part; need(text.length < 400000, 'That is too much text.'); }
    try { return JSON.parse(text || '{}'); } catch { throw new BadRequest('The request was not valid.'); }
  }

  const server = http.createServer(async (request, response) => {
    const reply = (code, body, type = 'application/json', extra = {}) => {
      response.writeHead(code, {
        'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        ...extra,
      });
      response.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (!hosts.has(request.headers.host)) return reply(403, 'Not allowed.', 'text/plain');
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (url.pathname === '/enter') {
        if (!same(url.searchParams.get('pass'))) return reply(403, 'This link is not valid. Start the app again to get a new one.', 'text/plain');
        return reply(302, '', 'text/plain', { location: '/', 'set-cookie': `${cookie}=${pass}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
      }
      if (!allowed(request)) return reply(403, 'Open the app with the link shown where you started it.', 'text/plain');
      if (request.method === 'GET') {
        if (url.pathname === '/api/state') return reply(200, state());
        const file = VENDOR[url.pathname] ? path.join(APP_DIR, 'node_modules', VENDOR[url.pathname]) : path.join(APP_DIR, 'public', url.pathname === '/' ? 'index.html' : path.basename(url.pathname));
        if (!fs.existsSync(file) || !TYPES[path.extname(file)]) return reply(404, 'Not found.', 'text/plain');
        return reply(200, fs.readFileSync(file), TYPES[path.extname(file)]);
      }
      const name = url.pathname.replace(/^\/api\//, '');
      if (request.method !== 'POST' || !Object.hasOwn(actions, name)) return reply(404, { error: 'Not found.' });
      if (!sameSite(request)) return reply(403, { error: 'Not allowed.' });
      const result = await actions[name](await readBody(request));
      refresh();
      return reply(200, result ?? {});
    } catch (error) {
      return reply(400, { error: error.message || 'Something went wrong.' });
    }
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
  server.on('upgrade', (request, socket, head) => {
    const route = request.url;
    if (!allowed(request) || !sameSite(request) || (route !== '/events' && route !== '/terminal')) return socket.destroy();
    sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => ws.close());
      if (route === '/terminal') { terminal.connect(ws); return; }
      watchers.add(ws);
      ws.on('close', () => watchers.delete(ws));
    });
  });

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const close = async () => {
    engine.stop();
    await engine.finished;
    terminal.close();
    for (const client of sockets.clients) client.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return { store, skills, plugins, api, engine, connections, terminal, server, close, link: `http://127.0.0.1:${port}/enter?pass=${pass}`, pass, cookie };
}

function openBrowser(link) {
  const [file, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', link]] : process.platform === 'darwin' ? ['open', [link]] : ['xdg-open', [link]];
  spawn(file, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT) || 4650;
  try {
    const app = await createApp({ port });
    console.log(`\n  Fifty Agents is running.\n  Open: ${app.link}\n\n  This link is private to you. Press Ctrl+C to stop.\n`);
    if (process.argv.includes('--open')) openBrowser(app.link);
    process.on('SIGINT', async () => { await app.close(); process.exit(0); });
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const store = new Store();
    const link = `http://127.0.0.1:${port}/enter?pass=${store.accessToken()}`;
    console.log(`\n  Port ${port} is already in use. If Fifty Agents is already running, open:\n  ${link}\n`);
    if (process.argv.includes('--open')) openBrowser(link);
  }
}
