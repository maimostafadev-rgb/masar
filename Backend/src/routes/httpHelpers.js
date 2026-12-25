// أدوات HTTP المشتركة: CORS وJSON والهيدرز الأمنية، منفصلة عن منطق الشغل.
const { HttpError } = require('../utils/httpError');

const BODY_LIMIT = 1_000_000;

function allowedOrigins() {
  return (process.env.FRONTEND_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (origin && allowedOrigins().includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Idempotency-Key'
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  }
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
}

function sendJson(req, res, status, data) {
  setCorsHeaders(req, res);
  setSecurityHeaders(res);
  if (req.requestId) res.setHeader('X-Request-Id', req.requestId);
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  if (status === 204) {
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function readJsonBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    // حدّ حجم الجسم يحمي الذاكرة، ويرتفع فقط لصورة إثبات التسليم.
    const chunks = [];
    let bodyBytes = 0;
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bodyBytes += buffer.length;
      if (bodyBytes > limit) {
        chunks.length = 0;
        settle(reject, new HttpError(413, 'Request body too large'));
        req.resume();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (settled) return;
      const body = Buffer.concat(chunks).toString('utf8');
      if (!body) return settle(resolve, {});
      try {
        settle(resolve, JSON.parse(body));
      } catch {
        settle(reject, new HttpError(400, 'Invalid JSON body'));
      }
    });
    req.on('aborted', () => settle(reject, new HttpError(400, 'Request was aborted')));
    req.on('error', (error) => settle(reject, error));
    const contentLength = req.headers['content-length'];
    if (/^\d+$/.test(contentLength || '') && Number(contentLength) > limit) {
      settle(reject, new HttpError(413, 'Request body too large'));
      req.resume();
    }
  });
}

module.exports = {
  BODY_LIMIT,
  allowedOrigins,
  readJsonBody,
  sendJson,
  setCorsHeaders,
  setSecurityHeaders,
};
