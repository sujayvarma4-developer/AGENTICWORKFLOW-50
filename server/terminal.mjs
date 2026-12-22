// The app's own terminal: one real shell, shared by every open window.
import os from 'node:os';
import { signInEnv } from './safety.mjs';

const WINDOWS = process.platform === 'win32';

export class Terminal {
  constructor(folder) {
    this.folder = folder; // function, so a changed work folder is picked up
    this.windows = new Set();
    this.history = '';
    this.size = { cols: 100, rows: 24 };
  }

  async open() {
    if (this.shell) return;
    if (!this.pty) {
      try { this.pty = await import('node-pty'); } catch (error) {
        this.push(`The terminal could not start: ${error.message}\r\nRun "npm install" in the app folder and start again.\r\n`);
        return;
      }
    }
    if (this.shell) return;
    const [file, args] = WINDOWS ? ['powershell.exe', ['-NoLogo']] : [process.env.SHELL || 'bash', []];
    try {
      this.shell = this.pty.spawn(file, args, { name: 'xterm-256color', ...this.size, cwd: this.folder() || os.homedir(), env: signInEnv() });
    } catch (error) {
      this.push(`The terminal could not start: ${error.message}\r\n`);
      return;
    }
    const shell = this.shell;
    shell.onData((data) => this.push(data));
    shell.onExit(() => {
      if (this.shell !== shell) return;
      this.shell = null;
      this.push('\r\n[Terminal closed. Press any key to open a new one.]\r\n');
    });
  }

  push(data) {
    this.history = (this.history + data).slice(-100000);
    for (const window of this.windows) window.send(JSON.stringify({ out: data }));
  }

  async connect(socket) {
    this.windows.add(socket);
    socket.on('close', () => this.windows.delete(socket));
    socket.on('message', async (raw) => {
      let message;
      try { message = JSON.parse(raw); } catch { return; }
      if (typeof message.in === 'string') {
        if (this.shell) this.shell.write(message.in);
        else await this.open();
      }
      if (Number.isInteger(message.cols) && Number.isInteger(message.rows) && message.cols > 1 && message.rows > 1 && message.cols < 500 && message.rows < 300) {
        this.size = { cols: message.cols, rows: message.rows };
        this.shell?.resize(message.cols, message.rows);
      }
    });
    if (this.history) socket.send(JSON.stringify({ out: this.history }));
    await this.open();
  }

  async type(text) {
    await this.open();
    this.shell?.write(text);
  }

  close() { const shell = this.shell; this.shell = null; try { shell?.kill(); } catch { /* already closed */ } }
}
