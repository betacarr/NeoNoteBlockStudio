export type Origin = 'user' | 'agent' | 'menu' | 'import';
export type ErrorCode =
  | 'REVISION_CONFLICT'
  | 'SESSION_CHANGED'
  | 'VALIDATION_FAILED'
  | 'LOCKED'
  | 'NOT_FOUND'
  | 'LIMIT_EXCEEDED'
  | 'BUSY_USER_GESTURE'
  | 'AGENT_DISABLED'
  | 'CONTROL_HELD'
  | 'UNAVAILABLE';
export class EditError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}
export function requireEdit(condition: unknown, code: ErrorCode, message: string): asserts condition {
  if (!condition) throw new EditError(code, message);
}
