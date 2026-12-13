import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { schema, withDb } from '@/libs/db';
import { POST } from '@/app/api/share/create/route';
import { resolveActiveShare } from '@/libs/shareServer';
import deleteHandler from '@/pages/api/storage/delete';
import { objectExists, deleteObject } from '@/utils/object';

const userId = randomUUID();
const otherId = randomUUID();
const bookHash = 'a'.repeat(32);
const folder = `${userId}/Readest/Books/${bookHash}`;
const fileKey = `${folder}/${bookHash}.epub`;

vi.mock('@/libs/auth/verify', () => ({
  validateUserAndToken: async () => ({ user: { id: userId }, token: 'tok' }),
}));
vi.mock('@/utils/cors', () => ({ corsAllMethods: {}, runMiddleware: async () => {} }));
vi.mock('@/utils/object', () => ({ objectExists: vi.fn(async () => true), deleteObject: vi.fn() }));

beforeAll(async () => {
  await withDb((db) =>
    db.insert(schema.user).values(
      [userId, otherId].map((id) => ({
        id,
        name: 'Reader',
        email: `${id}@example.test`,
        emailVerified: false,
      })),
    ),
  );
});
beforeEach(async () => {
  vi.clearAllMocks();
  await withDb((db) => db.delete(schema.files).where(eq(schema.files.userId, userId)));
});
afterAll(async () => {
  for (const id of [userId, otherId])
    await withDb((db) => db.delete(schema.user).where(eq(schema.user.id, id)));
});

const share = () =>
  POST(
    new Request('https://reader.example/api/share/create', {
      method: 'POST',
      body: JSON.stringify({ bookHash, expirationDays: 7, title: 'Book', format: 'EPUB' }),
    }),
  );

it('excludes synced book data when creating and resolving a share', async () => {
  await withDb((db) =>
    db.insert(schema.files).values(
      ['audio.mp3', 'audio.json'].map((name) => ({
        userId,
        bookHash,
        fileKey: `${folder}/tts/${name}`,
        fileSize: 5,
      })),
    ),
  );
  expect((await share()).status).toBe(409);
  await withDb((db) =>
    db.insert(schema.files).values({ userId, bookHash, fileKey, fileSize: 100 }),
  );
  const response = await share();
  expect(response.status).toBe(200);
  expect(objectExists).toHaveBeenCalledWith(fileKey);
  const { token } = await response.json();
  expect(await withDb((db) => resolveActiveShare(db, token))).toMatchObject({
    ok: true,
    share: { bookFileKey: fileKey },
  });
});

const remove = async (fileKey: string) => {
  const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await deleteHandler(
    { method: 'DELETE', headers: {}, query: { fileKey } } as unknown as NextApiRequest,
    response as unknown as NextApiResponse,
  );
  return response.status.mock.calls[0]![0];
};

it('deletes a hash-named file only within its owner, book and extension', async () => {
  await withDb((db) =>
    db.insert(schema.files).values([
      { userId, bookHash, fileKey, fileSize: 100 },
      { userId, bookHash, fileKey: `${folder}/cover.png`, fileSize: 10 },
      { userId: otherId, bookHash, fileKey: fileKey.replace(userId, otherId), fileSize: 100 },
    ]),
  );
  expect(await remove(`${folder}/Title.pdf`)).toBe(404);
  expect(await remove(`${userId}/Other/${bookHash}/Title.epub`)).toBe(404);
  expect(deleteObject).not.toHaveBeenCalled();
  expect(await remove(`${folder}/Title.epub`)).toBe(200);
  expect(deleteObject).toHaveBeenCalledWith(fileKey);
  expect(await remove(`${folder}/cover.png`)).toBe(200);
  expect(await remove(`${folder}/Title.epub`)).toBe(404);
  expect(deleteObject).toHaveBeenCalledTimes(2);
});
