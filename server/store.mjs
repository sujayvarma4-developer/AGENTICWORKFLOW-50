// Everything the app remembers lives in data/, which git ignores.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.resolve(process.env.FIFTY_DATA_DIR || path.join(APP_DIR, 'data'));

const DEFAULTS = {
  keys: { groq: '', gemini: '' },
  agents: {},
  models: { groq: { list: [], notes: {} }, gemini: { list: [], notes: {} } },
  plugins: { 'web-reader': true },
  settings: { workspace: '', maxAgents: 6, parallel: 3, maxSteps: 12 },
};

function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return structuredClone(fallback); }
  try { return JSON.parse(text); } catch {
    // Keep a damaged file instead of silently overwriting it.
    fs.renameSync(file, `${file}.damaged-${Date.now()}`);
    return structuredClone(fallback);
  }
}

function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}

export class Store {
  constructor(dir = DATA_DIR) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'config.json');
    this.missionsFile = path.join(dir, 'missions.json');
    const saved = readJson(this.file, {});
    this.config = {
      keys: { ...DEFAULTS.keys, ...saved.keys },
      agents: saved.agents ?? {},
      models: {
        groq: { ...structuredClone(DEFAULTS.models.groq), ...saved.models?.groq },
        gemini: { ...structuredClone(DEFAULTS.models.gemini), ...saved.models?.gemini },
      },
      plugins: { ...DEFAULTS.plugins, ...saved.plugins },
      settings: { ...DEFAULTS.settings, ...saved.settings },
    };
    this.baseAgents = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'agents.json'), 'utf8'));
    this.missions = readJson(this.missionsFile, []);
  }

  save() { writeJson(this.file, this.config); }

  agents() {
    return this.baseAgents.map((base) => ({ provider: 'auto', model: '', skills: [], ...base, ...this.config.agents[base.id] }));
  }

  agent(id) { return this.agents().find((agent) => agent.id === id); }

  updateAgent(id, change) {
    this.config.agents[id] = { ...this.config.agents[id], ...change };
    this.save();
  }

  resetAgent(id) {
    delete this.config.agents[id];
    this.save();
  }

  workspace() {
    const folder = this.config.settings.workspace || path.join(this.dir, '..', 'workspace');
    const full = path.resolve(folder);
    fs.mkdirSync(full, { recursive: true });
    return full;
  }

  addMission(mission) {
    this.missions = [mission, ...this.missions.filter((m) => m.id !== mission.id)].slice(0, 30);
    writeJson(this.missionsFile, this.missions);
  }

  // A private pass so other web pages and programs cannot drive the terminal.
  accessToken() {
    const file = path.join(this.dir, 'access-token');
    try {
      const saved = fs.readFileSync(file, 'utf8').trim();
      if (/^[a-f0-9]{48}$/.test(saved)) return saved;
    } catch { /* first run */ }
    const token = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(file, token, { mode: 0o600 });
    return token;
  }
}
