import type { Db } from '@/libs/db';
import {
  booksWithFilename,
  findLinkCandidates,
  hasBook,
  insertDocumentLink,
  linkedBookHash,
  moveCrosspointNotes,
} from '@/libs/crosspointQueries';
import type { BookFormat } from '@/types/book';
import { isAbsEbook } from '@/utils/audiobook';
import { md5 } from 'js-md5';
import { NextResponse } from 'next/server';

// Server side of the CrossPoint SD plugin (routes under /api/crosspoint). A
// reader links to an account with a device code, then authenticates every
// request with its own key: as a Bearer token from the plugin's catalog and
// events, and as the KOReader Sync password from the reader's built-in KOSync
// client. The key alone identifies the device, so the KOSync username (the
// account email) is only a label and survives an email change.

export const BOOK_HASH = /^[0-9a-f]{32}$/;

// Page count for books no Readest app has paginated yet: whole percents.
export const PERCENT_PAGES = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

const toHex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

export const newSecret = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

export const sha256Hex = async (text: string) =>
  toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

/** What crosspoint_devices stores for a key: sha256 of its md5 hex, the form KOSync clients send. */
export const hashDeviceKey = (key: string) => sha256Hex(md5(key));

// The md5 hex of the device key. KOSync clients send it as x-auth-key, and
// CrossPoint also sends the key as the HTTP Basic password; the catalog and
// events send the key itself as a Bearer token.
const readKeyMd5 = (headers: Headers) => {
  const keyMd5 = headers.get('x-auth-key');
  if (keyMd5) return keyMd5.toLowerCase();
  const [, scheme, value] = headers.get('authorization')?.match(/^(\w+) (.+)$/) ?? [];
  if (!scheme || !value) return null;
  if (/^bearer$/i.test(scheme)) return md5(value);
  if (!/^basic$/i.test(scheme)) return null;
  try {
    const decoded = atob(value);
    const sep = decoded.indexOf(':');
    return sep >= 0 ? md5(decoded.slice(sep + 1)) : null;
  } catch {
    return null;
  }
};

/** The user id a CrossPoint request authenticates as, or the error response to send. */
export const authenticateDevice = async (
  request: Request,
  userIdForKeyHash: (keyHash: string) => Promise<string | null>,
): Promise<string | NextResponse> => {
  const keyMd5 = readKeyMd5(request.headers);
  if (!keyMd5) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  try {
    const userId = await userIdForKeyHash(await sha256Hex(keyMd5));
    if (userId) return userId;
  } catch {
    // An outage is not a wrong key: the reader must not ask the user to sign in again.
    return NextResponse.json({ message: 'Could not check the key' }, { status: 500 });
  }
  return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
};

// A reader's KOSync document id is the partial MD5 of its file. CrossPoint's
// "Optimize EPUB" upload rewrites a book, and an ebook streamed from
// Audiobookshelf is keyed by its abs:// path rather than its bytes, so the
// copy's id matches no Readest book. Its first progress upload links it to
// the library book by title and author (sent with KOSync "Send metadata");
// later syncs and reading sessions follow the link. Both helpers report a
// database error, like a query, so a route never syncs a linked copy under its
// own id instead.

interface Link {
  bookHash: string | null;
  error: unknown;
}

const NO_LINK: Link = { bookHash: null, error: null };

const recent = (book: { updated_at?: unknown }) => Date.parse(String(book.updated_at)) || 0;

const saveLink = async (
  db: Db,
  userId: string,
  document: string,
  bookHash: string,
): Promise<Link> => {
  try {
    // The reader syncs clippings before progress, so the copy's first clippings
    // were saved under its own id. They move before the link is saved: once
    // linked, the copy's id is never read again, so a failed move fails this
    // sync and the next one tries again.
    await moveCrosspointNotes(db, userId, document, bookHash);
    await insertDocumentLink(db, userId, document, bookHash);
    return { bookHash, error: null };
  } catch (error) {
    return { bookHash: null, error };
  }
};

/**
 * The library book a reader's document is (null if none, or if it is the
 * book's own id): a linked copy, or the book imported under the file name it
 * is the md5 of. A reader set to match documents by file name sends that, as
 * KOReader does, and its first request links it.
 */
export const resolveDocument = async (db: Db, userId: string, document: string): Promise<Link> => {
  let named: Awaited<ReturnType<typeof booksWithFilename>>;
  try {
    const linked = await linkedBookHash(db, userId, document);
    if (linked) return { bookHash: linked, error: null };
    if (await hasBook(db, userId, document)) return NO_LINK;
    named = await booksWithFilename(db, userId);
  } catch (error) {
    return { bookHash: null, error };
  }
  const [book] = named
    .filter((b) => typeof b.original_filename === 'string' && md5(b.original_filename) === document)
    .sort((a, b) => recent(b) - recent(a));
  return book ? saveLink(db, userId, document, book.book_hash) : NO_LINK;
};

// The books row stores metadata as a JSON string.
export const parseMetadata = (value: unknown) => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
};

const normalizeText = (value: unknown) =>
  typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase() : '';

export interface LibraryBook {
  book_hash: string;
  title: string;
  author: string;
  metadata: unknown;
}

// Commas and parentheses were PostgREST or() syntax, and %, *, \ and " are
// pattern or quoting characters: each becomes a one-character wildcard. The
// exact comparison happens in pickByTitle.
const titlePattern = (title: string) => title.trim().replace(/[,()%*\\"]/g, '_');

/**
 * Of the candidate books, the EPUB or Audiobookshelf ebook a reader's copy
 * titled `title` by `authors` is. When titles collide, the book must also
 * share the copy's first author, and of several such books (the same book
 * imported twice, another edition) the most recently read one wins.
 */
const pickByTitle = (
  books: Awaited<ReturnType<typeof findLinkCandidates>>,
  title: unknown,
  authors: unknown,
) => {
  const wanted = normalizeText(title);
  // An Audiobookshelf audiobook of the same title is not the copy's book.
  let matches = books.filter(
    (book) =>
      (book.format === 'EPUB' ||
        isAbsEbook({
          format: book.format as BookFormat,
          metadata: parseMetadata(book.metadata),
        })) &&
      (normalizeText(book.source_title) === wanted || normalizeText(book.title) === wanted),
  );
  // The reader joins every dc:creator with ", "; Readest lists a book's
  // authors with ", ", " and ", " & " or "、" between them.
  const author = normalizeText(authors).split(', ')[0];
  const firstAuthor = (book: (typeof matches)[number]) =>
    normalizeText(book.author).split(/, | and | & |、/)[0];
  if (matches.length > 1) {
    matches = author ? matches.filter((book) => firstAuthor(book) === author) : [];
  }
  return matches.sort((a, b) => recent(b) - recent(a))[0] ?? null;
};

/** The library book a reader's book titled `title` by `authors` is, or null. */
export const findBookByTitle = async (
  db: Db,
  userId: string,
  title: unknown,
  authors: unknown,
): Promise<{ book: LibraryBook | null; error: unknown }> => {
  if (!normalizeText(title)) return { book: null, error: null };
  try {
    const data = await findLinkCandidates(db, userId, titlePattern(String(title)));
    const book = pickByTitle(data, title, authors);
    return {
      book: book && {
        book_hash: book.book_hash,
        title: book.title ?? '',
        author: book.author ?? '',
        metadata: book.metadata,
      },
      error: null,
    };
  } catch (error) {
    return { book: null, error };
  }
};

/**
 * Links a copy to the library EPUB or Audiobookshelf ebook with its title
 * (pickByTitle). No book when the copy is Readest's own file or none fits.
 */
export const linkCopy = async (
  db: Db,
  userId: string,
  document: string,
  metadata: unknown,
): Promise<Link> => {
  const { title, authors } = (metadata ?? {}) as Record<string, unknown>;
  if (!normalizeText(title)) return NO_LINK;
  let data: Awaited<ReturnType<typeof findLinkCandidates>>;
  try {
    data = await findLinkCandidates(db, userId, titlePattern(String(title)), document);
  } catch (error) {
    return { bookHash: null, error };
  }
  if (data.some((book) => book.book_hash === document)) return NO_LINK;
  const book = pickByTitle(data, title, authors);
  return book ? saveLink(db, userId, document, book.book_hash) : NO_LINK;
};

/** A book config's `[current, total]` progress, stored as a JSON string. */
export const parseConfigProgress = (value: unknown): [number, number] | null => {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'number' &&
      typeof parsed[1] === 'number' &&
      parsed[1] > 0
      ? [parsed[0], parsed[1]]
      : null;
  } catch {
    return null;
  }
};
