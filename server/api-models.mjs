// Groq and the Gemini API: list models, send chats, respect free limits.
import { isChatModel } from './router.mjs';

const BASES = {
  groq: () => process.env.FIFTY_GROQ_URL || 'https://api.groq.com/openai/v1',
  gemini: () => process.env.FIFTY_GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
};
export const API_NAMES = { groq: 'Groq', gemini: 'Gemini API' };

export class ApiError extends Error {
  constructor(kind, message, retryAfter = 0) {
    super(message);
    this.kind = kind; // 'key' | 'limit' | 'size' | 'model' | 'tool' | 'other'
    this.retryAfter = retryAfter;
  }
}

async function readError(response, provider) {
  let detail = '';
  try {
    const body = await response.json();
    const error = Array.isArray(body) ? body[0]?.error : body.error;
    detail = error?.message ?? '';
    if (error?.code === 'tool_use_failed') return new ApiError('tool', detail);
  } catch { /* not JSON */ }
  const name = API_NAMES[provider];
  detail = detail.slice(0, 300);
  const badKey = response.status === 401 || (response.status === 400 && /api key/i.test(detail));
  if (badKey) return new ApiError('key', `${name} did not accept the key. Check it in Connections.`);
  if (response.status === 413 || /context.length|too large/i.test(detail)) return new ApiError('size', `${name}: the request was too long. ${detail}`);
  if (response.status === 429) return new ApiError('limit', `${name} limit reached. ${detail}`, Number(response.headers.get('retry-after')) || 20);
  if (response.status === 403 || response.status === 404) return new ApiError('model', `${name}: this model is not available to you. ${detail}`);
  if (response.status >= 500) return new ApiError('limit', `${name} is having trouble (${response.status}).`, 5);
  return new ApiError('other', `${name} returned an error (${response.status}). ${detail}`);
}

export async function listModels(provider, key, signal = AbortSignal.timeout(15000)) {
  let response;
  try {
    response = await fetch(`${BASES[provider]()}/models`, { headers: { authorization: `Bearer ${key}` }, signal });
  } catch (error) {
    throw new ApiError('other', `Could not reach ${API_NAMES[provider]}. Check your internet connection. (${error.message})`);
  }
  if (!response.ok) throw await readError(response, provider);
  const body = await response.json();
  return (body.data ?? [])
    .filter((model) => model.active !== false)
    .map((model) => model.id.replace(/^models\//, ''))
    .filter(isChatModel)
    .sort();
}

const seconds = (text) => {
  const match = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?(?:([\d.]+)ms)?$/.exec(text ?? '');
  return match ? (+match[1] || 0) * 3600 + (+match[2] || 0) * 60 + (+match[3] || 0) + (+match[4] || 0) / 1000 : 0;
};

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export class ApiModels {
  constructor() {
    this.restUntil = new Map(); // "groq:model" -> time it can be used again
    this.gone = new Set();
  }

  forget(provider) {
    for (const name of [...this.gone]) if (name.startsWith(provider + ':')) this.gone.delete(name);
    for (const name of [...this.restUntil.keys()]) if (name.startsWith(provider + ':')) this.restUntil.delete(name);
  }

  // Tries models in order. When one hits its free limit the next one is used;
  // when all are resting, waits for the first to come back.
  async chat({ provider, key, models, messages, tools, maxTokens = 2200, signal, onWait, maxWait = 90 }) {
    let waited = 0;
    let lastError;
    for (let attempt = 0; attempt < 24; attempt++) {
      signal?.throwIfAborted();
      const usable = models.filter((model) => !this.gone.has(`${provider}:${model}`));
      if (!usable.length) throw lastError ?? new ApiError('model', `No ${API_NAMES[provider]} model is available to this key.`);
      const now = Date.now();
      const ready = usable.find((model) => (this.restUntil.get(`${provider}:${model}`) ?? 0) <= now);
      if (!ready) {
        const next = Math.min(...usable.map((model) => this.restUntil.get(`${provider}:${model}`)));
        const wait = Math.max(0.25, (next - now) / 1000);
        if (waited + wait > maxWait) {
          throw new ApiError('limit', `The free ${API_NAMES[provider]} limit is used up for now. Try again in ${formatWait(wait)}, or connect another account.`);
        }
        onWait?.(Math.ceil(wait));
        waited += wait;
        await sleep(wait * 1000, signal);
        continue;
      }
      try {
        return await this.send({ provider, key, model: ready, messages, tools, maxTokens, signal });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        lastError = error;
        if (error.kind === 'limit') this.restUntil.set(`${provider}:${ready}`, Date.now() + error.retryAfter * 1000);
        else if (error.kind === 'model') this.gone.add(`${provider}:${ready}`);
        else throw error;
      }
    }
    throw lastError;
  }

  async send({ provider, key, model, messages, tools, maxTokens, signal }) {
    const body = { model, messages, max_completion_tokens: maxTokens };
    if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
    if (/gpt-oss/.test(model)) body.reasoning_effort = 'low';
    const timeout = AbortSignal.timeout(120000);
    let response;
    try {
      response = await fetch(`${BASES[provider]()}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw new ApiError('limit', `Could not reach ${API_NAMES[provider]}: ${error.message}`, 4);
    }
    if (!response.ok) throw await readError(response, provider);
    const left = Number(response.headers.get('x-ratelimit-remaining-tokens') ?? Infinity);
    if (left < maxTokens) {
      const rest = Math.min(60, seconds(response.headers.get('x-ratelimit-reset-tokens')));
      this.restUntil.set(`${provider}:${model}`, Date.now() + rest * 1000);
    }
    const data = await response.json();
    const choice = data.choices?.[0];
    if (!choice?.message) throw new ApiError('other', `${API_NAMES[provider]} sent an empty reply.`);
    return { model, message: choice.message, cutOff: choice.finish_reason === 'length', tokens: data.usage?.total_tokens ?? 0 };
  }
}

export const formatWait = (s) => (s < 90 ? `${Math.ceil(s)} seconds` : s < 5400 ? `${Math.ceil(s / 60)} minutes` : `${Math.ceil(s / 3600)} hours`);
