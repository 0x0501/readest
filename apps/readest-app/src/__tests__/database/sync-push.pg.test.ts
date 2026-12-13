// @vitest-environment node
//
// Runs against a real Postgres (ADR-012); `pnpm test:pg` runs it with
// DATABASE_URL pointed at a migrated database.
//
// The resolvers this push is built on — resolveReadingStatusMerge,
// resolveCoverMerge, resolveMetadataMerge — are unit-tested as pure functions.
// What was never covered is the part around them: which rows the batch reads
// back, what a graft actually writes, and what shape the values come out in.
// That is where a snake_case/camelCase or a JSON-encoding mistake would live.
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/libs/db/schema';

let userId = '';

vi.mock('@/libs/auth/verify', () => ({
  validateUserAndToken: async () => ({ user: { id: userId }, token: 'tok' }),
}));

const { GET, POST } = await import('@/pages/api/sync');
const vocabulary = await import('@/pages/api/sync/vocabulary');
const replicas = await import('@/pages/api/sync/replicas');

const connectionString = process.env['DATABASE_URL']!;

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

const push = async (body: unknown) => {
  const res = await POST(
    new Request('https://web.readest.com/api/sync', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }) as unknown as NextRequest,
  );
  return { status: res.status, body: await res.json() };
};

const pull = async (qs: string) => {
  const res = await GET(
    new Request(`https://web.readest.com/api/sync?${qs}`, {
      headers: { authorization: 'Bearer tok' },
    }) as unknown as NextRequest,
  );
  return res.json();
};

// The client-side shape, which `transformBookToDB` turns into columns.
const clientBook = (hash: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({
  hash,
  format: 'EPUB',
  title: hash,
  author: 'an author',
  createdAt: updatedAt,
  updatedAt,
  ...extra,
});

const bookRow = (hash: string) =>
  db.query.books.findFirst({
    where: and(eq(schema.books.userId, userId), eq(schema.books.bookHash, hash)),
  });

beforeAll(async () => {
  pool = new Pool({ connectionString });
  db = drizzle(pool, { schema });

  const [row] = await db
    .insert(schema.user)
    .values({
      name: 'sync push test',
      email: `sync-push-${Date.now()}@example.test`,
      emailVerified: false,
    })
    .returning({ id: schema.user.id });
  userId = row!.id;
});

afterAll(async () => {
  await db.delete(schema.user).where(eq(schema.user.id, userId));
  await pool.end();
});

beforeEach(async () => {
  await db.delete(schema.books).where(eq(schema.books.userId, userId));
  await db.delete(schema.bookConfigs).where(eq(schema.bookConfigs.userId, userId));
  await db.delete(schema.bookNotes).where(eq(schema.bookNotes.userId, userId));
  await db.delete(schema.statPages).where(eq(schema.statPages.userId, userId));
  await db.delete(schema.statBooks).where(eq(schema.statBooks.userId, userId));
  await db.delete(schema.vocabulary).where(eq(schema.vocabulary.userId, userId));
  await db.delete(schema.replicas).where(eq(schema.replicas.userId, userId));
});

it.each([
  1000, 2000, 3000,
])('preserves original filenames independently of the row clock (%s)', async (updatedAt) => {
  await db.insert(schema.books).values({
    userId,
    bookHash: 'a',
    title: 'A',
    format: 'EPUB',
    updatedAt: new Date(2000).toISOString(),
  });
  const result = await push({
    books: [clientBook('a', updatedAt, { originalFilename: 'Original.epub' })],
  });
  expect(result.body.books[0].original_filename).toBe('Original.epub');
  expect(Date.parse(result.body.books[0].updated_at)).toBe(Math.max(2000, updatedAt));
  await push({ books: [clientBook('a', 4000, { originalFilename: 'Other.epub' })] });
  expect((await bookRow('a'))?.originalFilename).toBe('Original.epub');
});

it.each([
  { known: [1000], expected: 'server' },
  { known: [2000], expected: 'client' },
  { known: [1000, 2000], expected: 'client' },
  { known: undefined, expected: 'client' },
])('checks the base revision before accepting progress from $known', async ({
  known,
  expected,
}) => {
  await db.insert(schema.bookConfigs).values({
    userId,
    bookHash: 'a',
    location: 'server',
    updatedAt: new Date(2000).toISOString(),
    viewSettings: '{"fontSize":16}',
  });
  const result = await push({
    configs: [{ bookHash: 'a', location: 'client', updatedAt: 3000, baseUpdatedAts: known }],
  });
  expect(result.body.configs[0]).toMatchObject({
    location: expected,
    view_settings: '{"fontSize":16}',
  });
});

it('unions TTS packs without overwriting a reading position or its timestamp', async () => {
  const publish = (destination: string) =>
    push({ configs: [{ bookHash: 'a', updatedAt: 0, ttsPacks: { [destination]: ['one.mp3'] } }] });
  const seed = await publish('webdav');
  expect(Date.parse(seed.body.configs[0].updated_at)).toBe(1);
  await push({ configs: [{ bookHash: 'a', updatedAt: 2000, location: 'reader' }] });
  const result = await publish('readest');
  const row = result.body.configs[0];
  expect(row.location).toBe('reader');
  expect(Date.parse(row.updated_at)).toBe(2000);
  expect(JSON.parse(row.tts_packs)).toEqual({ webdav: ['one.mp3'], readest: ['one.mp3'] });
});

it('keeps omitted note columns, clears an outdated anchor and accepts explicit nulls', async () => {
  const anchor = { spine: 1, start_offset: 10, end_offset: 15 };
  const ink = [{ points: [[1, 2]] }];
  const note = { bookHash: 'a', id: 'ink', type: 'annotation', text: 'hello', createdAt: 1000 };
  await db.insert(schema.bookNotes).values({
    ...note,
    userId,
    createdAt: new Date(1000).toISOString(),
    updatedAt: new Date(2000).toISOString(),
    global: true,
    ink,
    crosspoint: anchor,
  });
  const edit = async (updatedAt: number, fields: object) =>
    (await push({ notes: [{ ...note, updatedAt, ...fields }] })).body.notes[0];
  expect(await edit(3000, { color: 'blue' })).toMatchObject({
    global: true,
    ink,
    crosspoint: anchor,
  });
  expect(await edit(4000, { text: 'new' })).toMatchObject({ crosspoint: null, ink });
  expect(await edit(5000, { ink: null, global: null })).toMatchObject({ ink: null, global: null });
});

it('accepts a missing anchor from a stale copy only while the text matches', async () => {
  const anchor = { spine: 1, start_offset: 10, end_offset: 15 };
  const note = { bookHash: 'a', id: 'clip', type: 'annotation', text: 'hello', createdAt: 1000 };
  await db.insert(schema.bookNotes).values({
    ...note,
    userId,
    createdAt: new Date(1000).toISOString(),
    updatedAt: new Date(2000).toISOString(),
  });
  const edit = async (text: string) =>
    (await push({ notes: [{ ...note, text, crosspoint: anchor, updatedAt: 1500 }] })).body.notes[0];
  expect((await edit('different')).crosspoint).toBeNull();
  const result = await edit('hello');
  expect(result.crosspoint).toEqual(anchor);
  expect(Date.parse(result.updated_at)).toBe(2000);
});

it('does not resurrect a deletion under another copy of the book', async () => {
  await db.insert(schema.bookNotes).values({
    userId,
    bookHash: 'a',
    metaHash: 'same',
    id: 'note',
    updatedAt: new Date(1000).toISOString(),
    deletedAt: new Date(3000).toISOString(),
  });
  const note = {
    bookHash: 'b',
    metaHash: 'same',
    id: 'note',
    type: 'annotation',
    text: 'text',
    createdAt: 1000,
  };
  const stale = await push({ notes: [{ ...note, updatedAt: 2000 }] });
  expect(stale.body.notes[0].book_hash).toBe('a');
  expect((await push({ notes: [{ ...note, updatedAt: 4000 }] })).body.notes[0].book_hash).toBe('b');
});

it.each([
  '',
  '&limit=100',
])('marks only events read before deletion and strips NUL from statistics %s', async (limit) => {
  const stats = { book_hash: 'h1', title: 'L\u0000autre', authors: 'Liv\u0000' };
  const page = { book_hash: 'h1', page: 1, duration: 5, total_pages: 9 };
  expect(
    (
      await push({
        statBooks: [stats],
        statPages: [
          { ...page, start_time: 100 },
          { ...page, start_time: 300 },
        ],
      })
    ).status,
  ).toBe(200);
  await db
    .update(schema.statBooks)
    .set({ deletedAt: new Date(200000).toISOString() })
    .where(eq(schema.statBooks.userId, userId));
  await push({ statBooks: [stats] });
  const result = await pull(`type=stats&since=0${limit}`);
  expect(result.statBooks).toMatchObject([
    { title: 'Lautre', authors: 'Liv', deleted_at_ms: 200000 },
  ]);
  expect(result.statPages).toHaveLength(2);
  expect(
    result.statPages.find((row: { start_time: number }) => row.start_time === 100).deleted_at_ms,
  ).toBe(200000);
  expect(
    result.statPages.find((row: { start_time: number }) => row.start_time === 300).deleted_at_ms,
  ).toBeUndefined();
});

const request = (payload: unknown) =>
  new Request('https://reader.example/api/sync', {
    method: 'POST',
    body: JSON.stringify(payload),
  }) as NextRequest;
const word = (key: string) => ({
  id: `en:${key}`,
  lang: 'en',
  word_key: key,
  word: key,
  state: 'learning',
  hint: 'hint',
  occurrences: [{ sentence: 'first', at: 1 }],
  created_at: 1,
  modified_at: 2,
  deleted_at: null,
});

it('merges vocabulary, rejects malformed entries and pages tied timestamps without losing words', async () => {
  const response = await vocabulary.POST(
    request({ rows: [{ ...word('run'), user_id: 'another' }, word('a,b'), { id: 'invalid' }] }),
  );
  expect(await response.json()).toMatchObject({ rejected: ['invalid'] });
  const get = async (query: string) =>
    (
      await vocabulary.GET(
        new Request(`https://reader.example/api/sync/vocabulary?${query}`) as NextRequest,
      )
    ).json();
  const first = (await get('limit=1')).rows[0];
  expect(first).toMatchObject({ user_id: userId, id: 'en:a,b' });
  const next = await get(
    new URLSearchParams({ since_ts: first.updated_at, since_id: first.id }).toString(),
  );
  expect(next.rows).toMatchObject([{ id: 'en:run', updated_at: first.updated_at }]);
  const update = {
    ...word('run'),
    modified_at: 1,
    state: 'none',
    hint: null,
    occurrences: [{ sentence: 'second', at: 3 }],
  };
  const saved = await (await vocabulary.POST(request({ rows: [update, update] }))).json();
  expect(saved.rows).toMatchObject([{ state: 'learning', hint: 'hint' }]);
  expect(saved.rows[0].occurrences).toHaveLength(2);
});

it('keeps the rest of a vocabulary batch when a word exceeds the index limit', async () => {
  const long = Array.from({ length: 200 }, () => crypto.randomUUID()).join('');
  const saved = await (
    await vocabulary.POST(request({ rows: [word(long), word('valid')] }))
  ).json();
  expect(saved.rejected).toEqual([`en:${long}`]);
  expect(saved.rows).toMatchObject([{ id: 'en:valid' }]);
});

it.each([2, 1000])('preserves independent cursors for a batch with %i fonts', async (count) => {
  const row = { userId, kind: 'settings', replicaId: 's1', updatedAtTs: '002' };
  await db.insert(schema.replicas).values([
    row,
    { ...row, replicaId: 's0', updatedAtTs: '001' },
    ...Array.from({ length: count }, (_, index) => ({
      ...row,
      kind: 'font',
      replicaId: `f${index}`,
      updatedAtTs: '001',
    })),
  ]);
  const response = await replicas.POST(
    request({
      cursors: [
        { kind: 'settings', since: '001' },
        { kind: 'font', since: null },
        { kind: 'dictionary', since: null },
      ],
    }),
  );
  const { results } = await response.json();
  expect(results[0].rows).toMatchObject([{ replica_id: 's1' }]);
  expect(results[1].rows).toHaveLength(count);
  expect(results[2].rows).toEqual([]);
});

describe('POST /api/sync books', () => {
  it('inserts a book the server has never seen and returns it', async () => {
    const { status, body } = await push({ books: [clientBook('a', 1_000)] });

    expect(status).toBe(200);
    expect(body.books).toHaveLength(1);
    expect(body.books[0].book_hash).toBe('a');
    await expect(bookRow('a').then((r) => r?.title)).resolves.toBe('a');
  });

  // An insert stamps updated_at = now() and discards whatever the client sent,
  // so a row's server timestamp is real time from the moment it exists — a
  // second push has to be newer than that, not merely newer than the first push.
  it('takes the client row when it is newer', async () => {
    await push({ books: [clientBook('a', 1_000)] });
    await push({ books: [clientBook('a', Date.now() + 60_000, { title: 'renamed' })] });

    await expect(bookRow('a').then((r) => r?.title)).resolves.toBe('renamed');
  });

  it('keeps the server row when the client is older, and hands the client that row back', async () => {
    await push({ books: [clientBook('a', 5_000, { title: 'server wins' })] });
    const { body } = await push({ books: [clientBook('a', 1_000, { title: 'stale' })] });

    expect(body.books[0].title).toBe('server wins');
    await expect(bookRow('a').then((r) => r?.title)).resolves.toBe('server wins');
  });

  // A page-turn dominates updated_at, so reading_status carries its own clock.
  // The graft must land without touching updated_at, or the date-read library
  // reorders itself on every sync (#4678).
  it('grafts a newer reading_status onto a server row without moving updated_at', async () => {
    await push({ books: [clientBook('a', 5_000)] });
    const before = await bookRow('a');

    await push({
      books: [clientBook('a', 1_000, { readingStatus: 'finished', readingStatusUpdatedAt: 9_000 })],
    });

    const after = await bookRow('a');
    expect(after?.readingStatus).toBe('finished');
    expect(after?.updatedAt).toBe(before?.updatedAt);
    // synced_at is what makes peers re-pull the graft.
    expect(new Date(after!.syncedAt!).getTime()).toBeGreaterThan(
      new Date(before!.syncedAt!).getTime(),
    );
  });

  it('leaves the row alone when the status timestamp moved but the value did not', async () => {
    await push({ books: [clientBook('a', 5_000, { readingStatus: 'reading' })] });
    const before = await bookRow('a');

    await push({
      books: [clientBook('a', 1_000, { readingStatus: 'reading', readingStatusUpdatedAt: 9_000 })],
    });

    expect((await bookRow('a'))?.syncedAt).toBe(before?.syncedAt);
  });

  // Production: POST /api/sync 500ed with books_pkey (23505) because the write
  // path INSERTed a hash the SELECT had not classified as existing. Two copies
  // of the same book in one payload is the deterministic form of that miss —
  // the first never makes it into the lookup map before the second is queued
  // as another insert, and Postgres then rejects the statement.
  it('upserts when the same book_hash is pushed twice in one request', async () => {
    const { status, body } = await push({
      books: [
        clientBook('a', 1_000, { title: 'first' }),
        clientBook('a', 2_000, { title: 'second' }),
      ],
    });

    expect(status).toBe(200);
    expect(body.error).toBeUndefined();
    await expect(bookRow('a').then((r) => r?.title)).resolves.toBe('second');
  });

  // Production 500: the existence SELECT returned no row, then a one-row INSERT
  // hit books_pkey. Two overlapping POSTs of a new hash are the same miss
  // without having to stub the SELECT.
  it('does not 500 when two concurrent pushes insert the same new book', async () => {
    const [left, right] = await Promise.all([
      push({ books: [clientBook('a', 1_000, { title: 'left' })] }),
      push({ books: [clientBook('a', 2_000, { title: 'right' })] }),
    ]);

    expect(left.status).toBe(200);
    expect(right.status).toBe(200);
    expect(left.body.error).toBeUndefined();
    expect(right.body.error).toBeUndefined();
    await expect(bookRow('a')).resolves.toBeTruthy();
  });
});

describe('POST /api/sync book_notes', () => {
  const note = (id: string, updatedAt: number, text: string) => ({
    bookHash: 'a',
    id,
    type: 'annotation',
    text,
    createdAt: updatedAt,
    updatedAt,
  });

  // Two key columns, which the batch read matches as a superset and then narrows
  // in memory — the one place where getting the key wrong would silently merge
  // two different notes.
  it('keys notes on (book_hash, id) rather than book_hash alone', async () => {
    await push({ notes: [note('n1', 1_000, 'first'), note('n2', 1_000, 'second')] });

    const rows = await db
      .select({ id: schema.bookNotes.id, text: schema.bookNotes.text })
      .from(schema.bookNotes)
      .where(eq(schema.bookNotes.userId, userId));

    expect(rows.sort((x, y) => x.id.localeCompare(y.id))).toEqual([
      { id: 'n1', text: 'first' },
      { id: 'n2', text: 'second' },
    ]);
  });
});

describe('POST /api/sync book_configs', () => {
  const config = (bookHash: string, updatedAt: number, progress: [number, number]) => ({
    bookHash,
    updatedAt,
    progress,
    viewSettings: { fontSize: 16 },
  });

  // The client stringifies these before sending and JSON.parses them on the way
  // back. Anything that re-encodes them in between breaks a reader's saved
  // position without any error to show for it.
  it('returns progress and view_settings as the strings the client parses', async () => {
    await push({ configs: [config('a', 1_000, [3, 10])] });

    const body = await pull('type=configs&since=1');

    expect(body.configs).toHaveLength(1);
    expect(typeof body.configs[0].progress).toBe('string');
    expect(JSON.parse(body.configs[0].progress)).toEqual([3, 10]);
    expect(JSON.parse(body.configs[0].view_settings)).toEqual({ fontSize: 16 });
  });

  it('piggybacks the pushed progress onto the books row', async () => {
    await push({ books: [clientBook('a', 1_000)] });
    await push({ configs: [config('a', 2_000, [3, 10])] });

    await expect(bookRow('a').then((r) => r?.progress)).resolves.toEqual([3, 10]);
  });

  it('does not downgrade a books row that is already newer', async () => {
    // Seeded directly: a pushed insert would stamp updated_at = now() and the
    // config written a moment later would then be the newer of the two.
    await db.insert(schema.books).values({
      userId,
      bookHash: 'a',
      format: 'EPUB',
      title: 'a',
      author: 'an author',
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
    });

    await push({ configs: [config('a', 2_000, [3, 10])] });

    await expect(bookRow('a').then((r) => r?.progress)).resolves.toBeNull();
  });
});

describe('POST /api/sync stat_pages', () => {
  const page = (startTime: number, duration: number) => ({
    book_hash: 'a',
    page: 1,
    start_time: startTime,
    duration,
    total_pages: 100,
  });

  const durations = async () =>
    (
      await db
        .select({ duration: schema.statPages.duration })
        .from(schema.statPages)
        .where(eq(schema.statPages.userId, userId))
    ).map((r) => r.duration);

  it('keeps the longer duration for a page event it already has', async () => {
    await push({ statPages: [page(1, 30)] });
    await push({ statPages: [page(1, 12)] });

    await expect(durations()).resolves.toEqual([30]);
  });

  it('takes the longer duration when the incoming one wins', async () => {
    await push({ statPages: [page(1, 12)] });
    await push({ statPages: [page(1, 30)] });

    await expect(durations()).resolves.toEqual([30]);
  });
});
