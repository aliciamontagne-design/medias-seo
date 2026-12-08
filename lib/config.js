// Configuration centrale, lue depuis les variables d'environnement.
// Pour changer de modèle IA : modifier OPENROUTER_MODEL (aucune modification de code).

export const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl:free';

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function list(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getConfig(env = process.env) {
  const model = (env.OPENROUTER_MODEL || DEFAULT_MODEL).trim();
  return {
    apiKey: (env.OPENROUTER_API_KEY || '').trim(),
    baseUrl: (env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
    // Modèle principal puis modèles de secours (essayés dans l'ordre si le premier est saturé ou en erreur).
    models: [model, ...list(env.OPENROUTER_FALLBACK_MODELS).filter((m) => m !== model)],
    // Le modèle par défaut raisonne par défaut : on désactive le raisonnement pour obtenir
    // directement le JSON et limiter la latence. Mettre OPENROUTER_REASONING=on pour le réactiver.
    reasoning: String(env.OPENROUTER_REASONING || 'off').toLowerCase() === 'on',
    maxTokens: int(env.OPENROUTER_MAX_TOKENS, 2500),
    timeoutMs: int(env.OPENROUTER_TIMEOUT_MS, 50000),
    siteUrl: env.APP_URL || '',
    siteName: env.APP_NAME || 'Studio SEO Images',
    rateLimit: {
      max: int(env.RATE_LIMIT_MAX, 40),
      windowSec: int(env.RATE_LIMIT_WINDOW_SEC, 600),
    },
    maxBodyBytes: int(env.MAX_BODY_BYTES, 4 * 1024 * 1024),
    maxContextChars: 2000,
  };
}
