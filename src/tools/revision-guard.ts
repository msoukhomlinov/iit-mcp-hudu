/**
 * revision-guard.ts — the stale-record guard on `hudu_write` updates (issue #76).
 *
 * node-hudu offers `opts.expectedUpdatedAt` on most update operations: it reads the record, compares
 * `updated_at` and throws `StaleObjectError` (`STALE_OBJECT`) before the PUT. The SDK leaves it
 * opt-in, so a caller that forgets it overwrites a concurrent edit. Two server rules close that:
 *
 * 1. Under `HUDU_REQUIRE_EXPECTED_UPDATED_AT=true`, a guardable update without the field is refused
 *    (`EXPECTED_UPDATED_AT_REQUIRED`) before any request, dry runs included.
 * 2. `assets.update` has no SDK guard (its writer is hand-rolled and refuses the option with
 *    `CONFIG_ERROR`), so this server runs the same read-then-compare itself and strips the field
 *    before the SDK sees it. It runs whenever the field is sent, flag or not: without it the SDK
 *    refuses the call anyway.
 *
 * Creates, archive/unarchive and the other non-update writes have no prior revision the SDK can
 * compare, so neither rule covers them.
 */
import type { HuduClient } from 'node-hudu';
import { getCapability } from 'node-hudu/capabilities';
import { HuduConfigError, StaleObjectError } from 'node-hudu/errors';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';

/** The closed refusal code for an update that carries no `opts.expectedUpdatedAt`. */
export const EXPECTED_UPDATED_AT_REQUIRED = 'EXPECTED_UPDATED_AT_REQUIRED';

type Bag = Record<string, unknown>;

/** Updates whose guard this server runs itself, because the SDK writer offers none. */
const SERVER_GUARDED: Readonly<Record<string, (client: HuduClient, bag: Bag) => Promise<{ updated_at?: string | null }>>> = {
  'assets.update': (client, bag) => client.assets.get(bag.companyId as number, bag.id as number),
};

/** Does the SDK accept `opts.expectedUpdatedAt` on this operation? */
function sdkGuarded(operation: string): boolean {
  const opts = (getCapability(operation)?.inputSchema as { opts?: { fields?: { name: string }[] } } | undefined)?.opts;
  return opts?.fields?.some((f) => f.name === 'expectedUpdatedAt') === true;
}

/** Can a stale revision on `operation` be refused, by the SDK or by this server? */
export function revisionGuardable(operation: string): boolean {
  return sdkGuarded(operation) || operation in SERVER_GUARDED;
}

function expectedOf(bag: Bag): unknown {
  const opts = bag.opts;
  return opts !== null && typeof opts === 'object' ? (opts as Bag).expectedUpdatedAt : undefined;
}

/**
 * Refuse a guardable update that carries no revision, before any request. A no-op unless
 * `HUDU_REQUIRE_EXPECTED_UPDATED_AT=true`.
 */
export function assertRevisionPresent(operation: string, bag: Bag, config: Config, log: Logger): void {
  if (!config.HUDU_REQUIRE_EXPECTED_UPDATED_AT || !revisionGuardable(operation)) return;
  const expected = expectedOf(bag);
  if (typeof expected === 'string' && expected.length > 0) return;
  log.warn('update refused: no expectedUpdatedAt', { operation });
  throw new HuduConfigError(
    `${operation} is refused: this deployment requires opts.expectedUpdatedAt (the record's updated_at from your last read) on every update. Nothing was sent to Hudu.`,
    {
      code: EXPECTED_UPDATED_AT_REQUIRED,
      operation,
      retryable: false,
      suggestedAction: 'Read the record, then send the update again with opts.expectedUpdatedAt set to its updated_at.',
    },
  );
}

/**
 * Run this server's own stale check for an update the SDK cannot guard, and return the bag the SDK
 * should receive (the field removed). Any other operation, or a call without the field, is
 * returned unchanged. A stale revision throws `StaleObjectError` and nothing is written.
 */
export async function applyServerRevisionGuard(client: HuduClient, operation: string, bag: Bag): Promise<Bag> {
  const read = SERVER_GUARDED[operation];
  const expected = expectedOf(bag);
  if (read === undefined || expected === undefined) return bag;
  if (typeof expected !== 'string' || expected.length === 0) {
    throw new HuduConfigError(`${operation}: opts.expectedUpdatedAt must be the updated_at string from your last read.`, { operation, retryable: false });
  }
  // A cached copy could hide the concurrent edit this guard exists to catch.
  client.clearCache();
  const current = await read(client, bag);
  const actual = current?.updated_at ?? undefined;
  if (actual === undefined || actual === '') {
    throw new HuduConfigError(`${operation}: the current record carries no updated_at, so expectedUpdatedAt cannot be verified. Nothing was sent to Hudu.`, { operation, retryable: false });
  }
  if (actual !== expected) {
    throw new StaleObjectError(`${operation}: the record changed since it was read (expected updated_at ${expected}, found ${actual}). Nothing was sent to Hudu.`, undefined, undefined, {
      operation,
      retryable: false,
      suggestedAction: 'Re-read the record, then retry the change against its current updated_at.',
    });
  }
  const rest = { ...(bag.opts as Bag) };
  delete rest.expectedUpdatedAt;
  return { ...bag, opts: rest };
}
