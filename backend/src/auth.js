import { createRemoteJWKSet, decodeJwt, errors, jwtVerify } from 'jose';

export class Unauthorized extends Error {}

/** When an already verified token stops working, in milliseconds. */
export const tokenExpiry = (token) => decodeJwt(token).exp * 1000;

/** Returns a function that checks a request's Neon Auth token and returns the raw token. */
export function createAuthenticator(authUrl) {
  const jwks = createRemoteJWKSet(new URL(`${authUrl}/.well-known/jwks.json`));
  // Neon Auth signs user tokens with its origin as issuer and audience, without the /<db>/auth path.
  const { origin } = new URL(authUrl);
  const options = { issuer: origin, audience: origin, algorithms: ['EdDSA'], requiredClaims: ['exp', 'sub'] };

  return async function authenticate(req) {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new Unauthorized('missing token');
    let payload;
    try {
      ({ payload } = await jwtVerify(token, jwks, options));
    } catch (err) {
      // Only a bad token is the caller's fault; failing to reach the key server is ours.
      const keyServerFailed = !(err instanceof errors.JOSEError) || err.code === 'ERR_JOSE_GENERIC' ||
        err instanceof errors.JWKSTimeout || err instanceof errors.JWKSInvalid;
      if (keyServerFailed) throw err;
      throw new Unauthorized(err.code);
    }
    // Neon also issues tokens to anonymous visitors; those may not read the portfolio.
    if (payload.role !== 'authenticated') throw new Unauthorized('not signed in');
    return token;
  };
}
