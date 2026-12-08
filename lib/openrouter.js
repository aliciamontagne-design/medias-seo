// Client OpenRouter (API compatible OpenAI "chat completions").
// La clé API n'est lue que côté serveur et n'est jamais renvoyée au navigateur.

import { buildMessages } from './prompt.js';
import { ParseError, extractJson, messageText, normalizeSeo } from './seo.js';

export class UpstreamError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind; // auth | credits | rate_limit | not_found | bad_request | timeout | network | upstream | empty
    this.upstreamStatus = status;
  }
}

function kindFromStatus(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'credits';
  if (status === 404) return 'not_found';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'upstream';
  if (status >= 400) return 'bad_request';
  return 'upstream';
}

async function requestCompletion(config, model, messages) {
  const body = {
    model,
    messages,
    temperature: 0.3,
    max_tokens: config.maxTokens,
  };
  if (!config.reasoning) body.reasoning = { enabled: false };

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${config.apiKey}`,
    'X-Title': config.siteName,
  };
  if (config.siteUrl) headers['HTTP-Referer'] = config.siteUrl;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  let res;
  try {
    res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new UpstreamError('timeout', "Le modèle n'a pas répondu à temps.");
    }
    throw new UpstreamError('network', 'Impossible de joindre OpenRouter.');
  } finally {
    clearTimeout(timer);
  }

  let json = null;
  try {
    json = await res.json();
  } catch {
    /* corps non JSON */
  }

  if (!res.ok) {
    const msg = json?.error?.message || `Erreur OpenRouter (HTTP ${res.status})`;
    throw new UpstreamError(kindFromStatus(res.status), msg, res.status);
  }
  // OpenRouter peut répondre 200 avec un objet "error" (erreur du fournisseur en amont).
  if (json?.error) {
    const code = Number(json.error.code);
    throw new UpstreamError(
      Number.isFinite(code) ? kindFromStatus(code) : 'upstream',
      json.error.message || 'Erreur du fournisseur du modèle',
      Number.isFinite(code) ? code : undefined,
    );
  }
  const text = messageText(json?.choices?.[0]?.message).trim();
  if (!text) throw new UpstreamError('empty', 'Le modèle a renvoyé une réponse vide.');
  return text;
}

/**
 * Analyse une image avec le modèle principal, puis les modèles de secours si nécessaire.
 * @returns {{seo: {description, alt, keywords, filename}, model: string}}
 */
export async function analyzeImage(config, { context, imageDataUrl }) {
  const messages = buildMessages({ context, imageDataUrl });
  let lastError = null;

  for (const model of config.models) {
    // 2 essais par modèle uniquement si la réponse est illisible ou vide (le modèle peut se reprendre).
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const text = await requestCompletion(config, model, messages);
        const seo = normalizeSeo(extractJson(text));
        return { seo, model };
      } catch (err) {
        lastError = err;
        const retrySameModel =
          attempt === 1 && (err instanceof ParseError || (err instanceof UpstreamError && err.kind === 'empty'));
        if (retrySameModel) continue;
        break; // erreur non rattrapable avec ce modèle : on passe au suivant
      }
    }
    // Une clé refusée ou des crédits épuisés ne changeront pas avec un autre modèle.
    if (lastError instanceof UpstreamError && (lastError.kind === 'auth' || lastError.kind === 'credits')) break;
  }

  throw lastError || new UpstreamError('upstream', 'Erreur inconnue');
}
