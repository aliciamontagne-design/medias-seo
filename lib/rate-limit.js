// Limitation de requêtes par adresse IP (fenêtre glissante, en mémoire).
//
// Limite connue : sur un hébergement serverless (Vercel), chaque instance a sa propre mémoire.
// La limite est donc "au mieux" : elle freine les abus courants mais n'est pas un plafond strict.
// Pour un plafond strict, brancher un stockage partagé (ex. Upstash Redis) derrière cette interface.

export function createRateLimiter({ max, windowSec }) {
  const hits = new Map(); // ip -> [timestamps ms]
  const windowMs = windowSec * 1000;
  let lastSweep = Date.now();

  function sweep(now) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [key, arr] of hits) {
      if (!arr.length || now - arr[arr.length - 1] > windowMs) hits.delete(key);
    }
  }

  return {
    /** @returns {{allowed: boolean, remaining: number, retryAfterSec: number}} */
    check(key, now = Date.now()) {
      sweep(now);
      const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (arr.length >= max) {
        hits.set(key, arr);
        const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
        return { allowed: false, remaining: 0, retryAfterSec };
      }
      arr.push(now);
      hits.set(key, arr);
      return { allowed: true, remaining: max - arr.length, retryAfterSec: 0 };
    },
  };
}

export function clientIp(headers = {}, socketAddress = '') {
  const fwd = headers['x-forwarded-for'];
  const first = Array.isArray(fwd) ? fwd[0] : fwd;
  if (first) return String(first).split(',')[0].trim();
  const real = headers['x-real-ip'];
  if (real) return String(Array.isArray(real) ? real[0] : real).trim();
  return socketAddress || 'unknown';
}
