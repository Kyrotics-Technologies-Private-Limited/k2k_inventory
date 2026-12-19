const { createHmac, timingSafeEqual } = require('node:crypto');

const SIGNATURE_HEADER = 'x-univillage-service-signature';
const TIMESTAMP_HEADER = 'x-univillage-service-timestamp';
const MAX_CLOCK_SKEW_MS = 300_000;
const HEX_64_RE = /^[a-f0-9]{64}$/i;
const PLACEHOLDER_SECRET_RE =
  /^(?:your[_-].+|replace[_-]?with[_-].*|<[^>]+>|placeholder.*|change[_-]?me|insert[_-].+|todo|tbd|none|null|undefined)$/i;

function normalizeSecret(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || PLACEHOLDER_SECRET_RE.test(trimmed)) return '';
  return trimmed;
}

function getConfiguredInternalSecrets(env = process.env) {
  const secrets = [];
  const primary = normalizeSecret(env.ASSISTED_INTERNAL_SECRET);
  if (primary) secrets.push(primary);
  if (env.ASSISTED_INTERNAL_SECRETS) {
    for (const part of String(env.ASSISTED_INTERNAL_SECRETS).split(',')) {
      const clean = normalizeSecret(part);
      if (clean) secrets.push(clean);
    }
  }
  return [...new Set(secrets)];
}

function canonicalDeductionPayloadString({ timestampMs, orderId, body }) {
  const payment = body?.payment && typeof body.payment === 'object' ? body.payment : {};
  return [
    String(timestampMs),
    String(orderId || ''),
    String(body?.intentId || ''),
    String(body?.providerLinkId || ''),
    String(payment.id || ''),
    String(payment.amount ?? ''),
    String(payment.currency || ''),
    String(payment.status || ''),
    body?.captureVerified === true ? 'true' : 'false',
  ].join('|');
}

function signAssistedInternalRequest({ timestampMs, orderId, body, secret }) {
  const cleanSecret = normalizeSecret(secret);
  if (!cleanSecret) {
    throw new Error('ASSISTED_INTERNAL_SECRET is not configured.');
  }
  const canonical = canonicalDeductionPayloadString({ timestampMs, orderId, body });
  return createHmac('sha256', cleanSecret).update(canonical).digest('hex');
}

function verifyAssistedInternalRequest({ req, orderId, env = process.env, nowMs = Date.now() }) {
  const secrets = getConfiguredInternalSecrets(env);
  if (secrets.length === 0) {
    return { ok: false, status: 503, code: 'internal_auth_not_configured', message: 'Internal service secret is not configured.' };
  }

  const rawTs = req.headers?.[TIMESTAMP_HEADER];
  const rawSig = req.headers?.[SIGNATURE_HEADER];
  const timestampMs = typeof rawTs === 'string' && /^\d{10,16}$/.test(rawTs.trim()) ? Number(rawTs.trim()) : NaN;
  if (!Number.isSafeInteger(timestampMs) || Math.abs(nowMs - timestampMs) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, status: 401, code: 'invalid_service_timestamp', message: 'Missing or expired service timestamp.' };
  }

  if (typeof rawSig !== 'string' || !HEX_64_RE.test(rawSig.trim())) {
    return { ok: false, status: 401, code: 'invalid_service_signature', message: 'Missing or malformed service signature.' };
  }

  const received = Buffer.from(rawSig.trim().toLowerCase(), 'utf8');
  const canonical = canonicalDeductionPayloadString({ timestampMs, orderId, body: req.body });

  let matched = false;
  for (const secret of secrets) {
    const expectedHex = createHmac('sha256', secret).update(canonical).digest('hex');
    const expected = Buffer.from(expectedHex, 'utf8');
    if (expected.length === received.length && timingSafeEqual(expected, received)) {
      matched = true;
    }
  }

  if (!matched) {
    return { ok: false, status: 401, code: 'unauthorized_internal_service', message: 'Invalid internal service signature.' };
  }
  return { ok: true };
}

function requireAssistedServiceAuth(req, res, next) {
  const check = verifyAssistedInternalRequest({ req, orderId: req.params?.orderId });
  if (!check.ok) {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(check.status).json({ code: check.code, message: check.message });
  }
  return next();
}

module.exports = {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  MAX_CLOCK_SKEW_MS,
  getConfiguredInternalSecrets,
  canonicalDeductionPayloadString,
  signAssistedInternalRequest,
  verifyAssistedInternalRequest,
  requireAssistedServiceAuth,
};
