// Picks a model for every agent that was left empty, by comparing what the
// agent does with what each model's description says it is good at.

const TOPICS = {
  code: ['code', 'coding', 'program', 'software', 'developer', 'engineer', 'api', 'backend', 'frontend', 'bug', 'debug', 'script', 'database', 'sql', 'deploy', 'test', 'refactor', 'android', 'ios'],
  reasoning: ['reason', 'plan', 'math', 'logic', 'architect', 'strateg', 'research', 'secur', 'threat', 'decision', 'complex', 'analy', 'investigat', 'review', 'hard', 'deep'],
  fast: ['fast', 'quick', 'simple', 'short', 'summar', 'small', 'routine', 'light', 'format', 'list', 'sort', 'label', 'tidy', 'checklist'],
  writing: ['writ', 'copy', 'content', 'edit', 'story', 'blog', 'email', 'document', 'tutorial', 'marketing', 'social', 'headline'],
  language: ['language', 'translat', 'multilingual', 'locali', 'hindi', 'telugu', 'tamil', 'chinese', 'spanish', 'arabic'],
  data: ['data', 'statistic', 'chart', 'spreadsheet', 'metric', 'csv', 'forecast', 'experiment'],
};

export const DEFAULT_MODEL_NOTES = {
  'openai/gpt-oss-120b': 'Largest open model. Deep reasoning, planning, complex code, architecture, security and research.',
  'openai/gpt-oss-20b': 'Fast and light. Quick summaries, short writing, lists, formatting, checklists and routine edits.',
  'qwen/qwen3.8-27b': 'Good at coding, data analysis, translation and many languages.',
  'llama-3.3-70b-versatile': 'General purpose. Writing, content, documents and everyday questions.',
  'llama-3.1-8b-instant': 'Very fast and small. Simple routine tasks, labels and short lists.',
};

const NOT_CHAT = /whisper|tts|orpheus|guard|safeguard|embed|imagen|image|veo|live|audio|aqa|robotics|computer-use|lyria/i;
export const isChatModel = (id) => !NOT_CHAT.test(id);

const words = (text) => String(text).toLowerCase().match(/[a-z0-9]+/g) ?? [];

export function topicsOf(text) {
  const counts = {};
  for (const word of words(text)) {
    for (const [topic, stems] of Object.entries(TOPICS)) {
      if (stems.some((stem) => (stem.length <= 3 ? word === stem : word.startsWith(stem)))) counts[topic] = (counts[topic] ?? 0) + 1;
    }
  }
  return counts;
}

const COMMON = new Set('and the for with that from this into good very are any all use uses can has have its your you model agent'.split(' '));

export function scoreModel(agentText, modelNote) {
  const wants = topicsOf(agentText);
  const offers = topicsOf(modelNote);
  const matched = [];
  let score = 0;
  for (const topic of Object.keys(wants)) {
    if (!offers[topic]) continue;
    score += Math.min(wants[topic], 3) * (1 + 0.2 * Math.min(offers[topic] - 1, 2));
    matched.push(topic);
  }
  const noteWords = new Set(words(modelNote).filter((w) => w.length > 2 && !COMMON.has(w)));
  for (const word of new Set(words(agentText))) if (noteWords.has(word)) score += 0.5;
  return { score, matched };
}

function hash(text) {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return value >>> 0;
}

// Best match first. Equal matches are spread out by agent id, so agents end up
// on different models and one free limit is not used up by everybody.
export function rankModels(agent, models) {
  const text = `${agent.role} ${agent.description}`;
  return models
    .map((model) => ({ id: model.id, ...scoreModel(text, model.note || model.id) }))
    .sort((a, b) => b.score - a.score || hash(agent.id + a.id) - hash(agent.id + b.id));
}

// Which skills are worth showing an agent for this task.
export function rankByWords(query, items, limit) {
  const wanted = new Set(words(query).filter((w) => w.length > 3 && !COMMON.has(w)));
  return items
    .map((item) => ({ item, hits: [...new Set(words(`${item.name} ${item.description}`))].filter((w) => wanted.has(w)).length }))
    .filter((entry) => entry.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map((entry) => entry.item);
}
