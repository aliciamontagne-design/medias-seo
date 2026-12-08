// Logique des routes API, indépendante de l'hébergeur (Vercel, Node classique…).
// Chaque fonction reçoit des données déjà extraites de la requête et renvoie { status, headers, body }.

import { getConfig } from './config.js';
import { UpstreamError, analyzeImage } from './openrouter.js';
import { ParseError } from './seo.js';
import { createRateLimiter } from './rate-limit.js';

let limiter = null;
let limiterKey = '';

function getLimiter(config) {
  const key = `${config.rateLimit.max}/${config.rateLimit.windowSec}`;
  if (!limiter || limiterKey !== key) {
    limiter = createRateLimiter(config.rateLimit);
    limiterKey = key;
  }
  return limiter;
}

function fail(status, code, message, extraHeaders = {}) {
  return { status, headers: extraHeaders, body: { ok: false, error: { code, message } } };
}

const MAGIC_OK = {
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  webp: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

/** Vérifie que l'image est un data URL jpeg/png/webp dont le contenu correspond au type annoncé. */
export function validateImageDataUrl(value) {
  if (typeof value !== 'string') return false;
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) return false;
  const head = Buffer.from(m[2].slice(0, 32), 'base64');
  return MAGIC_OK[m[1]](head);
}

export function handleHealth(env = process.env) {
  const config = getConfig(env);
  return {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
    body: { ok: true, configured: Boolean(config.apiKey), model: config.models[0] },
  };
}

export async function handleAnalyze({ method, body, ip }, env = process.env) {
  const config = getConfig(env);

  if (method !== 'POST') {
    return fail(405, 'method_not_allowed', 'Méthode non autorisée.', { Allow: 'POST' });
  }
  if (!config.apiKey) {
    return fail(
      503,
      'not_configured',
      "L'analyse IA n'est pas configurée sur ce serveur (clé API manquante).",
    );
  }

  const rate = getLimiter(config).check(ip);
  if (!rate.allowed) {
    return fail(
      429,
      'rate_limited',
      `Trop de demandes en peu de temps. Réessayez dans ${Math.ceil(rate.retryAfterSec / 60) || 1} min.`,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  let payload = body;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return fail(400, 'bad_request', 'Requête invalide (JSON illisible).');
    }
  }
  if (!payload || typeof payload !== 'object') {
    return fail(400, 'bad_request', 'Requête invalide.');
  }

  const context = typeof payload.context === 'string' ? payload.context.trim() : '';
  if (context.length > config.maxContextChars) {
    return fail(
      400,
      'context_too_long',
      `Le contexte est trop long (maximum ${config.maxContextChars} caractères).`,
    );
  }
  if (!validateImageDataUrl(payload.image)) {
    return fail(400, 'invalid_image', 'Image invalide : formats acceptés JPEG, PNG ou WebP.');
  }

  try {
    const { seo, model } = await analyzeImage(config, { context, imageDataUrl: payload.image });
    return { status: 200, headers: { 'Cache-Control': 'no-store' }, body: { ok: true, seo, model } };
  } catch (err) {
    return mapError(err);
  }
}

function mapError(err) {
  if (err instanceof UpstreamError) {
    switch (err.kind) {
      case 'rate_limit':
        return fail(
          429,
          'quota',
          'Le quota gratuit du modèle est atteint ou le modèle est saturé. Réessayez dans quelques minutes.',
          { 'Retry-After': '60' },
        );
      case 'credits':
        return fail(402, 'credits', 'Les crédits OpenRouter sont épuisés pour ce compte.');
      case 'auth':
        return fail(502, 'auth', "La clé API OpenRouter configurée sur le serveur est refusée.");
      case 'not_found':
        return fail(502, 'model_not_found', "Le modèle IA configuré est introuvable ou n'est plus disponible.");
      case 'bad_request':
        return fail(
          422,
          'unprocessable',
          "Le modèle n'a pas pu traiter cette image. Essayez une autre image ou un autre modèle.",
        );
      case 'timeout':
        return fail(504, 'timeout', "Le modèle IA n'a pas répondu à temps. Réessayez.");
      case 'network':
        return fail(502, 'network', 'Impossible de joindre le service IA. Réessayez dans un instant.');
      default:
        return fail(502, 'upstream', 'Le service IA a rencontré une erreur. Réessayez dans un instant.');
    }
  }
  if (err instanceof ParseError) {
    return fail(502, 'bad_response', "Le modèle a renvoyé une réponse inexploitable. Réessayez.");
  }
  console.error('[analyze] erreur inattendue:', err && err.message);
  return fail(500, 'internal', 'Erreur interne du serveur.');
}
