export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
  }
}

export class UnauthorizedError extends HttpError {
  constructor(message = 'Sign in required.') { super(401, 'UNAUTHORIZED', message); }
}
export class ForbiddenError extends HttpError {
  constructor(message = 'You do not have access to this.') { super(403, 'FORBIDDEN', message); }
}
export class NotFoundError extends HttpError {
  constructor(message = 'Not found.') { super(404, 'NOT_FOUND', message); }
}
export class ConflictError extends HttpError {
  constructor(message = 'That conflicts with existing data.') { super(409, 'CONFLICT', message); }
}
export class GoneError extends HttpError {
  constructor(message = 'This is no longer available.') { super(410, 'GONE', message); }
}
export class VersionConflictError extends HttpError {
  readonly details: { interviewId: string; currentVersion: number } | undefined;

  constructor(details?: { interviewId: string; currentVersion: number }) {
    super(412, 'VERSION_CONFLICT', 'Someone else changed this. Reload and try again.');
    this.details = details;
  }
}
