// Draws the agents as nerve cells. Nothing here is decoration on a timer: a
// cell glows only while its agent works, and a light travels only when a real
// message was sent.
const COLORS = { claude: '#ff9a6b', chatgpt: '#8db9ff', gemini: '#e59bff', groq: '#5fd6a4', none: '#7c8986' };
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const TURN = Math.PI * 2;

function randomFrom(text) {
  let seed = 2166136261;
  for (const char of text) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Cells of one team sit near each other, with the leads in the middle.
function place(agents) {
  const teams = [...new Set(agents.map((agent) => agent.team))].filter((team) => team !== 'lead');
  const cells = agents.map((agent) => {
    const random = randomFrom(agent.id);
    const turn = (teams.indexOf(agent.team) / teams.length) * TURN - 1.2;
    const far = agent.team === 'lead' ? 0.04 : 0.3;
    return { id: agent.id, x: 0.5 + Math.cos(turn) * far + (random() - 0.5) * 0.24, y: 0.5 + Math.sin(turn) * far + (random() - 0.5) * 0.24, depth: 0.55 + random() * 0.45 };
  });
  for (let round = 0; round < 260; round++) {
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) {
        const dx = cells[j].x - cells[i].x;
        const dy = cells[j].y - cells[i].y;
        const gap = Math.hypot(dx, dy) || 0.001;
        if (gap >= 0.122) continue;
        const push = (0.122 - gap) / gap / 2.4;
        cells[i].x -= dx * push; cells[i].y -= dy * push;
        cells[j].x += dx * push; cells[j].y += dy * push;
      }
    }
    for (const cell of cells) { cell.x = Math.min(0.94, Math.max(0.06, cell.x)); cell.y = Math.min(0.94, Math.max(0.06, cell.y)); }
  }
  return new Map(cells.map((cell) => [cell.id, cell]));
}

// A wandering line that gets thinner and splits, like a dendrite.
function branch(random, x, y, angle, length, width, level, out) {
  const points = [[x, y]];
  const parts = 6;
  for (let i = 0; i < parts; i++) {
    angle += (random() - 0.5) * 0.62;
    x += Math.cos(angle) * length / parts;
    y += Math.sin(angle) * length / parts;
    points.push([x, y]);
    if (level < 3 && i > 0 && random() < 0.34) {
      const side = random() < 0.5 ? -1 : 1;
      branch(random, x, y, angle + side * (0.45 + random() * 0.6), length * (0.42 + random() * 0.25), width * (1 - i / parts) * 0.75, level + 1, out);
    }
  }
  out.push({ points, width });
}

// The long fibre between two cells. The same pair always gets the same path.
function axon(a, b) {
  if (a.id > b.id) return axon(b, a).reverse();
  const random = randomFrom(`${a.id}|${b.id}`);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.max(0.1, Math.hypot(dx, dy));
  const bend = (random() - 0.5) * 0.5;
  const bend2 = (random() - 0.5) * 0.5;
  const wave = 0.004 + random() * 0.005;
  const phase = random() * 6;
  const points = [];
  for (let i = 0; i <= 44; i++) {
    const t = i / 44;
    const arch = Math.sin(Math.PI * t);
    const side = arch * (bend * (1 - t) + bend2 * t) * 0.75 + (arch * Math.sin(t * 17 + phase) * wave) / length;
    points.push([a.x + dx * t - dy * side, a.y + dy * t + dx * side]);
  }
  return points;
}

export class NeuralView {
  constructor(canvas, { label, onPick, detail = 1 }) {
    this.canvas = canvas;
    this.pen = canvas.getContext('2d');
    this.still = document.createElement('canvas');
    this.detail = detail;
    this.cells = new Map();
    this.info = new Map();
    this.links = new Map();
    this.signals = [];
    this.flash = new Map();
    this.hover = null;
    this.label = label;
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointermove', (event) => this.point(event));
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.showLabel(); this.wake(); });
    canvas.addEventListener('click', (event) => { this.point(event); if (this.hover) onPick?.(this.hover); });
    document.addEventListener('visibilitychange', () => { this.signals = []; this.wake(); });
  }

  setAgents(agents) {
    if (this.cells.size !== agents.length) {
      this.cells = place(agents);
      for (const [id, cell] of this.cells) {
        const random = randomFrom(`${id}shape`);
        cell.size = (id === 'lead' ? 0.017 : 0.0095 + random() * 0.004) * (0.75 + cell.depth * 0.35);
        cell.outline = Array.from({ length: 9 }, () => 0.78 + random() * 0.5);
        cell.branches = [];
        const arms = 4 + Math.floor(random() * 4);
        const first = random() * TURN;
        for (let i = 0; i < arms; i++) branch(random, cell.x, cell.y, first + (i / arms) * TURN + (random() - 0.5) * 0.7, 0.05 + random() * 0.055, cell.size * 0.55, 1, cell.branches);
      }
    }
    for (const agent of agents) this.info.set(agent.id, { name: agent.name, role: agent.role, state: agent.state, color: COLORS[agent.uses?.provider] ?? COLORS.none });
    const look = agents.map((agent) => agent.uses?.provider ?? '').join();
    if (look !== this.look) { this.look = look; this.paintStill(); }
    this.showLabel();
    this.wake();
  }

  setState(id, state) {
    const info = this.info.get(id);
    if (!info) return;
    info.state = state;
    this.showLabel();
    this.wake();
  }

  signal(from, to) {
    const a = this.cells.get(from);
    const b = this.cells.get(to);
    if (!a || !b || a === b) return;
    const color = this.info.get(from).color;
    const key = [from, to].sort().join('|');
    const link = this.links.get(key) ?? { points: axon(a, b), count: 0, color };
    link.count++;
    this.links.set(key, link);
    if (this.canvas.clientWidth && !document.hidden && this.signals.length < 80) {
      // Messages sent at the same moment leave one after another, as in a real cell.
      const start = Math.max(performance.now(), ...this.signals.filter((other) => other.from === from).map((other) => other.start + 130));
      this.signals.push({ from, to, points: axon(a, b), start, time: 650 + Math.hypot(a.x - b.x, a.y - b.y) * 1500, color });
    }
    this.wake();
  }

  clear() { this.links.clear(); this.signals = []; this.flash.clear(); this.wake(); }

  resize() {
    const size = Math.round(this.canvas.clientWidth * Math.min(devicePixelRatio || 1, 2));
    if (!size || size === this.size) return;
    this.size = size;
    for (const canvas of [this.canvas, this.still]) { canvas.width = size; canvas.height = size; }
    this.paintStill();
    this.wake();
  }

  trace(pen, points) {
    const s = this.size;
    pen.beginPath();
    pen.moveTo(points[0][0] * s, points[0][1] * s);
    for (let i = 1; i < points.length - 1; i++) {
      pen.quadraticCurveTo(points[i][0] * s, points[i][1] * s, ((points[i][0] + points[i + 1][0]) / 2) * s, ((points[i][1] + points[i + 1][1]) / 2) * s);
    }
    pen.lineTo(points.at(-1)[0] * s, points.at(-1)[1] * s);
    pen.stroke();
  }

  segment(pen, points, i) {
    const s = this.size;
    pen.beginPath();
    pen.moveTo(points[i][0] * s, points[i][1] * s);
    pen.lineTo(points[i + 1][0] * s, points[i + 1][1] * s);
    pen.stroke();
  }

  body(pen, cell, grow = 1) {
    const s = this.size;
    const count = cell.outline.length;
    const at = (i) => {
      const r = cell.size * cell.outline[i % count] * grow * s;
      const turn = ((i % count) / count) * TURN;
      return [cell.x * s + Math.cos(turn) * r, cell.y * s + Math.sin(turn) * r];
    };
    pen.beginPath();
    for (let i = 0; i <= count; i++) {
      const [x, y] = at(i);
      const [nx, ny] = at(i + 1);
      if (i === 0) pen.moveTo((x + nx) / 2, (y + ny) / 2);
      else pen.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    }
    pen.fill();
  }

  // Everything that does not move is painted once and reused.
  paintStill() {
    if (!this.size || !this.cells.size) return;
    const pen = this.still.getContext('2d');
    const s = this.size;
    pen.globalCompositeOperation = 'source-over';
    pen.filter = 'none';
    pen.globalAlpha = 1;
    pen.fillStyle = '#05090a';
    pen.fillRect(0, 0, s, s);
    const haze = pen.createRadialGradient(s * 0.48, s * 0.46, 0, s * 0.5, s * 0.5, s * 0.62);
    haze.addColorStop(0, '#0f2220');
    haze.addColorStop(1, '#05090a');
    pen.fillStyle = haze;
    pen.fillRect(0, 0, s, s);
    pen.globalCompositeOperation = 'lighter';
    pen.lineCap = 'round';
    for (const [id, cell] of [...this.cells].sort((a, b) => a[1].depth - b[1].depth)) {
      const { color } = this.info.get(id);
      // Cells further back are dimmer and a little out of focus, as under a microscope.
      pen.filter = cell.depth < 0.7 ? `blur(${(0.7 - cell.depth) * s * 0.011}px)` : 'none';
      pen.strokeStyle = color;
      pen.fillStyle = color;
      for (const { points, width } of cell.branches) {
        for (let i = 0; i < points.length - 1; i++) {
          const left = 1 - i / points.length;
          pen.globalAlpha = (0.14 + 0.36 * left) * cell.depth;
          pen.lineWidth = Math.max(0.5, width * left * s);
          this.segment(pen, points, i);
        }
      }
      pen.globalAlpha = 0.72 * cell.depth;
      this.body(pen, cell);
    }
    pen.filter = 'none';
  }

  wake() { if (!this.frame) this.frame = requestAnimationFrame((time) => this.draw(time)); }

  glow(cell, color, strength, reach) {
    const pen = this.pen;
    const x = cell.x * this.size;
    const y = cell.y * this.size;
    const r = cell.size * this.size * reach;
    const light = pen.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, color);
    light.addColorStop(1, `${color}00`);
    pen.globalAlpha = Math.max(0, Math.min(1, strength));
    pen.fillStyle = light;
    pen.fillRect(x - r, y - r, r * 2, r * 2);
  }

  draw(now) {
    this.frame = 0;
    if (!this.size || !this.cells.size) return;
    const pen = this.pen;
    const s = this.size;
    let moving = false;
    pen.globalCompositeOperation = 'source-over';
    pen.globalAlpha = 1;
    pen.drawImage(this.still, 0, 0);
    pen.globalCompositeOperation = 'lighter';
    pen.lineCap = 'round';

    // Fibres that have been used stay visible and get stronger with each message.
    for (const link of this.links.values()) {
      pen.strokeStyle = link.color;
      pen.globalAlpha = Math.min(0.85, 0.45 + link.count * 0.06);
      pen.lineWidth = s * Math.min(0.0085, 0.0038 + link.count * 0.0007);
      this.trace(pen, link.points);
    }

    for (const [id, cell] of this.cells) {
      const info = this.info.get(id);
      if (info.state !== 'working' && info.state !== 'waiting') continue;
      const beat = info.state === 'waiting' ? 0.22 : calm.matches ? 0.5 : 0.42 + 0.18 * Math.sin(now / 420 + cell.x * 40) + 0.08 * Math.sin(now / 130 + cell.y * 60);
      this.glow(cell, info.color, beat, 6);
      pen.globalAlpha = 0.85;
      pen.fillStyle = '#fff';
      this.body(pen, cell, 0.5);
      if (!calm.matches) moving = true;
    }

    this.signals = this.signals.filter((signal) => {
      const t = (now - signal.start) / signal.time;
      if (t >= 1 || calm.matches) { this.flash.set(signal.to, { start: now, color: signal.color }); return false; }
      if (t < 0) return true;
      const head = Math.max(1, Math.round(t * (signal.points.length - 1)));
      const tail = Math.max(0, head - 11);
      for (let i = tail; i < head; i++) {
        const near = (i - tail + 1) / (head - tail);
        pen.strokeStyle = near > 0.75 ? '#ffffff' : signal.color;
        for (const [width, alpha] of [[0.016, 0.16], [0.0055, 0.95]]) {
          pen.globalAlpha = alpha * near * near;
          pen.lineWidth = s * width * (0.5 + near / 2);
          this.segment(pen, signal.points, i);
        }
      }
      if (t < 0.16) this.glow(this.cells.get(signal.from), signal.color, 0.9 - t * 5, 5);
      return true;
    });

    for (const [id, flash] of this.flash) {
      const age = (now - flash.start) / 700;
      if (age >= 1) { this.flash.delete(id); continue; }
      const cell = this.cells.get(id);
      this.glow(cell, flash.color, (1 - age) ** 2, 9);
      // The cell's own branches light up as the signal spreads through it.
      pen.strokeStyle = this.info.get(id).color;
      for (const { points, width } of cell.branches) {
        pen.globalAlpha = Math.min(1, 1 - age) * 0.7;
        pen.lineWidth = Math.max(0.6, width * 0.5 * s);
        this.trace(pen, points);
      }
    }

    pen.globalCompositeOperation = 'source-over';
    if (this.hover) {
      const cell = this.cells.get(this.hover);
      pen.globalAlpha = 1;
      pen.strokeStyle = '#fff';
      pen.lineWidth = s * 0.004;
      pen.beginPath();
      pen.arc(cell.x * s, cell.y * s, cell.size * s * 1.9, 0, TURN);
      pen.stroke();
    }
    if (this.detail > 1) {
      pen.font = `${s * 0.0165}px "Segoe UI", system-ui, sans-serif`;
      pen.textAlign = 'center';
      pen.strokeStyle = '#05090a';
      pen.fillStyle = '#e6efec';
      pen.lineWidth = s * 0.005;
      for (const [id, cell] of this.cells) {
        const info = this.info.get(id);
        pen.globalAlpha = info.state === 'working' || this.hover === id ? 1 : 0.72;
        pen.strokeText(info.name, cell.x * s, cell.y * s + s * 0.038);
        pen.fillText(info.name, cell.x * s, cell.y * s + s * 0.038);
      }
    }
    if (moving || this.signals.length || this.flash.size) this.wake();
  }

  point(event) {
    const box = this.canvas.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    let best = null;
    let near = 0.06;
    for (const [id, cell] of this.cells) {
      const gap = Math.hypot(cell.x - x, cell.y - y);
      if (gap < near) { near = gap; best = id; }
    }
    this.canvas.style.cursor = best ? 'pointer' : '';
    if (best !== this.hover) { this.hover = best; this.showLabel(); this.wake(); }
  }

  showLabel() {
    const info = this.info.get(this.hover);
    if (info) { this.label.textContent = `${info.name}, ${info.role}`; return; }
    const busy = [...this.info.values()].filter((entry) => entry.state === 'working' || entry.state === 'waiting').length;
    this.label.textContent = busy ? `${busy} working` : this.canvas.clientWidth < 200 ? 'Quiet' : 'Quiet. Lights appear when agents talk.';
  }
}
