# Studio SEO Images

Application web pour analyser des images avec une IA de vision, générer des contenus SEO en français (description, texte alternatif, mots-clés, nom de fichier), puis convertir, compresser, redimensionner et télécharger les images.

## Architecture

```
Navigateur (public/)                          Serveur (api/ + lib/)
┌───────────────────────────────┐             ┌──────────────────────────────┐
│ Import, contexte, réglages    │  /api/analyze│ Validation, limitation de    │      ┌────────────┐
│ Conversion WebP/JPEG/PNG      │ ───────────► │ requêtes, prompt SEO, clé API│ ───► │ OpenRouter │
│ Compression, dimensions (canvas)│  (copie    │ (variable d'environnement)   │      └────────────┘
│ ZIP (JSZip), copie, édition   │   réduite)  │ Aucun fichier conservé       │
└───────────────────────────────┘             └──────────────────────────────┘
```

- **Traitement d'image dans le navigateur** : conversion, compression, redimensionnement, aperçu et ZIP ne coûtent rien côté serveur.
- **Une seule route sensible** : `POST /api/analyze` reçoit une copie réduite (JPEG, 1024 px max) et le contexte, appelle OpenRouter, renvoie un JSON validé. La clé n'existe que sur le serveur.
- **Rien n'est stocké** : le serveur ne garde ni image ni texte (traitement en mémoire, le temps de la requête).
- **Hébergement** : Vercel (offre gratuite) via les fonctions du dossier `api/`, ou n'importe quel hébergeur Node avec `server.js`.
- **Évolutif** : le modèle se change par variable d'environnement, avec modèles de secours ; toute la logique IA est isolée dans `lib/` (`prompt.js`, `openrouter.js`, `seo.js`).

## Installation locale

Prérequis : Node.js 20 ou plus.

```bash
npm install
cp .env.example .env      # puis renseignez OPENROUTER_API_KEY dans .env
npm run dev               # http://localhost:3000
```

Créez la clé sur <https://openrouter.ai/keys>. Le fichier `.env` est ignoré par Git : ne le publiez jamais.

## Configuration (variables d'environnement)

| Variable | Rôle | Défaut |
|---|---|---|
| `OPENROUTER_API_KEY` | Clé API (obligatoire) | — |
| `OPENROUTER_MODEL` | Modèle de vision | `nvidia/nemotron-3.5-super-vl:free` |
| `OPENROUTER_FALLBACK_MODELS` | Modèles de secours (virgules), essayés si le principal est saturé | vide |
| `OPENROUTER_REASONING` | `on` pour activer le raisonnement du modèle | `off` |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_SEC` | Requêtes max par IP et par fenêtre | 40 / 600 s |

Changer de modèle = modifier `OPENROUTER_MODEL` (tout modèle d'OpenRouter acceptant les images), sans toucher au code.

## Déploiement gratuit sur Vercel

1. Mettez le dossier sur GitHub (dépôt privé conseillé).
2. Sur <https://vercel.com>, **Add New → Project**, importez le dépôt. Aucun réglage de build n'est nécessaire (`vercel.json` est fourni).
3. Dans **Settings → Environment Variables**, ajoutez `OPENROUTER_API_KEY` (et éventuellement `OPENROUTER_MODEL`).
4. Déployez : l'URL publique `https://votre-projet.vercel.app` est partageable avec vos clients. Un domaine personnalisé peut être ajouté dans **Settings → Domains**.

Vérification : ouvrez `/api/health` → `{"ok":true,"configured":true,…}` (la clé n'est jamais affichée).

## Tests

```bash
npm test                              # 25 tests du backend (faux OpenRouter, aucune clé requise)
python3 tests/make-test-images.py     # génère des images dans tests/tmp
npm install --no-save playwright && node tests/e2e.cjs   # parcours complet dans Chromium
```

Les tests couvrent : requête envoyée à OpenRouter, contexte transmis, erreurs (quota, crédits, clé refusée, délai dépassé, réponse illisible), limitation de requêtes, absence de la clé côté navigateur, conversion réelle vers WebP/JPEG/PNG (octets vérifiés), dimensions, poids avant/après, ZIP, noms SEO, copie, glisser-déposer, responsive.

## Limites à connaître

- **Quota gratuit** : les modèles `:free` d'OpenRouter ont des limites de débit. L'application l'indique clairement et permet de relancer l'analyse image par image ; un modèle de secours peut être configuré. Les données envoyées à un modèle gratuit peuvent être journalisées par le fournisseur : à éviter pour des photos confidentielles ou de personnes à protéger.
- **Limitation de requêtes** : en mémoire par instance. Sur Vercel, elle freine les abus courants mais n'est pas un plafond strict ; pour un plafond strict, brancher un stockage partagé (ex. Upstash Redis) dans `lib/rate-limit.js`.
- **Qualité de l'IA** : les textes sont générés à partir de l'image réelle, mais doivent être relus ; c'est pourquoi tous les champs sont modifiables avant téléchargement.
- **WebP** : certains anciens navigateurs (Safari avant 17) ne savent pas l'encoder ; l'option est alors désactivée automatiquement.
- Le modèle n'a pas pu être testé ici avec une vraie clé (aucune clé disponible dans cet environnement) : le parcours a été validé avec un faux serveur OpenRouter respectant le format de l'API. Un premier essai réel avec votre clé est la dernière vérification à faire.

## Structure

```
api/analyze.js, api/health.js   Fonctions Vercel
lib/                            Logique serveur (config, prompt, OpenRouter, SEO, limitation, routes)
public/                         Interface (index.html, styles.css, app.js, vendor/jszip)
server.js                       Serveur Node local / hébergeur Node
tests/                          Tests backend et de bout en bout
```
