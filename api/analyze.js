// Fonction serverless Vercel : POST /api/analyze
import { handleAnalyze } from '../lib/handler.js';
import { clientIp } from '../lib/rate-limit.js';

export default async function handler(req, res) {
  const out = await handleAnalyze({
    method: req.method,
    body: req.body,
    ip: clientIp(req.headers, req.socket && req.socket.remoteAddress),
  });
  for (const [k, v] of Object.entries(out.headers || {})) res.setHeader(k, v);
  res.status(out.status).json(out.body);
}
