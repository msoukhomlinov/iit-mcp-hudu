/**
 * revision-guard.test.ts — the stale-record guard on hudu_write updates (#76).
 *
 * Under HUDU_REQUIRE_EXPECTED_UPDATED_AT=true an update without opts.expectedUpdatedAt is refused
 * with EXPECTED_UPDATED_AT_REQUIRED and nothing is sent; a stale revision is refused with
 * STALE_OBJECT and nothing is written; the current revision goes through. assets.update, which the
 * SDK cannot guard, gets the same contract from the server's own read-then-compare.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect } from '../helpers/mcp-session.js';

afterEach(() => vi.unstubAllGlobals());

const CURRENT = '2026-12-01T00:00:00.000Z';
const OLD = '2026-11-01T00:00:00.000Z';
const REQUIRE = { HUDU_REQUIRE_EXPECTED_UPDATED_AT: true } as const;

/** One company (id 7), one article (id 5) and one asset (company 7, id 9), all at CURRENT. */
const hudu = (url: string): Response => {
  if (/\/assets\/9$/.test(url)) return Response.json({ asset: { id: 9, company_id: 7, name: 'Firewall', updated_at: CURRENT } });
  if (/\/articles\/5$/.test(url)) return Response.json({ article: { id: 5, name: 'Router', updated_at: CURRENT, content: '<p>x</p>' } });
  if (/\/articles$/.test(url)) return Response.json({ article: { id: 6, name: 'New', updated_at: CURRENT, content: '<p>x</p>' } });
  return Response.json({ company: { id: 7, name: 'Example Co', updated_at: CURRENT } });
};

const errorOf = (result: Record<string, any>) => JSON.parse(result.content[0].text) as { code?: string; operation?: string };

describe('HUDU_REQUIRE_EXPECTED_UPDATED_AT=true', () => {
  it.each([
    ['companies.update', { id: 7, data: { name: 'y' } }],
    ['articles.update', { id: 5, data: { name: 'y' } }],
    ['assets.update', { companyId: 7, id: 9, data: { name: 'y' } }],
  ])('refuses %s without expectedUpdatedAt and sends nothing', async (operation, input) => {
    const session = await connect(hudu, REQUIRE);
    try {
      for (const dry_run of [false, true]) {
        const result = await session.call('hudu_write', { operation, input, dry_run });
        expect(result.isError).toBe(true);
        expect(errorOf(result).code).toBe('EXPECTED_UPDATED_AT_REQUIRED');
        expect(errorOf(result).operation).toBe(operation);
      }
      expect(session.urls).toEqual([]);
    } finally {
      await session.close();
    }
  });

  it('refuses a stale revision with STALE_OBJECT and writes nothing', async () => {
    const session = await connect(hudu, REQUIRE);
    try {
      const result = await session.call('hudu_write', { operation: 'companies.update', input: { id: 7, data: { name: 'y' }, opts: { expectedUpdatedAt: OLD } }, dry_run: false });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe('STALE_OBJECT');
      expect(session.methods).not.toContain('PUT');
    } finally {
      await session.close();
    }
  });

  it('applies an update carrying the current revision', async () => {
    const session = await connect(hudu, REQUIRE);
    try {
      const result = await session.call('hudu_write', { operation: 'companies.update', input: { id: 7, data: { name: 'y' }, opts: { expectedUpdatedAt: CURRENT } }, dry_run: false });
      expect(result.isError, JSON.stringify(result)).toBeUndefined();
      expect(session.methods).toContain('PUT');
    } finally {
      await session.close();
    }
  });

  it('leaves a create alone: it has no prior revision', async () => {
    const session = await connect(hudu, REQUIRE);
    try {
      const result = await session.call('hudu_write', { operation: 'articles.create', input: { data: { name: 'New', content: '<p>x</p>' } }, dry_run: false });
      expect(result.isError, JSON.stringify(result)).toBeUndefined();
      expect(session.methods).toContain('POST');
    } finally {
      await session.close();
    }
  });
});

describe('flag unset', () => {
  it('still sends an update without expectedUpdatedAt (opt-in per call, as before)', async () => {
    const session = await connect(hudu);
    try {
      const result = await session.call('hudu_write', { operation: 'companies.update', input: { id: 7, data: { name: 'y' } }, dry_run: false });
      expect(result.isError, JSON.stringify(result)).toBeUndefined();
      expect(session.methods).toContain('PUT');
    } finally {
      await session.close();
    }
  });
});

describe('assets.update server-side guard', () => {
  it('refuses a stale revision with STALE_OBJECT after one GET and writes nothing', async () => {
    const session = await connect(hudu);
    try {
      const result = await session.call('hudu_write', { operation: 'assets.update', input: { companyId: 7, id: 9, data: { name: 'y' }, opts: { expectedUpdatedAt: OLD } }, dry_run: false });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe('STALE_OBJECT');
      expect(session.methods).toEqual(['GET']);
      expect(session.urls[0]).toContain('/companies/7/assets/9');
    } finally {
      await session.close();
    }
  });

  it('applies the current revision and does not pass the field on to the SDK', async () => {
    const session = await connect(hudu, REQUIRE);
    try {
      const result = await session.call('hudu_write', { operation: 'assets.update', input: { companyId: 7, id: 9, data: { name: 'y' }, opts: { expectedUpdatedAt: CURRENT } }, dry_run: false });
      expect(result.isError, JSON.stringify(result)).toBeUndefined();
      expect(session.methods).toEqual(['GET', 'PUT']);
      expect(session.bodies[1]).not.toContain('expectedUpdatedAt');
    } finally {
      await session.close();
    }
  });
});
