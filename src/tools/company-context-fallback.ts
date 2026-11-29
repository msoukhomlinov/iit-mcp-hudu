/**
 * A company context must survive a key without password access. `companies.getContext` lists the
 * company's asset_passwords, and a 401/403 there fails the whole composite. Only that sub-list is
 * optional: on an auth refusal the read is repeated once with `asset_passwords` skipped. The retry
 * is what tells the two refusals apart, by operation rather than by guessing: if it succeeds the
 * passwords list was the one refused; if it is refused too, the credential itself is bad and that
 * error is returned. Anything that is not an auth refusal (5xx, timeout, config) is never retried.
 */
import { AUTH_FAILURE_CODES } from './search-policy.js';

type Skippable = 'assets' | 'articles' | 'websites' | 'asset_passwords';

export async function getContextPasswordsOptional<T>(
  run: (skip: Skippable[] | undefined) => Promise<T>,
  skip: Skippable[] | undefined,
): Promise<{ value: T; passwordsRefused: boolean }> {
  try {
    return { value: await run(skip), passwordsRefused: false };
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    const refused = (typeof code === 'string' && AUTH_FAILURE_CODES.has(code.toUpperCase())) || (err as { name?: string })?.name === 'UnauthorizedError';
    if (!refused || skip?.includes('asset_passwords')) throw err;
    return { value: await run([...(skip ?? []), 'asset_passwords']), passwordsRefused: true };
  }
}
