// Fonction serverless Vercel : GET /api/health (indique si la clé est configurée, sans jamais la révéler)
import { handleHealth } from '../lib/handler.js';

export default function handler(req, res) {
  const out = handleHealth();
  for (const [k, v] of Object.entries(out.headers || {})) res.setHeader(k, v);
  res.status(out.status).json(out.body);
}
