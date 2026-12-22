// What Groq and Gemini API agents can do. Nothing here asks for permission:
// a request is either carried out or refused by safety.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { checkCommand, commandEnv, insideRoot } from './safety.mjs';
import { runProcess } from './cli.mjs';

const WINDOWS = process.platform === 'win32';
export const SHELL_NAME = WINDOWS ? 'Windows PowerShell 5.1' : 'bash';

const text = (description) => ({ type: 'string', description });
const tool = (name, description, properties = {}, required = Object.keys(properties)) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

export const BUILT_IN = [
  tool('run_command', `Run a ${SHELL_NAME} command in the work folder. It must finish on its own and cannot ask questions.`, { command: text('The command') }),
  tool('list_files', 'List files in the work folder.', { path: text('Folder, "." for all') }),
  tool('read_file', 'Read a text file.', { path: text('File path'), start: { type: 'integer', description: 'First line, default 1' } }, ['path']),
  tool('write_file', 'Create or replace a file. Keep content under 6000 characters; use append_file for the rest.', { path: text('File path'), content: text('Full text') }),
  tool('append_file', 'Add text to the end of a file.', { path: text('File path'), content: text('Text to add') }),
  tool('ask_agent', 'Ask another agent a question and get the answer.', { agent: text('Agent id'), question: text('Question') }),
  tool('tell_agent', 'Send another agent useful information. No answer comes back.', { agent: text('Agent id'), message: text('Message') }),
  tool('use_skill', 'Open a skill to get its full instructions.', { name: text('Skill name') }),
];

const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);

export function listFiles(root, folder = '.') {
  const start = insideRoot(root, folder);
  const found = [];
  const walk = (dir, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (found.length >= 200) return;
      if (SKIP.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const name = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) { found.push(name + '/'); if (depth < 4) walk(full, depth + 1); }
      else found.push(name);
    }
  };
  walk(start, 0);
  return found.length ? found.join('\n') + (found.length >= 200 ? '\n(more files not shown)' : '') : '(empty folder)';
}

export function readFile(root, file, start = 1) {
  const full = insideRoot(root, file);
  if (fs.statSync(full).size > 2_000_000) throw new Error('That file is too big to read.');
  const data = fs.readFileSync(full);
  if (data.includes(0)) throw new Error('That is not a text file.');
  const lines = data.toString('utf8').split('\n');
  const from = Math.max(1, Number(start) || 1);
  let out = '';
  let line = from;
  while (line <= lines.length && out.length + lines[line - 1].length < 6000) out += lines[line++ - 1] + '\n';
  if (line === from && line <= lines.length) { out = lines[line - 1].slice(0, 6000); line++; }
  return line <= lines.length ? `${out}(continues at line ${line} of ${lines.length})` : out;
}

export function writeFile(root, file, content, append = false) {
  const full = insideRoot(root, file);
  if (full === fs.realpathSync(root)) throw new Error('Give a file name.');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs[append ? 'appendFileSync' : 'writeFileSync'](full, String(content ?? ''));
  return `Saved ${file} (${fs.statSync(full).size} bytes).`;
}

export async function runCommand(root, command, signal, timeout = 120000) {
  const check = checkCommand(command);
  if (!check.ok) return { code: null, blocked: true, output: `Refused: this command ${check.reason}. Find another way.` };
  let result;
  if (WINDOWS) {
    const script = `$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n$global:LASTEXITCODE=0\n${command}\n$fine=$?\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nif (-not $fine) { exit 1 }`;
    result = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { cwd: root, env: commandEnv(), signal, timeout, limit: 200000 });
  } else {
    result = await runProcess('bash', ['-c', command], { cwd: root, env: commandEnv(), signal, timeout, limit: 200000 });
  }
  let output = (result.stdout + (result.stderr ? `\n${result.stderr}` : '')).trim();
  if (result.timedOut) output += `\n(Stopped after ${timeout / 1000} seconds.)`;
  return { code: result.timedOut ? null : result.code, blocked: false, output };
}

export const shorten = (value, max) => {
  const all = String(value);
  if (all.length <= max) return all;
  const head = Math.floor(max * 0.35);
  return `${all.slice(0, head)}\n… ${all.length - max} characters left out …\n${all.slice(-(max - head))}`;
};
