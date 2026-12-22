// Runs the official Claude Code, Codex (ChatGPT) and Antigravity (Gemini) tools
// with the sign-in the person already made in them. This app never reads or
// stores those sign-ins. Each tool gets a whole task and works in its own auto mode.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { signInEnv } from './safety.mjs';

const WINDOWS = process.platform === 'win32';
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,80}$/;

const plain = (content) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n'));

// read() turns one line of a tool's official JSON output into simple steps:
// { command }, { output }, { answer } or { error }.
export const TOOLS = {
  claude: {
    label: 'Claude',
    command: 'claude',
    status: ['auth', 'status'],
    signIn: 'claude auth login',
    install: 'npm install -g @anthropic-ai/claude-code',
    installPage: 'https://code.claude.com/docs/en/setup',
    run({ prompt, model, textOnly }) {
      const args = ['-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--permission-prompts', 'none'];
      if (textOnly) args.push('--tools', '');
      else args.push('--permission-mode', 'auto');
      if (model) args.push('--model', model);
      return { args, input: prompt };
    },
    read(event) {
      if (event.type === 'result') return [event.is_error ? { error: event.result || event.subtype } : { answer: event.result }];
      const parts = Array.isArray(event.message?.content) ? event.message.content : [];
      return parts.flatMap((part) => {
        if (part.type === 'tool_use') return [{ id: part.id, command: part.input?.command ?? `${part.name} ${part.input?.file_path ?? part.input?.pattern ?? part.input?.url ?? ''}`.trim() }];
        if (part.type === 'tool_result') return [{ id: part.tool_use_id, output: plain(part.content), ok: !part.is_error }];
        return [];
      });
    },
  },
  chatgpt: {
    label: 'ChatGPT',
    command: 'codex',
    script: '@openai/codex/bin/codex.js',
    status: ['login', 'status'],
    signIn: 'codex login',
    install: 'npm install -g @openai/codex',
    installPage: 'https://learn.chatgpt.com/docs/codex/cli',
    run({ prompt, model, textOnly }) {
      const args = ['exec', '--sandbox', textOnly ? 'read-only' : 'workspace-write', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--json'];
      if (model) args.push('--model', model);
      args.push('-');
      return { args, input: prompt };
    },
    read(event) {
      const item = event.item ?? {};
      if (event.type === 'turn.failed') return [{ error: event.error?.message }];
      if (event.type === 'error') return [{ warning: event.message }];
      if (item.type === 'agent_message' && event.type === 'item.completed') return [{ answer: item.text }];
      if (item.type === 'command_execution' && event.type === 'item.started') return [{ id: item.id, command: item.command }];
      if (item.type === 'command_execution' && event.type === 'item.completed') return [{ id: item.id, command: item.command, output: item.aggregated_output ?? '', ok: !item.exit_code }];
      if (item.type === 'file_change' && event.type === 'item.completed') return [{ id: item.id, command: `Edit ${(item.changes ?? []).map((c) => c.path).join(', ')}`, output: '', ok: true }];
      return [];
    },
  },
  gemini: {
    label: 'Gemini',
    command: 'agy',
    status: ['login', '--status'],
    signIn: 'agy login',
    install: '',
    installPage: 'https://antigravity.google/download',
    run({ prompt, model, textOnly }) {
      const args = ['--output-format', 'stream-json', '--disable-slash-commands', '--mode', textOnly ? 'plan' : 'auto', '--sandbox'];
      if (model) args.push('--model', model);
      args.push('-p', prompt);
      return { args, input: '' };
    },
    read(event) {
      if (event.event === 'result') {
        const result = event.result ?? {};
        return [result.status === 'SUCCESS' ? { answer: result.response } : { error: result.error || `status ${result.status}` }];
      }
      const step = event.step_update;
      if (step?.step_type !== 'tool' || step.state !== 'DONE') return [];
      const info = step.tool_info ?? {};
      const command = info.parameters?.CommandLine ?? `${info.name ?? step.tool_name} ${info.parameters?.TargetFile ?? info.parameters?.AbsolutePath ?? ''}`.trim();
      return [{ id: `${step.step_index}`, command, output: info.output ?? info.error?.message ?? '', ok: !info.error }];
    },
  },
};

// Finds a program without going through a shell, so prompts can never be read
// as commands.
export function findProgram(tool, env = process.env) {
  const override = env[`FIFTY_${tool.command.toUpperCase()}_PATH`];
  if (override) return override.endsWith('.mjs') || override.endsWith('.js') ? { file: process.execPath, before: [override] } : { file: override, before: [] };
  const pathValue = env.PATH ?? env.Path ?? '';
  const folders = [...pathValue.split(path.delimiter), path.join(os.homedir(), '.local', 'bin')].filter(Boolean);
  if (WINDOWS && env.APPDATA) folders.push(path.join(env.APPDATA, 'npm'));
  if (WINDOWS && env.LOCALAPPDATA) folders.push(path.join(env.LOCALAPPDATA, 'agy', 'bin'));
  for (const folder of folders) {
    const direct = path.join(folder, WINDOWS ? `${tool.command}.exe` : tool.command);
    if (fs.existsSync(direct)) return { file: direct, before: [] };
    if (WINDOWS && tool.script) {
      const script = path.join(folder, 'node_modules', ...tool.script.split('/'));
      if (fs.existsSync(script)) return { file: process.execPath, before: [script] };
    }
  }
  return null;
}

// Ends a program we started, together with anything it started.
export function endProcess(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (WINDOWS) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
}

export function runProcess(file, args, { cwd, env, input = '', signal, timeout = 120000, onLine, limit = 2_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const child = spawn(file, args, { cwd, env, windowsHide: true, detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let rest = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; endProcess(child); }, timeout);
    const stop = () => endProcess(child);
    signal?.addEventListener('abort', stop, { once: true });
    const clean = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    child.stdout.setEncoding('utf8').on('data', (text) => {
      if (stdout.length < limit) stdout += text;
      if (!onLine) return;
      const lines = (rest + text).split('\n');
      rest = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.setEncoding('utf8').on('data', (text) => { if (stderr.length < limit) stderr += text; });
    child.stdin.on('error', () => { /* the program closed its input early */ });
    child.stdin.end(input);
    child.on('error', (error) => { clean(); reject(error); });
    child.on('close', (code) => {
      clean();
      if (signal?.aborted) return reject(signal.reason);
      if (rest) onLine?.(rest);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

const lastLines = (text) => text.trim().split(/\r?\n/).slice(-4).join(' ').slice(0, 400);

export async function toolStatus(id) {
  const tool = TOOLS[id];
  const program = findProgram(tool);
  if (!program) return { state: 'missing' };
  try {
    const result = await runProcess(program.file, [...program.before, ...tool.status], { env: signInEnv(), timeout: 20000 });
    return { state: result.code === 0 ? 'ready' : 'signed-out' };
  } catch (error) {
    return { state: 'error', detail: error.message };
  }
}

export async function runTool(id, { prompt, model, cwd, signal, textOnly = false, timeout = 15 * 60000, onStep }) {
  const tool = TOOLS[id];
  const program = findProgram(tool);
  if (!program) throw new Error(`${tool.label} is not installed.`);
  if (model && !MODEL_NAME.test(model)) throw new Error('That model name is not valid.');
  const { args, input } = tool.run({ prompt: prompt.slice(0, 24000), model, textOnly });
  let answer = '';
  let problem = '';
  let warning = '';
  const onLine = (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== 'object') return;
    for (const step of tool.read(event)) {
      if (step.answer !== undefined) answer = String(step.answer ?? '');
      else if ('error' in step) problem = String(step.error || 'it could not finish');
      else if ('warning' in step) warning = String(step.warning ?? '');
      else onStep?.(step);
    }
  };
  const result = await runProcess(program.file, [...program.before, ...args], { cwd, env: signInEnv(), input, signal, timeout, onLine });
  if (result.timedOut) throw new Error(`${tool.label} took longer than ${Math.round(timeout / 60000)} minutes and was stopped.`);
  if (problem) throw new Error(`${tool.label}: ${problem.slice(0, 400)}`);
  if (result.code !== 0) throw new Error(`${tool.label} failed: ${warning || lastLines(result.stderr || result.stdout) || `exit code ${result.code}`}`);
  if (!answer.trim()) throw new Error(`${tool.label} finished without an answer.`);
  return answer.trim();
}
