// Skills are written instructions (SKILL.md). Plugins are code that adds tools.
// Both can be installed from a public git repository.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { APP_DIR } from './store.mjs';
import { commandEnv } from './safety.mjs';
import { runProcess } from './cli.mjs';

const NAME = /^[a-z0-9][a-z0-9-]{0,49}$/;
export const cleanName = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');

export function repoAddress(value) {
  const input = String(value ?? '').trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(input) && !input.startsWith('.')) return `https://github.com/${input}.git`;
  let url;
  try { url = new URL(input); } catch { throw new Error('Use a GitHub address or owner/repository.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use a public https:// address.');
  // A link to a folder inside a GitHub repository still names the repository.
  if (url.hostname === 'github.com') {
    const [owner, repo] = url.pathname.split('/').filter(Boolean);
    if (!owner || !repo) throw new Error('That address has no repository in it.');
    return `https://github.com/${owner}/${repo.replace(/\.git$/, '')}.git`;
  }
  return url.href;
}

async function download(address) {
  const url = repoAddress(address);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fifty-'));
  const env = { ...commandEnv(), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  let result;
  try {
    result = await runProcess('git', ['-c', 'core.symlinks=false', '-c', 'credential.helper=', 'clone', '--depth', '1', '--quiet', '--', url, path.join(folder, 'repo')], { env, timeout: 120000 });
  } catch {
    fs.rmSync(folder, { recursive: true, force: true });
    throw new Error('Git is needed to install from a repository. Install it from git-scm.com.');
  }
  if (result.code !== 0) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw new Error(`Could not download that repository. ${result.stderr.trim().split('\n').at(-1)?.slice(0, 200) ?? ''}`);
  }
  return { repo: path.join(folder, 'repo'), clean: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

function findFolders(root, fileName, depth = 6) {
  const found = [];
  const walk = (dir, left) => {
    if (fs.existsSync(path.join(dir, fileName))) { found.push(dir); return; }
    if (!left) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !['.git', 'node_modules'].includes(entry.name)) walk(path.join(dir, entry.name), left - 1);
    }
  };
  walk(root, depth);
  return found;
}

const copyFolder = (from, to) => fs.cpSync(from, to, { recursive: true, filter: (item) => !fs.lstatSync(item).isSymbolicLink() && path.basename(item) !== '.git' });

export function parseSkill(source, fallbackName) {
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  const head = match?.[1] ?? '';
  const field = (name) => {
    const lines = head.split(/\r?\n/);
    const at = lines.findIndex((line) => line.startsWith(`${name}:`));
    if (at < 0) return '';
    let value = lines[at].slice(name.length + 1).trim();
    if (/^[>|][+-]?$/.test(value)) value = '';
    for (let i = at + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) value += ' ' + lines[i].trim();
    return value.trim().replace(/^(["'])(.*)\1$/, '$2');
  };
  const body = (match?.[2] ?? source).trim();
  return { name: cleanName(field('name') || fallbackName), description: (field('description') || body.split('\n')[0].replace(/^#+\s*/, '')).slice(0, 400), body };
}

class Library {
  constructor(kind, installed) {
    this.builtIn = path.join(APP_DIR, kind);
    this.installed = installed;
    fs.mkdirSync(installed, { recursive: true });
  }

  folders() {
    const read = (dir, own) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [])
      .filter((entry) => entry.isDirectory() && NAME.test(entry.name) && entry.name !== 'installed')
      .map((entry) => ({ name: entry.name, folder: path.join(dir, entry.name), builtIn: own }));
    return [...read(this.builtIn, true), ...read(this.installed, false)];
  }

  target(name) {
    if (!NAME.test(name) || name === 'installed') throw new Error('Use a name with letters, numbers and dashes.');
    if (fs.existsSync(path.join(this.builtIn, name))) throw new Error(`"${name}" is already built in.`);
    return path.join(this.installed, name);
  }

  remove(name) {
    const target = this.target(name);
    if (!fs.existsSync(target)) throw new Error('That is not installed.');
    fs.rmSync(target, { recursive: true, force: true });
  }
}

export class Skills extends Library {
  constructor(dataDir) { super('skills', path.join(dataDir, 'skills')); }

  list() {
    return this.folders().flatMap(({ name, folder, builtIn }) => {
      try {
        const skill = parseSkill(fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8'), name);
        return [{ ...skill, name, builtIn }];
      } catch { return []; }
    });
  }

  get(name) { return this.list().find((skill) => skill.name === name); }

  addText(name, description, body) {
    const clean = cleanName(name);
    if (!String(body ?? '').trim()) throw new Error('Write the instructions first.');
    const target = this.target(clean);
    fs.mkdirSync(target, { recursive: true });
    const line = String(description ?? '').replace(/\s+/g, ' ').trim();
    fs.writeFileSync(path.join(target, 'SKILL.md'), `---\nname: ${clean}\ndescription: ${JSON.stringify(line).slice(1, -1).replaceAll('\\"', '"')}\n---\n\n${String(body).trim()}\n`);
    return [clean];
  }

  async addRepo(address) {
    const { repo, clean } = await download(address);
    try {
      const added = [];
      const skipped = [];
      for (const folder of findFolders(repo, 'SKILL.md').slice(0, 200)) {
        const fallback = folder === repo ? repoAddress(address).split('/').at(-1).replace(/\.git$/, '') : path.basename(folder);
        const { name } = parseSkill(fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8'), fallback);
        try {
          const target = this.target(name);
          fs.rmSync(target, { recursive: true, force: true });
          copyFolder(folder, target);
          added.push(name);
        } catch { skipped.push(name || fallback); }
      }
      if (!added.length) throw new Error(skipped.length ? `Nothing new was added. Skipped: ${skipped.join(', ')}.` : 'That repository has no SKILL.md file in it.');
      return added;
    } finally { clean(); }
  }
}

export class Plugins extends Library {
  constructor(dataDir, store) {
    super('plugins', path.join(dataDir, 'plugins'));
    this.store = store;
    this.loaded = new Map();
    this.problems = new Map();
  }

  info({ name, folder, builtIn }) {
    let about = {};
    try { about = JSON.parse(fs.readFileSync(path.join(folder, 'plugin.json'), 'utf8')); } catch { /* shown without details */ }
    return {
      name, builtIn,
      description: String(about.description ?? '').slice(0, 300),
      on: Boolean(this.store.config.plugins[name]),
      problem: this.problems.get(name) ?? '',
      tools: (this.loaded.get(name) ?? []).map((tool) => tool.name),
    };
  }

  list() { return this.folders().map((entry) => this.info(entry)); }

  async load() {
    this.loaded.clear();
    this.problems.clear();
    for (const entry of this.folders()) {
      if (!this.store.config.plugins[entry.name]) continue;
      try {
        const file = path.join(entry.folder, 'index.mjs');
        const module = await import(`${pathToFileURL(file).href}?v=${fs.statSync(file).mtimeMs}`);
        const tools = module.default?.tools;
        if (!Array.isArray(tools) || !tools.length) throw new Error('index.mjs does not export any tools.');
        this.loaded.set(entry.name, tools.map((tool) => {
          if (typeof tool.run !== 'function' || !/^[a-z][a-z0-9_]{1,40}$/.test(tool.name ?? '')) throw new Error('A tool has no run function or a bad name.');
          return { ...tool, plugin: entry.name };
        }));
      } catch (error) {
        this.problems.set(entry.name, error.message);
      }
    }
  }

  tools(taken = new Set()) {
    const names = new Set(taken);
    return [...this.loaded.values()].flat().filter((tool) => !names.has(tool.name) && names.add(tool.name));
  }

  async toggle(name, on) {
    if (!this.folders().some((entry) => entry.name === name)) throw new Error('That plugin is not installed.');
    this.store.config.plugins[name] = Boolean(on);
    this.store.save();
    await this.load();
  }

  // Installed plugins stay off until they are switched on, because a plugin is
  // a program that runs with the same rights as this app.
  async addRepo(address) {
    const { repo, clean } = await download(address);
    try {
      const added = [];
      for (const folder of findFolders(repo, 'plugin.json').filter((dir) => fs.existsSync(path.join(dir, 'index.mjs'))).slice(0, 50)) {
        const about = JSON.parse(fs.readFileSync(path.join(folder, 'plugin.json'), 'utf8'));
        const name = cleanName(about.name || path.basename(folder));
        const target = this.target(name);
        fs.rmSync(target, { recursive: true, force: true });
        copyFolder(folder, target);
        this.store.config.plugins[name] = false;
        added.push(name);
      }
      if (!added.length) throw new Error('That repository has no plugin for this app (a folder with plugin.json and index.mjs). If it holds skills, install it under Skills.');
      this.store.save();
      await this.load();
      return added;
    } finally { clean(); }
  }

  async drop(name) {
    this.remove(name);
    delete this.store.config.plugins[name];
    this.store.save();
    await this.load();
  }
}
