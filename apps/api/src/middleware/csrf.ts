import type { RequestHandler } from 'express';
import { ForbiddenError } from '../http/errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function originOf(url: string | undefined): string | undefined {
  return url && URL.canParse(url) ? new URL(url).origin : undefined;
}

/** State-changing requests must come from our web app, judged by Origin, then Referer. */
export function requireTrustedOrigin(allowed: string): RequestHandler {
  return (req, _res, next) => {
    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.get('origin') ?? originOf(req.get('referer'));
      if (origin !== allowed) throw new ForbiddenError('Request origin is not allowed.');
    }
    next();
  };
}
