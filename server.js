// Serveur Node sans dépendance : sert le site (dossier public/) et les routes /api/*.
// Utilisé en local (npm run dev) et sur tout hébergeur Node (npm start).
// Sur Vercel, ce fichier n'est pas utilisé : ce sont les fonctions du dossier api/ qui répondent.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig } from './lib/config.js';
import { handleAnalyze, handleHealth } from './lib/handler.js';
import { clientIp } from './lib/rate-limit.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');

// Chargement minimal d'un fichier .env (sans écraser les variables déjà définies).
function loadDotEnv() {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
loadDotEnv();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, out) {
  send(res, out.status, { 'Content-Type': 'application/json; charset=utf-8', ...(out.headers || {}) }, JSON.stringify(out.body));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return; // on jette la suite du corps sans le stocker
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(Object.assign(new Error('too large'), { code: 'TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(publicDir, rel));
  if (file !== publicDir && !file.startsWith(publicDir + path.sep)) {
    return send(res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Interdit');
  }
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) throw new Error('not a file');
    const ext = path.extname(file).toLowerCase();
    send(res, 200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' }, await fs.promises.readFile(file));
  } catch {
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Page introuvable');
  }
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const ip = clientIp(req.headers, req.socket.remoteAddress);

      if (url.pathname === '/api/health') {
        return sendJson(res, handleHealth());
      }
      if (url.pathname === '/api/analyze') {
        let body = '';
        if (req.method === 'POST') {
          try {
            body = await readBody(req, getConfig().maxBodyBytes);
          } catch (err) {
            if (err.code === 'TOO_LARGE') {
              return sendJson(res, {
                status: 413,
                body: { ok: false, error: { code: 'too_large', message: 'Image trop volumineuse pour être analysée.' } },
              });
            }
            throw err;
          }
        }
        return sendJson(res, await handleAnalyze({ method: req.method, body, ip }));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, { Allow: 'GET, HEAD' }, 'Méthode non autorisée');
      }
      return await serveStatic(req, res, url.pathname);
    } catch (err) {
      console.error('[server]', err && err.message);
      if (!res.headersSent) send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Erreur interne');
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number.parseInt(process.env.PORT, 10) || 3000;
  const config = getConfig();
  createServer().listen(port, () => {
    console.log(`Studio SEO Images → http://localhost:${port}`);
    console.log(`Modèle IA : ${config.models.join(' → ')}`);
    if (!config.apiKey) console.warn('⚠  OPENROUTER_API_KEY absente : l’analyse IA est désactivée (voir README).');
  });
}
