import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import type { Env } from '../../config/env.ts';
import { UnauthorizedError } from '../../http/errors.ts';

export interface GoogleClaims {
  email?: string | undefined;
  email_verified?: boolean | undefined;
  hd?: string | undefined;
  name?: string | undefined;
  nonce?: string | undefined;
}

export interface GoogleProvider {
  authorizationUrl(params: { state: string; nonce: string; codeChallenge: string }): string;
  /** Trades the code for an ID token, verifies signature, audience and expiry, returns the claims. */
  exchange(code: string, codeVerifier: string): Promise<GoogleClaims>;
}

export function createGoogleProvider(config: Env): GoogleProvider | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = config;
  if (!clientId || !clientSecret) return null;
  const client = new OAuth2Client({ clientId, clientSecret, redirectUri: config.GOOGLE_REDIRECT_URI });
  const [onlyDomain, ...others] = config.ALLOWED_STUDENT_DOMAINS;

  return {
    authorizationUrl({ state, nonce, codeChallenge }) {
      const url = new URL(
        client.generateAuthUrl({
          scope: ['openid', 'email', 'profile'],
          state,
          code_challenge: codeChallenge,
          code_challenge_method: CodeChallengeMethod.S256,
          prompt: 'select_account',
          // Only a hint for Google's account picker. The real check is on the verified token.
          hd: onlyDomain && others.length === 0 ? onlyDomain : '*',
        }),
      );
      url.searchParams.set('nonce', nonce);
      return url.toString();
    },

    async exchange(code, codeVerifier) {
      try {
        const { tokens } = await client.getToken({ code, codeVerifier });
        const ticket = await client.verifyIdToken({ idToken: tokens.id_token ?? '', audience: clientId });
        const claims = ticket.getPayload();
        if (claims) return claims;
      } catch (err) {
        console.warn('[google] sign-in failed:', err instanceof Error ? err.message : err);
      }
      throw new UnauthorizedError('Google sign-in failed. Please try again.');
    },
  };
}
