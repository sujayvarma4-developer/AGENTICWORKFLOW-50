// Limits that stay on in auto mode. Agents never ask permission, so a small set
// of commands that can wreck a computer is refused outright.
// This is a seat belt, not a sandbox: see "Safety" in README.md.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const BLOCKED = [
  [/\b(mkfs(\.\w+)?|diskpart|format-volume|clear-disk|initialize-disk)\b/i, 'erases or formats a disk'],
  [/(^|[\s;&|])format(\.com)?\s+[a-z]:/i, 'formats a drive'],
  [/\bdd\b[^\n]*\bof=\/dev\//i, 'writes straight to a disk'],
  [/\b(shutdown|stop-computer|restart-computer|poweroff|reboot)\b/i, 'turns the computer off'],
  [/\b(vssadmin|wbadmin)\b[^\n]*\bdelete\b/i, 'deletes backups'],
  [/\b(bcdedit|bootrec)\b/i, 'changes how the computer starts'],
  [/\breg(\.exe)?\s+(delete|add|import)\b/i, 'changes the Windows registry'],
  [/\b(hklm|hkcu|hkey_\w+):?[\\/]/i, 'touches the Windows registry'],
  [/\b(set-mppreference|add-mppreference|set-executionpolicy|netsh\s+advfirewall|set-netfirewall\w*)\b/i, 'weakens security settings'],
  [/\b(net\s+user|net\s+localgroup|new-localuser|add-localgroupmember|useradd|usermod|passwd)\b/i, 'changes user accounts'],
  [/\b(schtasks|register-scheduledtask|crontab|new-service|sc(\.exe)?\s+create)\b/i, 'installs something that keeps running'],
  [/\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(sudo\s+)?(sh|bash|zsh|python\d?|node|iex|invoke-expression)\b/i, 'runs a downloaded script unseen'],
  [/\b(iex|invoke-expression)\b[^\n]*\b(iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring)\b/i, 'runs a downloaded script unseen'],
  [/\b(sudo|runas|start-process[^\n]*-verb\s+runas)\b/i, 'asks for administrator rights'],
  [/-e(nc|ncodedcommand)?\s+[a-z0-9+/=]{24,}/i, 'hides what it runs'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'is a fork bomb'],
  [/\bgit\b[^\n]*\bpush\b/i, 'uploads code; push it yourself from the terminal'],
  [/\b(npm|yarn|pnpm)\s+publish\b|\btwine\s+upload\b/i, 'publishes a package'],
  [/[\\/]\.(ssh|aws|gnupg|claude|codex|gemini)\b|\bcredentials?\.json\b|\bcmdkey\b|git\s+credential/i, 'reads sign-in details'],
];

const DELETE_WORD = /(^|[\s;&|({])(rm|rmdir|rd|del|erase|remove-item|ri)\b/i;
const OUTSIDE = /(\.\.([\\/]|\s|$|["'])|(^|[\s"'=])(~|\/|[a-z]:[\\/]?)|\$home|\$env:|%\w+%|\$\{?home)/i;

export function checkCommand(command) {
  const text = String(command ?? '').trim();
  if (!text) return { ok: false, reason: 'is empty' };
  if (text.length > 8000) return { ok: false, reason: 'is too long' };
  for (const [pattern, reason] of BLOCKED) if (pattern.test(text)) return { ok: false, reason };
  for (const part of text.split(/[;\n]|&&|\|\|/)) {
    if (!DELETE_WORD.test(part)) continue;
    const args = part.replace(DELETE_WORD, ' ').replace(/\s\/[a-z]\b/gi, ' ');
    if (OUTSIDE.test(args)) return { ok: false, reason: 'deletes something outside the work folder' };
  }
  return { ok: true };
}

// Agent commands never see keys or tokens from the environment.
export function commandEnv(source = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    if (/key|token|secret|passw|credential|auth/i.test(name)) continue;
    if (/^(claude|anthropic|openai|codex|gemini|groq)/i.test(name)) continue;
    env[name] = value;
  }
  return env;
}

// Official tools must use the person's own saved sign-in, so API keys and the
// markers of an outer Claude Code session are removed.
export function signInEnv(source = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(source)) {
    if (/^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT|OPENAI_API_KEY$|CODEX_API_KEY$|GEMINI_API_KEY$|GOOGLE_API_KEY$|GROQ_)/i.test(name)) continue;
    env[name] = value;
  }
  return env;
}

function realOrNearest(target) {
  let current = target;
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(current), ...rest); } catch { /* go up */ }
    const up = path.dirname(current);
    if (up === current) return target;
    rest.unshift(path.basename(current));
    current = up;
  }
}

// Resolves a path and refuses anything outside root, including through links.
export function insideRoot(root, relative) {
  const base = fs.realpathSync(root);
  const full = realOrNearest(path.resolve(base, String(relative ?? '.')));
  const diff = path.relative(base, full);
  if (diff === '..' || diff.startsWith('..' + path.sep) || path.isAbsolute(diff)) {
    throw new Error('That path is outside the work folder.');
  }
  return full;
}

export function checkWorkspace(folder) {
  const full = path.resolve(folder);
  const home = path.resolve(os.homedir());
  if (full === path.parse(full).root) throw new Error('Pick a project folder, not a whole drive.');
  if (home === full || home.startsWith(full + path.sep)) throw new Error('Pick a project folder, not your home folder.');
  if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) throw new Error('That folder does not exist.');
  return full;
}
