/**
 * company-context-passwords-optional.test.ts — a key without password access still gets the rest
 * of a company context: only a refusal on the asset_passwords sub-request degrades, and it is
 * reported as `unauthorized: ['asset_passwords']` (the resolve_any convention) next to the SDK's `skipped`.
 * Pairs with `src/tools/company-context-fallback.ts`.
 */
import * as z from 'zod/v4';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect } from '../helpers/mcp-session.js';
import { companyContextHudu, credentialFree, PLAINTEXT } from '../helpers/company-context-fixture.js';

afterEach(() => vi.unstubAllGlobals());

const refuse = (status: number) => new Response(JSON.stringify({ error: 'Bad credentials' }), { status, headers: { 'content-type': 'application/json' } });
const passwordsRefused = (status: number) => (url: string) => (new URL(url).pathname.endsWith('/asset_passwords') ? refuse(status) : companyContextHudu(url));
const callers = [
  ['hudu_get_company_context', (s: Awaited<ReturnType<typeof connect>>) => s.call('hudu_get_company_context', { id: 1 })],
  ['hudu_read companies.getContext', (s: Awaited<ReturnType<typeof connect>>) => s.call('hudu_read', { operation: 'companies.getContext', input: { id: 1 } })],
] as const;

describe.each(callers)('%s with passwords refused', (_name, call) => {
  for (const status of [401, 403]) {
    it(`returns the other sections and marks passwords unavailable on ${status}`, async () => {
      const session = await connect(passwordsRefused(status));
      const result = await call(session);
      expect(result.isError).toBeUndefined();
      const sc = result.structuredContent;
      const context = sc.context ?? sc.result;
      expect(context.company.name).toBe('Acme');
      expect(context.assets).toEqual([]);
      expect(context.assetPasswords).toEqual([]);
      expect(context.unauthorized).toEqual(['asset_passwords']);
      expect(sc.unauthorized).toBeUndefined();
      expect(JSON.stringify(sc)).toContain('"skipped":["asset_passwords"]');
      expect(credentialFree(sc)).toBe(true);
      await session.close();
    });
  }

  it('still errors when the company read itself is refused', async () => {
    const session = await connect((url) => (new URL(url).pathname.endsWith('/companies/1') ? refuse(401) : companyContextHudu(url)));
    const result = await call(session);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent ?? result.content)).toContain('UNAUTHORIZED');
    await session.close();
  });

  it('still errors on a passwords 500', async () => {
    const session = await connect(passwordsRefused(500));
    const result = await call(session);
    expect(result.isError).toBe(true);
    await session.close();
  });

  it('is unchanged when passwords answer', async () => {
    const session = await connect(companyContextHudu);
    const result = await call(session);
    expect(result.isError).toBeUndefined();
    const wire = JSON.stringify(result.structuredContent);
    expect(wire).not.toContain('unauthorized');
    expect(wire).not.toContain('skipped');
    expect(wire).not.toContain(PLAINTEXT);
    await session.close();
  });
});

describe('degraded reply against the ADVERTISED outputSchema', () => {
  it.each([
    ['hudu_get_company_context', { id: 1 }],
    ['hudu_read', { operation: 'companies.getContext', input: { id: 1 } }],
  ])('%s validates', async (tool, args) => {
    const session = await connect(passwordsRefused(401));
    const advertised = (await session.list()).find((t) => t.name === tool)!.outputSchema;
    const result = await session.call(tool, args);
    expect(result.isError).toBeUndefined();
    const parsed = z.fromJSONSchema(advertised as never).safeParse(result.structuredContent);
    expect(parsed.success).toBe(true);
    // zod strips unknown keys; compare so a key the schema does not declare cannot pass silently.
    expect(parsed.success && parsed.data).toEqual(result.structuredContent);
    await session.close();
  });
});
