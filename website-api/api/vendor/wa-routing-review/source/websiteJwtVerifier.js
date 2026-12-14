'use strict';
const {createPublicKey,createVerify}=require('node:crypto');
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;
const SUPPORTED_ALGS = Object.freeze({
  ES256: { kty: 'EC', crv: 'P-256', hash: 'SHA256', dsaEncoding: 'ieee-p1363', sigBytes: 64 },
  RS256: { kty: 'RSA', crv: null, hash: 'SHA256', dsaEncoding: undefined, sigBytes: null }
});

class SupabaseAuthError extends Error {
  constructor(status, code, reason) {
    super(code);
    this.status = status;
    this.code = code;
    this.reason = reason;
  }
}

function decodeBase64Url(segment) {
  if (typeof segment !== 'string' || segment.length === 0 || !BASE64URL_SEGMENT_REGEX.test(segment)) {
    throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'MALFORMED_BASE64URL');
  }
  const buf = Buffer.from(segment, 'base64url');
  if (buf.toString('base64url') !== segment) {
    throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'NON_CANONICAL_BASE64URL');
  }
  return buf;
}

function parseJsonSegment(segment) {
  const bytes = decodeBase64Url(segment);
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'MALFORMED_JWT_JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_JWT_OBJECT');
  }
  return parsed;
}

function normalizeIssuer(url) {
  if (typeof url !== 'string' || url.trim() === '') {
    throw new Error('Supabase issuer URL is required');
  }
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error('Supabase issuer URL must be a valid URL');
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new Error('Supabase issuer URL must use http or https');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function createSupabaseJwtVerifier({
  issuer,
  jwks,
  expectedAudience = 'authenticated',
  expectedRole = 'authenticated',
  clockToleranceSeconds = 5,
  nowSeconds = () => Math.floor(Date.now() / 1000)
} = {}) {
  const normalizedIssuer = normalizeIssuer(issuer);
  const rawJwks = jwks;
  if (!rawJwks || typeof rawJwks !== 'object' || !Array.isArray(rawJwks.keys) || rawJwks.keys.length === 0) {
    throw new Error('Supabase JWKS with at least one public key is required');
  }

  const keyByKid = new Map();
  for (const jwk of rawJwks.keys) {
    if (!jwk || typeof jwk !== 'object' || typeof jwk.kid !== 'string' || !jwk.kid.trim()) {
      throw new Error('Every JWKS entry must have a non-empty kid');
    }
    if (keyByKid.has(jwk.kid)) {
      throw new Error(`Duplicate JWKS kid: ${jwk.kid}`);
    }
    if (jwk.use && jwk.use !== 'sig') continue;
    if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify')) continue;
    if (jwk.d || jwk.p || jwk.q || jwk.dp || jwk.dq || jwk.qi) {
      throw new Error(`JWKS entry ${jwk.kid} contains private key material`);
    }
    const algName = jwk.alg ?? (jwk.kty === 'EC' && jwk.crv === 'P-256' ? 'ES256' : jwk.kty === 'RSA' ? 'RS256' : null);
    const spec = SUPPORTED_ALGS[algName];
    if (!spec || jwk.kty !== spec.kty || (spec.crv && jwk.crv !== spec.crv)) {
      throw new Error(`Unsupported JWK algorithm/curve for kid ${jwk.kid}`);
    }
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    keyByKid.set(jwk.kid, { kid: jwk.kid, alg: algName, spec, publicKey });
  }
  if (keyByKid.size === 0) {
    throw new Error('No usable signature verification keys in JWKS');
  }

  function extractBearerToken(authorizationHeader) {
    if (typeof authorizationHeader !== 'string' || authorizationHeader.trim() === '') {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'MISSING_BEARER_HEADER');
    }
    const match = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorizationHeader.trim());
    if (!match) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'MALFORMED_BEARER_HEADER');
    }
    return match[1];
  }

  function verifyToken(token) {
    if (typeof token !== 'string' || token.length > 8192) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_TOKEN_LENGTH');
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_JWT_SEGMENTS');
    }
    const [headerSeg, payloadSeg, sigSeg] = parts;
    const header = parseJsonSegment(headerSeg);
    const payload = parseJsonSegment(payloadSeg);
    const signature = decodeBase64Url(sigSeg);

    if (typeof header.alg !== 'string' || !Object.hasOwn(SUPPORTED_ALGS, header.alg)) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'UNSUPPORTED_JWT_ALG');
    }
    if (typeof header.kid !== 'string' || !header.kid.trim()) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'MISSING_JWT_KID');
    }
    const keyEntry = keyByKid.get(header.kid);
    if (!keyEntry || keyEntry.alg !== header.alg) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'UNKNOWN_OR_MISMATCHED_KID');
    }
    if (keyEntry.spec.sigBytes !== null && signature.length !== keyEntry.spec.sigBytes) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_ECDSA_SIG_LENGTH');
    }

    const verifier = createVerify(keyEntry.spec.hash);
    verifier.update(`${headerSeg}.${payloadSeg}`, 'utf8');
    verifier.end();
    const validSig = verifier.verify(
      keyEntry.spec.dsaEncoding
        ? { key: keyEntry.publicKey, dsaEncoding: keyEntry.spec.dsaEncoding }
        : keyEntry.publicKey,
      signature
    );
    if (!validSig) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_JWT_SIGNATURE');
    }

    if (typeof payload.iss !== 'string' || payload.iss.replace(/\/+$/, '') !== normalizedIssuer) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_ISSUER');
    }
    const audList = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === 'string' ? [payload.aud] : [];
    if (!audList.includes(expectedAudience)) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_AUDIENCE');
    }
    if (payload.role !== expectedRole) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_ROLE');
    }
    if (typeof payload.sub !== 'string' || !UUID_REGEX.test(payload.sub)) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_SUB_UUID');
    }

    const now = nowSeconds();
    if (!Number.isInteger(payload.exp) || now - clockToleranceSeconds >= payload.exp) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'TOKEN_EXPIRED');
    }
    if (!Number.isInteger(payload.iat) || payload.iat > now + clockToleranceSeconds) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'INVALID_IAT');
    }
    if (payload.nbf !== undefined && (!Number.isInteger(payload.nbf) || now + clockToleranceSeconds < payload.nbf)) {
      throw new SupabaseAuthError(401, 'AUTH_REQUIRED', 'TOKEN_NOT_YET_VALID');
    }

    // Return ONLY the verified sub UUID and neutral auth metadata (zero email/metadata/password/privilege copying)
    return Object.freeze({
      accountId: payload.sub.toLowerCase(),
      authOrigin: 'supabase_jwt',
      authMode: 'SUPABASE_JWT',
      issuer: normalizedIssuer,
      audience: expectedAudience,
      role: 'authenticated',
      kid: keyEntry.kid,
      alg: keyEntry.alg,
      exp: payload.exp,
      iat: payload.iat
    });
  }

  function verifyAuthorizationHeader(authorizationHeader) {
    return verifyToken(extractBearerToken(authorizationHeader));
  }

  return Object.freeze({
    issuer: normalizedIssuer,
    expectedAudience,
    expectedRole,
    verifyToken,
    verifyAuthorizationHeader
  });
}


module.exports={createSupabaseJwtVerifier};
