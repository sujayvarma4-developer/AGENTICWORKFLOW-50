# Fifty Agents

Fifty AI agents that work together on your own computer. Give them a goal: a team lead makes a plan, picks agents, they do the work, message each other, and the lead writes the answer.

- **Use what you have.** Your own Claude, ChatGPT or Gemini subscription, a free Groq key, or a mix.
- **Empty agents use Groq.** Each one gets the Groq model whose description fits its job best. You can edit both descriptions.
- **Live nerve cell view.** The square at the top right shows every agent as a nerve cell. A light travels between two cells only when a real message is sent.
- **Auto mode.** Agents run commands and change files without asking. Read [Safety](#safety) first.
- **Skills, plugins and a real terminal** are built in.

## Start

You need [Node.js](https://nodejs.org) 20 or newer, and [Git](https://git-scm.com) to install skills and plugins.

On Windows, double-click `start.cmd`. On any system:

```
npm install
npm start
```

Your browser opens the app. Then open **Connections** and connect one account. One is enough for all fifty agents.

On Linux the terminal needs a one-time build: run `npm rebuild node-pty` (this needs Python and a C++ compiler).

## Connections

| Account | How it connects | What to do |
| --- | --- | --- |
| Claude subscription | Official Claude Code tool | Install it, then press **Sign in** |
| ChatGPT subscription | Official Codex tool | Install it, then press **Sign in** |
| Gemini subscription | Official Antigravity tool (`agy`) | Install it, then press **Sign in** |
| Groq | API key | Paste a key from [console.groq.com](https://console.groq.com/keys) |
| Gemini API (optional) | API key | Paste a key from [aistudio.google.com](https://aistudio.google.com/apikey) |

For subscriptions, this app starts the official, unchanged tool on your computer and gives it a whole task. You sign in inside that tool. The app never sees or stores the sign-in. Use only your own account, and follow each company's terms.

If an agent's subscription is not ready or reaches its limit, the agent continues with your Groq or Gemini key when there is one.

### Free limits are small

When this was written (December 2026), Groq's free plan listed three general chat models, each with about 10 requests a minute and 100 a day. An agent often needs 3 to 10 requests, so a free key is enough for a few small goals a day, not for fifty agents at once. When one model reaches its limit the app moves to the next one, then waits, then tells you. Check [your limits](https://console.groq.com/settings/limits). If your Groq account is on a paid plan, use is charged.

## Skills and plugins

**Skill:** written instructions in a folder with a `SKILL.md` file. Install from GitHub (for example `anthropics/skills`) or write your own in the app. Agents are shown the skills that fit their task, and you can pin skills to an agent.

**Plugin:** code that gives agents a new tool. A plugin is a folder with two files:

```json
{ "name": "dice", "description": "Rolls dice.", "version": "1.0.0" }
```

```js
// index.mjs
export default {
  tools: [{
    name: 'roll_dice',
    description: 'Roll one dice.',
    parameters: { type: 'object', properties: { sides: { type: 'integer' } }, required: ['sides'] },
    run: ({ sides }) => String(1 + Math.floor(Math.random() * sides)),
  }],
};
```

Plugins work for agents on Groq or a Gemini API key. Agents on a subscription use the tools built into Claude, ChatGPT or Gemini. Plugins made for other apps do not work here, but skills inside them can be installed as skills.

## Safety

Auto mode means nobody checks a command before it runs. AI agents make mistakes, and a web page or a skill can try to trick them.

What the app does:

- Refuses commands that format disks, delete outside the work folder, change the registry, users or security settings, turn off the computer, run downloaded scripts unseen, or push and publish code.
- Keeps the file tools inside the work folder, and hides keys and tokens from commands that agents run.
- Uses the auto mode of Claude, Codex and Antigravity for subscription agents, with their own checks.
- Listens only on your own computer, and needs a private link to open.
- Keeps new plugins off until you switch them on.

What it does **not** do: the refused list is a seat belt, not a wall. A command can still do harm in ways the list does not know. Keep the work folder free of anything you cannot lose, keep backups, and use a separate computer or virtual machine for risky work. **Stop all agents** ends everything at once.

Your keys are stored as plain text in `data/config.json` on your computer. Git ignores that folder.

## Settings

The work folder, how many agents a goal may use (6 at first, up to 50), how many run at the same time, and how many steps each may take. Change the port with the `PORT` environment variable.

## Tests

```
npm test
```

The tests use a pretend Groq server and a stand-in for Claude, so they cost nothing.

| Part | Checked how |
| --- | --- |
| Claude subscription | Real run on Windows 11: three agents wrote, tested and checked a small program |
| Groq | Pretend server only |
| ChatGPT and Gemini subscriptions | Written from the official documentation, not run with a real account |
| Gemini API key | Not run |
| macOS and Linux | Not run |

## Files

| Path | What it does |
| --- | --- |
| `agents.json` | The fifty agents |
| `server/engine.mjs` | Plans, runs tasks, passes messages |
| `server/router.mjs` | Picks a model from the descriptions |
| `server/cli.mjs` | Starts Claude Code, Codex and Antigravity |
| `server/api-models.mjs` | Groq and the Gemini API |
| `server/safety.mjs` | What agents may not do |
| `server/extensions.mjs` | Skills and plugins |
| `public/neural.js` | The nerve cell view |

MIT license. Not made or approved by Anthropic, OpenAI, Google or Groq.
