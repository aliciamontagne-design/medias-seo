// Lecture et normalisation de la réponse du modèle.

export class ParseError extends Error {}

/** Transforme un texte en nom de fichier : minuscules, sans accents, tirets, sans extension d'image. */
export function slugify(input, maxLength = 80) {
  let s = String(input || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\.(jpe?g|png|webp|gif|avif|bmp)$/i, '')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > maxLength) {
    s = s.slice(0, maxLength);
    const cut = s.lastIndexOf('-');
    if (cut > 20) s = s.slice(0, cut);
    s = s.replace(/-+$/g, '');
  }
  return s;
}

/** Extrait le texte d'un message de complétion (chaîne ou liste de parties). */
export function messageText(message) {
  if (!message) return '';
  const c = message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : ''))
      .join('');
  }
  return '';
}

/** Trouve et parse le premier objet JSON d'un texte (tolère les balises ``` et le texte autour). */
export function extractJson(text) {
  if (!text || typeof text !== 'string') throw new ParseError('Réponse vide');
  let t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    const direct = JSON.parse(t);
    if (direct && typeof direct === 'object') return direct;
  } catch {
    /* on tente l'extraction ci-dessous */
  }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end <= start) throw new ParseError('Aucun objet JSON trouvé');
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch {
    throw new ParseError('JSON invalide');
  }
}

function cleanText(v, max) {
  return String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Valide et nettoie l'objet renvoyé par le modèle. */
export function normalizeSeo(raw) {
  if (!raw || typeof raw !== 'object') throw new ParseError('Réponse inattendue');

  const description = cleanText(raw.description, 600);
  const alt = cleanText(raw.alt ?? raw.alt_text ?? raw.texte_alternatif, 250);

  let keywords = raw.keywords ?? raw.mots_cles ?? raw.motsCles ?? [];
  if (typeof keywords === 'string') keywords = keywords.split(/[,;\n]/);
  if (!Array.isArray(keywords)) keywords = [];
  const seen = new Set();
  keywords = keywords
    .map((k) => cleanText(k, 80))
    .filter((k) => {
      const key = k.toLowerCase();
      if (!k || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 10);

  const filename = slugify(raw.filename ?? raw.nom_fichier ?? raw.file_name ?? '');

  if (!description || !alt) throw new ParseError('Description ou texte alternatif manquant');
  if (!filename) throw new ParseError('Nom de fichier manquant');

  return { description, alt, keywords, filename };
}
