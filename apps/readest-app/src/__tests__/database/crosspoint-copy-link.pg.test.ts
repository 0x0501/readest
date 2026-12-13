// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import * as schema from '@/libs/db/schema';
import { hashDeviceKey, linkCopy, resolveDocument } from '@/libs/crosspoint';
import { PUT } from '@/app/api/crosspoint/syncs/progress/route';
import {
  GET as readClippings,
  PUT as writeClippings,
} from '@/app/api/crosspoint/api/v1/clippings/[document]/route';
import { POST as syncLookups } from '@/app/api/crosspoint/vocabulary/route';

const pool = new Pool({ connectionString: process.env['DATABASE_URL'] });
const db = drizzle(pool, { schema });
const userId = randomUUID();
const bookHash = 'a'.repeat(32);
const document = 'b'.repeat(32);
const key = 'test-device-key';
beforeAll(async () => {
  await db.insert(schema.user).values({
    id: userId,
    name: 'Copy test',
    email: `${userId}@example.test`,
    emailVerified: false,
  });
  await db.insert(schema.crosspointDevices).values({ userId, keyHash: await hashDeviceKey(key) });
  await db
    .insert(schema.books)
    .values({ userId, bookHash, title: 'A Book', author: 'An Author', format: 'EPUB' });
});
beforeEach(async () => {
  await db.delete(schema.bookNotes).where(eq(schema.bookNotes.userId, userId));
  await db.delete(schema.crosspointDocuments).where(eq(schema.crosspointDocuments.userId, userId));
  await db.delete(schema.bookConfigs).where(eq(schema.bookConfigs.userId, userId));
});
it('moves clippings with a copy, ignores retries and returns deletions to the reader', async () => {
  const url = 'https://reader.example/api/v1/clippings/' + document;
  const headers = { authorization: `Bearer ${key}` };
  const params = Promise.resolve({ document });
  const put = (items: unknown[]) =>
    writeClippings(new Request(url, { method: 'PUT', headers, body: JSON.stringify({ items }) }), {
      params,
    });
  const get = async () => (await readClippings(new Request(url, { headers }), { params })).json();
  const item = { id: 'clip1', text: 'Page one', spine: 1, start_offset: 1, end_offset: 9 };
  expect((await put([item, { ...item, end_offset: 0 }])).status).toBe(400);
  expect((await get()).items).toEqual([]);
  expect((await put([item])).status).toBe(200);
  await linkCopy(db, userId, document, { title: 'A Book' });
  expect((await put([{ ...item, text: 'retry' }])).status).toBe(200);
  expect(await get()).toMatchObject({ sync_version: 2, items: [item], more: false });
  expect(
    await db.select().from(schema.bookNotes).where(eq(schema.bookNotes.userId, userId)),
  ).toMatchObject([{ bookHash }]);
  expect((await put([{ id: item.id, deleted: 1 }])).status).toBe(200);
  expect((await get()).items).toMatchObject([{ id: item.id, deleted: 1 }]);
});
it('merges repeated reader lookups under the library book', async () => {
  const lookup = { word: 'Word,', title: 'A Book', author: 'An Author' };
  const response = await syncLookups(
    new Request('https://reader.example/api/crosspoint/vocabulary', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({ lookups: [lookup, lookup] }),
    }),
  );
  expect(await response.json()).toEqual({ words: 1 });
  const saved = await db
    .select()
    .from(schema.vocabulary)
    .where(eq(schema.vocabulary.userId, userId));
  expect(saved).toMatchObject([{ id: 'en:word', occurrences: [{ bookHash, sentence: 'Word' }] }]);
});
afterAll(async () => {
  await db.delete(schema.user).where(eq(schema.user.id, userId));
  await pool.end();
});
it('links a rewritten file to the matching book and persists the account-scoped mapping', async () => {
  expect(await linkCopy(db, userId, document, { title: 'a book', authors: 'An Author' })).toEqual({
    bookHash,
    error: null,
  });
  expect(await resolveDocument(db, userId, document)).toEqual({ bookHash, error: null });
  expect((await resolveDocument(db, randomUUID(), document)).bookHash).toBeNull();
});
it('does not map the original file or a title absent from this account', async () => {
  expect((await linkCopy(db, userId, bookHash, { title: 'A Book' })).bookHash).toBeNull();
  expect((await linkCopy(db, randomUUID(), document, { title: 'A Book' })).bookHash).toBeNull();
});
it('keeps existing reading progress when a fresh copy first announces its start', async () => {
  await db.insert(schema.bookConfigs).values({
    userId,
    bookHash,
    progress: [60, 120],
    xpointer: '/body/original',
    updatedAt: '2026-01-01T00:00:00Z',
  });
  const response = await PUT(
    new Request('https://reader.example/api/crosspoint/syncs/progress', {
      method: 'PUT',
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({
        document,
        progress: '/body/copy',
        percentage: 0.01,
        metadata: { title: 'A Book', authors: 'An Author' },
      }),
    }),
  );
  expect(response.status).toBe(200);
  expect((await resolveDocument(db, userId, document)).bookHash).toBe(bookHash);
  const [config] = await db
    .select()
    .from(schema.bookConfigs)
    .where(eq(schema.bookConfigs.userId, userId));
  expect(config?.progress).toEqual([60, 120]);
  expect(config?.xpointer).toBe('/body/original');
});
