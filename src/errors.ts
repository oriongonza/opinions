export class OpinionsError extends Error {
  readonly status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = 'OpinionsError';
    this.status = status;
  }
}

export function validationError(message: string): OpinionsError {
  return new OpinionsError(message, 400);
}

export function notFound(message: string): OpinionsError {
  return new OpinionsError(message, 404);
}

export function conflict(message: string): OpinionsError {
  return new OpinionsError(message, 409);
}

export function storeError(message: string): OpinionsError {
  return new OpinionsError(message, 500);
}

export function badGateway(message: string): OpinionsError {
  return new OpinionsError(message, 502);
}
