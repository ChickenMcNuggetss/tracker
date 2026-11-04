import { createHmac, timingSafeEqual } from 'node:crypto';
import { isRevision } from '../contracts/sync';

/** A cursor contains only transport metadata, never tracker content. */
export interface PullCursor {
  version: 1;
  userId: string;
  epoch: string;
  after: string;
  through: string;
  complete: boolean;
}

export class CursorInvalidError extends Error {
  constructor() { super('CURSOR_INVALID'); }
}
export class CursorEpochError extends Error {
  constructor() { super('SYNC_EPOCH_CHANGED'); }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const b64url = /^[A-Za-z0-9_-]+$/;

function validCursor(value: unknown): value is PullCursor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(',');
  return keys === 'after,complete,epoch,through,userId,version' && record.version === 1 &&
    typeof record.userId === 'string' && uuid.test(record.userId) &&
    typeof record.epoch === 'string' && uuid.test(record.epoch) &&
    typeof record.after === 'string' && isRevision(record.after) &&
    typeof record.through === 'string' && isRevision(record.through) &&
    BigInt(record.after) <= BigInt(record.through) && typeof record.complete === 'boolean' &&
    (!record.complete || record.after === record.through);
}

export class CursorSigner {
  constructor(private readonly secret: string) {
    if (Buffer.byteLength(secret, 'utf8') < 32) throw new Error('Cursor secret is too short');
  }

  sign(cursor: PullCursor): string {
    if (!validCursor(cursor)) throw new CursorInvalidError();
    const payload = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    const signature = createHmac('sha256', this.secret).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  verify(token: string, userId: string, epoch: string, head: string): PullCursor {
    if (token.length > 2048 || !isRevision(head)) throw new CursorInvalidError();
    const parts = token.split('.');
    if (parts.length !== 2 || !parts.every((part) => b64url.test(part))) throw new CursorInvalidError();
    const [payload, signature] = parts as [string, string];
    const expected = createHmac('sha256', this.secret).update(payload).digest();
    const received = Buffer.from(signature, 'base64url');
    if (received.toString('base64url') !== signature || received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new CursorInvalidError();
    }
    let value: unknown;
    try {
      const bytes = Buffer.from(payload, 'base64url');
      if (bytes.toString('base64url') !== payload) throw new CursorInvalidError();
      value = JSON.parse(bytes.toString('utf8')) as unknown;
    } catch { throw new CursorInvalidError(); }
    if (!validCursor(value) || value.userId !== userId) throw new CursorInvalidError();
    if (value.epoch !== epoch) throw new CursorEpochError();
    if (BigInt(value.through) > BigInt(head)) throw new CursorInvalidError();
    return value;
  }
}
