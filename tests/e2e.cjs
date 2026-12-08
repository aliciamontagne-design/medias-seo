// Test de bout en bout dans un vrai navigateur (Chromium), avec un FAUX serveur OpenRouter.
// Prérequis : npm install ; images de test dans tests/tmp (voir README). Lancer : node tests/e2e.cjs
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const JSZip = require('jszip');

const root = path.join(__dirname, '..');
const tmp = path.join(__dirname, 'tmp');
const SECRET = 'sk-or-e2e-SECRET';
let passed = 0;
const step = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log('  ✓', name);
  } catch (e) {
    console.log('  ✗', name, '\n   ', e.message);
    process.exitCode = 1;
  }
};

(async () => {
  // Faux OpenRouter : renvoie un résultat différent selon l'ordre d'arrivée.
  const received = [];
  let mode = 'ok';
  const mock = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const body = JSON.parse(data);
      received.push(body);
      if (mode === 'quota') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'rate limited', code: 429 } }));
      }
      const n = received.length;
      const out = {
        description: `Description unique numéro ${n} de la photographie, détaillée et naturelle.`,
        alt: `Texte alternatif de l'image numéro ${n}`,
        keywords: ['mot clé un', 'mot clé deux', 'mot clé trois', 'mot clé quatre', 'mot clé cinq'],
        filename: 'Même-Nom-Éclatant',
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));

  process.env.OPENROUTER_API_KEY = SECRET;
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mock.address().port}/api/v1`;
  process.env.RATE_LIMIT_MAX = '500';
  const { createServer } = await import(path.join(root, 'server.js'));
  const app = createServer();
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  const requests = [];
  page.on('request', (r) => !/^(blob|data):/.test(r.url()) && requests.push(r.url()));

  await page.goto(base);
  const context = "Cabinet d'orthodontie situé en Guadeloupe, spécialisé dans les enfants.";

  console.log('Chargement et import');
  await step('la page se charge sans erreur console, sans bannière d’erreur', async () => {
    await page.waitForSelector('#drop');
    assert.equal(await page.locator('#banner').isHidden(), true);
  });
  await step('import de 3 images (JPEG, PNG transparent, WebP) via le sélecteur', async () => {
    await page.fill('#context', context);
    await page.setInputFiles('#file', ['photo-grande.jpg', 'logo-transparent.png', 'petite.webp'].map((f) => path.join(tmp, f)));
    await page.waitForFunction(() => document.querySelectorAll('.card').length === 3);
    await page.waitForFunction(() => [...document.querySelectorAll('.w-after')].every((e) => /\d/.test(e.textContent)), null, { timeout: 30000 });
  });
  await step('nom, poids initial et dimensions originales affichés', async () => {
    const card = page.locator('.card').first();
    assert.equal(await card.locator('.orig-name').textContent(), 'photo-grande.jpg');
    assert.match(await card.locator('.w-before').textContent(), /2,3\d Mo|2,4\d Mo/);
    assert.equal(await card.locator('.orig-info').textContent(), '3000 × 2000 px');
  });
  await step('WebP par défaut, 1920 px max : poids réduit, proportions conservées, pourcentage affiché', async () => {
    const card = page.locator('.card').first();
    assert.match(await card.locator('.w-dims').textContent(), /1920 × 1280 px · WebP/);
    assert.match(await card.locator('.w-delta').textContent(), /^−\d+ % de poids$/);
    // petite.webp (800 px) n'est pas agrandie
    assert.match(await page.locator('.card').nth(2).locator('.w-dims').textContent(), /^800 × 600 px/);
  });

  console.log('Analyse IA');
  await step('analyse de toutes les images : champs remplis, contenus uniques, progression', async () => {
    await page.click('#analyze');
    await page.waitForFunction(() => document.querySelectorAll('.state.ok').length === 3, null, { timeout: 30000 });
    const descs = await page.locator('[data-field="description"]').evaluateAll((els) => els.map((e) => e.value));
    assert.equal(new Set(descs).size, 3);
    assert.match(descs[0], /Description unique/);
    const kw = await page.locator('[data-field="keywords"]').first().inputValue();
    assert.equal(kw, 'mot clé un, mot clé deux, mot clé trois, mot clé quatre, mot clé cinq');
  });
  await step('le contexte et une copie réduite (JPEG ≤ 1024 px) de chaque image partent vers l’IA', async () => {
    assert.equal(received.length, 3);
    for (const body of received) {
      const user = body.messages[1].content;
      assert.ok(user.find((p) => p.type === 'text').text.includes(context));
      const url = user.find((p) => p.type === 'image_url').image_url.url;
      assert.match(url, /^data:image\/jpeg;base64,/);
      assert.ok(url.length < 600000, 'copie envoyée trop lourde : ' + url.length);
    }
  });
  await step('aucune requête vers OpenRouter ni clé depuis le navigateur', async () => {
    assert.ok(requests.every((u) => u.startsWith(base)), 'requête externe détectée : ' + requests.find((u) => !u.startsWith(base)));
    assert.ok(!requests.some((u) => /openrouter/i.test(u)));
    const html = await page.content();
    assert.ok(!html.includes(SECRET));
  });
  await step('le nom de fichier proposé est un slug (minuscules, sans accents)', async () => {
    assert.equal(await page.locator('[data-field="filename"]').first().inputValue(), 'meme-nom-eclatant');
    assert.equal(await page.locator('.ext').first().textContent(), '.webp');
  });

  console.log('Édition et copie');
  await step('les champs sont modifiables ; le nom de fichier est re-normalisé à la sortie du champ', async () => {
    const fn = page.locator('[data-field="filename"]').first();
    await fn.fill('Orthodontiste Ajustant Appareil – Enfant');
    await fn.blur();
    assert.equal(await fn.inputValue(), 'orthodontiste-ajustant-appareil-enfant');
    await page.locator('[data-field="alt"]').first().fill('Orthodontiste ajustant un appareil dentaire');
  });
  await step('boutons Copier : description, alt, mots-clés, nom de fichier (avec extension)', async () => {
    const card = page.locator('.card').first();
    const read = () => page.evaluate(() => navigator.clipboard.readText());
    await card.locator('[data-copy="alt"]').click();
    assert.equal(await read(), 'Orthodontiste ajustant un appareil dentaire');
    await card.locator('[data-copy="description"]').click();
    assert.match(await read(), /^Description unique numéro \d/);
    await card.locator('[data-copy="keywords"]').click();
    assert.equal(await read(), 'mot clé un, mot clé deux, mot clé trois, mot clé quatre, mot clé cinq');
    await card.locator('[data-copy="filename"]').click();
    assert.equal(await read(), 'orthodontiste-ajustant-appareil-enfant.webp');
  });

  console.log('Conversion, compression, dimensions, téléchargement');
  const settle = () => page.waitForFunction(() => [...document.querySelectorAll('.w-after')].every((e) => /\d/.test(e.textContent)) && !document.querySelector('.w-delta:empty'), null, { timeout: 30000 });
  async function downloadFirst() {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.card').first().locator('[data-act="download"]').click()]);
    const p = await dl.path();
    return { name: dl.suggestedFilename(), buf: fs.readFileSync(p) };
  }
  let webpSize;
  await step('téléchargement individuel WebP : vrai WebP, nom SEO', async () => {
    const f = await downloadFirst();
    webpSize = f.buf.length;
    assert.equal(f.name, 'orthodontiste-ajustant-appareil-enfant.webp');
    assert.equal(f.buf.toString('ascii', 0, 4), 'RIFF');
    assert.equal(f.buf.toString('ascii', 8, 12), 'WEBP');
  });
  await step('JPEG qualité 40 : vrai JPEG, extension .jpg, plus léger qu’à 95 %', async () => {
    await page.check('input[name="format"][value="jpeg"]', { force: true });
    await page.locator('#quality').fill('95');
    await settle();
    const hi = await downloadFirst();
    await page.locator('#quality').fill('40');
    await page.waitForTimeout(500);
    await settle();
    const lo = await downloadFirst();
    assert.equal(lo.name, 'orthodontiste-ajustant-appareil-enfant.jpg');
    assert.deepEqual([...lo.buf.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    assert.ok(lo.buf.length < hi.buf.length * 0.7, `q40 (${lo.buf.length}) devrait être bien plus léger que q95 (${hi.buf.length})`);
    assert.match(await page.locator('.card').first().locator('.w-dims').textContent(), /JPEG/);
  });
  await step('PNG : vrai PNG, extension .png, curseur de qualité désactivé, transparence conservée', async () => {
    await page.check('input[name="format"][value="png"]', { force: true });
    await page.waitForTimeout(500);
    await settle();
    assert.equal(await page.locator('#quality').isDisabled(), true);
    const f = await downloadFirst();
    assert.equal(f.name, 'orthodontiste-ajustant-appareil-enfant.png');
    assert.deepEqual([...f.buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // le logo transparent (2e carte) doit rester un PNG avec canal alpha
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.card').nth(1).locator('[data-act="download"]').click()]);
    const buf = fs.readFileSync(await dl.path());
    assert.equal(buf[25], 6, 'type de couleur PNG attendu : 6 (RGBA)'); // octet "color type" du IHDR
  });
  await step('dimensions personnalisées 500 px : largeur exacte, proportions conservées', async () => {
    await page.check('input[name="format"][value="webp"]', { force: true });
    await page.selectOption('#size', 'custom');
    await page.fill('#custom-width', '500');
    await page.waitForTimeout(500);
    await settle();
    assert.match(await page.locator('.card').first().locator('.w-dims').textContent(), /^500 × 333 px · WebP/);
    assert.match(await page.locator('.card').nth(2).locator('.w-dims').textContent(), /^500 × 375 px/);
  });
  await step('« Conserver les dimensions » : 3000 × 2000 conservés', async () => {
    await page.selectOption('#size', 'original');
    await page.waitForFunction(() => /^3000 × 2000 px/.test(document.querySelector('.card .w-dims').textContent), null, { timeout: 30000 });
    assert.match(await page.locator('.card').first().locator('.w-dims').textContent(), /^3000 × 2000 px/);
  });
  await step('aperçu : bascule Optimisée / Originale', async () => {
    const card = page.locator('.card').first();
    const optSrc = await card.locator('img').getAttribute('src');
    await card.locator('[data-view="orig"]').click();
    const origSrc = await card.locator('img').getAttribute('src');
    assert.notEqual(optSrc, origSrc);
    await card.locator('[data-view="out"]').click();
    assert.equal(await card.locator('img').getAttribute('src'), optSrc);
  });

  console.log('ZIP');
  await step('ZIP : images aux bons formats avec noms SEO, noms dédoublonnés, CSV des textes', async () => {
    await page.selectOption('#size', '1200');
    await page.check('input[name="format"][value="jpeg"]', { force: true });
    await page.locator('#quality').fill('70');
    await page.waitForFunction(() => [...document.querySelectorAll('.w-dims')].every((e) => /JPEG/.test(e.textContent) && /^(1200|800)/.test(e.textContent)), null, { timeout: 30000 });
    // deux images avec le même nom SEO → dédoublonnage
    await page.locator('[data-field="filename"]').nth(1).fill('orthodontiste-ajustant-appareil-enfant');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#zip')]);
    assert.equal(dl.suggestedFilename(), 'images-optimisees.zip');
    const zip = await JSZip.loadAsync(fs.readFileSync(await dl.path()));
    const names = Object.keys(zip.files).sort();
    assert.deepEqual(names, ['meme-nom-eclatant.jpg', 'orthodontiste-ajustant-appareil-enfant-2.jpg', 'orthodontiste-ajustant-appareil-enfant.jpg', 'seo-images.csv']);
    for (const n of names.filter((x) => x.endsWith('.jpg'))) {
      const b = await zip.file(n).async('nodebuffer');
      assert.deepEqual([...b.subarray(0, 3)], [0xff, 0xd8, 0xff], n + ' doit être un vrai JPEG');
    }
    const csv = await zip.file('seo-images.csv').async('string');
    assert.match(csv, /"fichier_original";"fichier_optimise";"description"/);
    assert.match(csv, /photo-grande\.jpg";"orthodontiste-ajustant-appareil-enfant\.jpg";"Description unique/);
    assert.match(csv, /Orthodontiste ajustant un appareil dentaire/); // la modification manuelle est exportée
  });
  await step('résumé global du poids avant / après', async () => {
    assert.match(await page.locator('#summary').textContent(), /3 images prêtes : .* → .* \(−\d+ %\)/);
  });

  console.log('Erreurs, retrait, glisser-déposer');
  await step('quota atteint : message clair, images non analysées conservées, aucune donnée perdue', async () => {
    mode = 'quota';
    await page.setInputFiles('#file', [path.join(tmp, 'petite.webp'), path.join(tmp, 'logo-transparent.png')]);
    await page.waitForFunction(() => document.querySelectorAll('.card').length === 5);
    await page.click('#analyze');
    await page.waitForSelector('#banner:not([hidden])');
    assert.match(await page.locator('#banner').textContent(), /quota/i);
    assert.match(await page.locator('.card').nth(3).locator('.state').textContent(), /quota/i);
    // les 3 premières analyses (et leurs modifications) sont intactes
    assert.equal(await page.locator('[data-field="alt"]').first().inputValue(), 'Orthodontiste ajustant un appareil dentaire');
    mode = 'ok';
    await page.locator('.card').nth(3).locator('[data-act="analyze"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.state.ok').length === 4);
  });
  await step('retirer une image', async () => {
    await page.locator('.card').nth(4).locator('[data-act="remove"]').click();
    assert.equal(await page.locator('.card').count(), 4);
  });
  await step('glisser-déposer d’un fichier sur la zone', async () => {
    const data = fs.readFileSync(path.join(tmp, 'petite.webp')).toString('base64');
    const dt = await page.evaluateHandle(async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const d = new DataTransfer();
      d.items.add(new File([bin], 'depose.webp', { type: 'image/webp' }));
      return d;
    }, data);
    await page.dispatchEvent('#drop', 'drop', { dataTransfer: dt });
    await page.waitForFunction(() => document.querySelectorAll('.card').length === 5);
    assert.equal(await page.locator('.card').nth(4).locator('.orig-name').textContent(), 'depose.webp');
  });
  await step('fichier non pris en charge refusé avec message', async () => {
    fs.writeFileSync(path.join(tmp, 'note.txt'), 'bonjour');
    await page.setInputFiles('#file', path.join(tmp, 'note.txt'));
    await page.waitForSelector('#banner:not([hidden])');
    assert.match(await page.locator('#banner').textContent(), /note\.txt.*format non pris en charge/);
    assert.equal(await page.locator('.card').count(), 5);
  });
  await step('Tout effacer', async () => {
    await page.click('#clear');
    assert.equal(await page.locator('.card').count(), 0);
    assert.equal(await page.locator('#zip').isDisabled(), true);
  });
  await step('le contexte est mémorisé après rechargement', async () => {
    await page.reload();
    assert.equal(await page.inputValue('#context'), context);
  });

  console.log('Responsive');
  await page.setInputFiles('#file', [path.join(tmp, 'photo-grande.jpg'), path.join(tmp, 'logo-transparent.png')]);
  await page.waitForFunction(() => [...document.querySelectorAll('.w-after')].length === 2 && [...document.querySelectorAll('.w-after')].every((e) => /\d/.test(e.textContent)), null, { timeout: 30000 });
  await page.click('#analyze');
  await page.waitForFunction(() => document.querySelectorAll('.state.ok').length === 2, null, { timeout: 30000 });
  await page.screenshot({ path: path.join(tmp, 'desktop.png'), fullPage: true });
  for (const [name, vp] of [['tablette', { width: 820, height: 1100 }], ['mobile', { width: 375, height: 800 }]]) {
    await step(`${name} (${vp.width} px) : pas de défilement horizontal`, async () => {
      await page.setViewportSize(vp);
      await page.waitForTimeout(200);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, 'débordement horizontal de ' + overflow + ' px');
      await page.screenshot({ path: path.join(tmp, `${name}.png`), fullPage: true });
    });
  }

  await step('aucune erreur console ni violation CSP pendant tout le parcours', async () => {
    assert.deepEqual(consoleErrors.filter((e) => !/429|Failed to load resource/.test(e)), []);
  });

  console.log(`\n${passed} vérifications réussies`);
  await browser.close();
  app.close();
  mock.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
