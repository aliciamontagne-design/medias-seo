// Tests du backend avec un FAUX serveur OpenRouter (aucune clé réelle, aucun appel réseau externe).
// Lancer : npm test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.js';
import { slugify, extractJson, normalizeSeo } from '../lib/seo.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'sk-or-test-SECRET-1234567890';

// --- images minimales (seuls les octets magiques sont contrôlés côté serveur)
const jpegUrl = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]).toString('base64');
const pngUrl = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');
const webpUrl = 'data:image/webp;base64,' + Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 0, 0, 0]), Buffer.from('WEBPVP8 ')]).toString('base64');

let mock; // faux OpenRouter
let mockUrl;
let app;
let appUrl;
let received = []; // requêtes reçues par le faux OpenRouter
let mockBehavior; // (req body, headers, callIndex) => { status, json }

function okCompletion(content) {
  return { status: 200, json: { choices: [{ message: { role: 'assistant', content } }] } };
}
const goodJson = JSON.stringify({
  description: 'Une orthodontiste ajuste un appareil dentaire sur une jeune patiente dans un cabinet lumineux.',
  alt: 'Orthodontiste ajustant un appareil dentaire sur une jeune patiente',
  keywords: ['orthodontiste', 'appareil dentaire', 'soin orthodontique enfant', 'cabinet orthodontie', 'ajustement appareil'],
  filename: 'Orthodontiste-ajustant-appareil-dentaire-enfant.JPG',
});

before(async () => {
  mock = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const body = data ? JSON.parse(data) : {};
      received.push({ url: req.url, headers: req.headers, body });
      const out = mockBehavior(body, req.headers, received.length - 1);
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  mockUrl = `http://127.0.0.1:${mock.address().port}/api/v1`;

  app = createServer();
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appUrl = `http://127.0.0.1:${app.address().port}`;
});

after(() => {
  mock.close();
  app.close();
});

beforeEach(() => {
  received = [];
  mockBehavior = () => okCompletion(goodJson);
  process.env.OPENROUTER_API_KEY = SECRET;
  process.env.OPENROUTER_BASE_URL = mockUrl;
  process.env.OPENROUTER_MODEL = 'nvidia/nemotron-3.5-super-vl:free';
  delete process.env.OPENROUTER_FALLBACK_MODELS;
  delete process.env.OPENROUTER_REASONING;
  process.env.RATE_LIMIT_MAX = '1000';
  process.env.RATE_LIMIT_WINDOW_SEC = '600';
});

async function post(body, opts = {}) {
  const res = await fetch(`${appUrl}/api/analyze`, {
    method: opts.method || 'POST',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.raw !== undefined ? opts.raw : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, json: await res.json() };
}

test('health : indique la configuration sans révéler la clé', async () => {
  const res = await fetch(`${appUrl}/api/health`);
  const text = await res.text();
  const json = JSON.parse(text);
  assert.equal(json.configured, true);
  assert.equal(json.model, 'nvidia/nemotron-3.5-super-vl:free');
  assert.ok(!text.includes(SECRET));
});

test('analyse OK : requête OpenRouter correcte + résultat normalisé', async () => {
  const context = "Cabinet d'orthodontie en Guadeloupe";
  const r = await post({ context, image: jpegUrl });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.seo.filename, 'orthodontiste-ajustant-appareil-dentaire-enfant'); // minuscules, sans extension
  assert.equal(r.json.seo.keywords.length, 5);
  assert.ok(r.json.seo.alt.length > 10);

  assert.equal(received.length, 1);
  const req = received[0];
  assert.equal(req.url, '/api/v1/chat/completions');
  assert.equal(req.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(req.body.model, 'nvidia/nemotron-3.5-super-vl:free');
  assert.deepEqual(req.body.reasoning, { enabled: false });
  const [sys, user] = req.body.messages;
  assert.equal(sys.role, 'system');
  assert.match(sys.content, /spécialiste du référencement naturel/);
  const text = user.content.find((p) => p.type === 'text').text;
  assert.ok(text.includes(context), 'le contexte doit être transmis au modèle');
  const img = user.content.find((p) => p.type === 'image_url');
  assert.equal(img.image_url.url, jpegUrl, "l'image doit être transmise au modèle");
});

test('la réponse au navigateur ne contient jamais la clé API', async () => {
  const r = await post({ context: '', image: pngUrl });
  assert.ok(!JSON.stringify(r.json).includes(SECRET));
  for (const [, v] of r.headers) assert.ok(!v.includes(SECRET));
});

test('formats acceptés : png et webp', async () => {
  assert.equal((await post({ context: 'x', image: pngUrl })).status, 200);
  assert.equal((await post({ context: 'x', image: webpUrl })).status, 200);
});

test('contexte vide : le modèle est prévenu', async () => {
  await post({ context: '   ', image: jpegUrl });
  const text = received[0].body.messages[1].content[0].text;
  assert.match(text, /aucun contexte/i);
});

test('JSON entouré de ```json et de texte : toléré', async () => {
  mockBehavior = () => okCompletion('Voici le résultat :\n```json\n' + goodJson + '\n```');
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 200);
});

test('mots-clés renvoyés en chaîne : convertis en liste, dédoublonnés, limités à 10', async () => {
  const many = Array.from({ length: 14 }, (_, i) => `mot ${i}`).join(', ') + ', Mot 1';
  mockBehavior = () =>
    okCompletion(JSON.stringify({ description: 'Desc', alt: 'Alt', keywords: many, filename: 'Été à Paris.png' }));
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.json.seo.keywords.length, 10);
  assert.equal(r.json.seo.filename, 'ete-a-paris');
});

test('réponse illisible : 2 essais puis erreur 502 propre', async () => {
  mockBehavior = () => okCompletion('Désolé, je ne peux pas.');
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 502);
  assert.equal(r.json.error.code, 'bad_response');
  assert.equal(received.length, 2);
});

test('réponse illisible puis correcte : le 2e essai réussit', async () => {
  mockBehavior = (b, h, i) => okCompletion(i === 0 ? 'pas du json' : goodJson);
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 200);
  assert.equal(received.length, 2);
});

test('quota gratuit atteint (429 amont) : message clair + Retry-After', async () => {
  mockBehavior = () => ({ status: 429, json: { error: { message: 'rate limited', code: 429 } } });
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 429);
  assert.equal(r.json.error.code, 'quota');
  assert.match(r.json.error.message, /quota/i);
  assert.ok(r.headers.get('retry-after'));
});

test('erreur du fournisseur renvoyée avec HTTP 200 + objet error : traitée comme erreur', async () => {
  mockBehavior = () => ({ status: 200, json: { error: { message: 'Provider returned error', code: 429 } } });
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 429);
});

test('modèle de secours utilisé si le principal est saturé', async () => {
  process.env.OPENROUTER_FALLBACK_MODELS = 'autre/modele-vision:free';
  mockBehavior = (b) =>
    b.model === 'nvidia/nemotron-3.5-super-vl:free'
      ? { status: 429, json: { error: { message: 'busy', code: 429 } } }
      : okCompletion(goodJson);
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 200);
  assert.equal(r.json.model, 'autre/modele-vision:free');
  assert.deepEqual(received.map((x) => x.body.model), ['nvidia/nemotron-3.5-super-vl:free', 'autre/modele-vision:free']);
});

test('changer de modèle = changer une variable', async () => {
  process.env.OPENROUTER_MODEL = 'qwen/exemple-vl';
  await post({ context: '', image: jpegUrl });
  assert.equal(received[0].body.model, 'qwen/exemple-vl');
});

test('clé refusée (401) : pas de bascule inutile sur un autre modèle', async () => {
  process.env.OPENROUTER_FALLBACK_MODELS = 'autre/modele:free';
  mockBehavior = () => ({ status: 401, json: { error: { message: 'No auth credentials found' } } });
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 502);
  assert.equal(r.json.error.code, 'auth');
  assert.equal(received.length, 1);
});

test('crédits épuisés (402)', async () => {
  mockBehavior = () => ({ status: 402, json: { error: { message: 'insufficient credits' } } });
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 402);
  assert.equal(r.json.error.code, 'credits');
});

test('erreur 500 du fournisseur : 502 propre', async () => {
  mockBehavior = () => ({ status: 500, json: { error: { message: 'boom' } } });
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 502);
});

test('délai dépassé : 504', async () => {
  process.env.OPENROUTER_TIMEOUT_MS = '150';
  const slow = http.createServer(() => {}); // ne répond jamais
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${slow.address().port}/api/v1`;
  const r = await post({ context: '', image: jpegUrl });
  slow.closeAllConnections();
  slow.close();
  delete process.env.OPENROUTER_TIMEOUT_MS;
  assert.equal(r.status, 504);
  assert.equal(r.json.error.code, 'timeout');
});

test('clé absente : 503 explicite, aucun appel sortant', async () => {
  delete process.env.OPENROUTER_API_KEY;
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.status, 503);
  assert.equal(r.json.error.code, 'not_configured');
  assert.equal(received.length, 0);
  const health = await (await fetch(`${appUrl}/api/health`)).json();
  assert.equal(health.configured, false);
});

test('validation : image invalide, mauvais type, octets magiques incohérents', async () => {
  assert.equal((await post({ context: '', image: 'pas une image' })).status, 400);
  assert.equal((await post({ context: '' })).status, 400);
  assert.equal((await post({ context: '', image: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' })).status, 400);
  // annonce JPEG mais contenu PNG
  assert.equal((await post({ context: '', image: jpegUrl.replace(/^data:image\/jpeg/, 'data:image/png') })).status, 400);
  assert.equal((await post({ context: '', image: 'data:text/html;base64,PHNjcmlwdD4=' })).status, 400);
  assert.equal(received.length, 0, "aucune requête invalide ne doit atteindre OpenRouter");
});

test('validation : JSON illisible, contexte trop long, méthode GET', async () => {
  assert.equal((await post(null, { raw: '{pas du json' })).status, 400);
  assert.equal((await post({ context: 'a'.repeat(2001), image: jpegUrl })).json.error.code, 'context_too_long');
  const res = await fetch(`${appUrl}/api/analyze`);
  assert.equal(res.status, 405);
});

test('corps trop volumineux : 413', async () => {
  const big = 'data:image/jpeg;base64,' + '/9j/'.repeat(1.2 * 1024 * 1024); // ~4,8 Mo
  const r = await post({ context: '', image: big });
  assert.equal(r.status, 413);
});

test('limitation de requêtes : 429 rate_limited après le plafond', async () => {
  process.env.RATE_LIMIT_MAX = '3';
  process.env.RATE_LIMIT_WINDOW_SEC = '600';
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await post({ context: '', image: jpegUrl })).status);
  assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
  const r = await post({ context: '', image: jpegUrl });
  assert.equal(r.json.error.code, 'rate_limited');
  assert.ok(Number(r.headers.get('retry-after')) > 0);
});

test('fichiers servis : aucune trace de la clé, CSP présente, pas de traversée de dossier', async () => {
  for (const p of ['/', '/index.html']) {
    const res = await fetch(appUrl + p);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-security-policy'));
  }
  const trav = await fetch(appUrl + '/..%2f..%2fpackage.json');
  assert.notEqual(trav.status, 200);
  const trav2 = await fetch(appUrl + '/%2e%2e/server.js');
  assert.notEqual(trav2.status, 200);
  // Le code du navigateur ne doit contenir ni clé ni référence à OpenRouter
  const pub = path.join(root, 'public');
  for (const f of fs.readdirSync(pub, { recursive: true })) {
    const full = path.join(pub, f);
    if (!fs.statSync(full).isFile() || f.includes('vendor')) continue;
    const txt = fs.readFileSync(full, 'utf8');
    assert.ok(!/OPENROUTER_API_KEY|sk-or-|openrouter\.ai/i.test(txt), `${f} ne doit pas référencer OpenRouter/la clé`);
  }
});

test("pas d'appel à un service Google dans le code applicatif", () => {
  const files = ['lib/openrouter.js', 'lib/handler.js', 'server.js', ...fs.readdirSync(path.join(root, 'public')).filter((f) => /\.(js|html|css)$/.test(f)).map((f) => 'public/' + f)];
  for (const f of files) {
    const txt = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/googleapis|gemini|fonts\.g(oogle|static)|google-analytics|googletagmanager/i.test(txt), f);
  }
});

test('utilitaires : slugify / extractJson / normalizeSeo', () => {
  assert.equal(slugify('  Cabinet d’Orthodontie — Pointe-à-Pitre (Guadeloupe)!.jpeg'), 'cabinet-d-orthodontie-pointe-a-pitre-guadeloupe');
  assert.equal(slugify('Œuvre Æ'), 'oeuvre-ae');
  assert.equal(slugify('a'.repeat(200)).length <= 80, true);
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.throws(() => extractJson('rien'));
  assert.throws(() => normalizeSeo({ description: 'x', alt: '', keywords: [], filename: 'a' }));
});
