import { and, eq, inArray, sql } from 'drizzle-orm';
import { type Db, schema } from '@/libs/db';
import { mergeEntries } from '@/services/vocabulary/entry';
import { entryToRow, rowToEntry, type VocabularyRow } from '@/services/vocabulary/wire';

const words = schema.vocabulary;

export const vocabularyColumns = {
  user_id: words.userId,
  id: words.id,
  lang: words.lang,
  word_key: words.wordKey,
  word: words.word,
  state: words.state,
  hint: words.hint,
  occurrences: words.occurrences,
  created_at: words.createdAt,
  modified_at: words.modifiedAt,
  deleted_at: words.deletedAt,
  updated_at: words.updatedAt,
};

const rowTooLarge = (error: unknown) =>
  error instanceof Error && (error.cause as { code?: string } | undefined)?.code === '54000';

export const saveVocabularyRows = async (
  db: Db,
  userId: string,
  incoming: VocabularyRow[],
): Promise<{ rows: VocabularyRow[]; rejected: string[]; error: string | null }> => {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`);
      const stored = await tx
        .select(vocabularyColumns)
        .from(words)
        .where(
          and(
            eq(words.userId, userId),
            inArray(
              words.id,
              incoming.map((row) => row.id),
            ),
          ),
        );
      const merged = new Map((stored as VocabularyRow[]).map((row) => [row.id, row]));
      for (const row of incoming) {
        const prior = merged.get(row.id);
        const entry = rowToEntry(row);
        merged.set(row.id, entryToRow(prior ? mergeEntries(rowToEntry(prior), entry) : entry));
      }
      const values = [...merged.values()].map((row) => ({
        userId,
        id: row.id,
        lang: row.lang,
        wordKey: row.word_key,
        word: row.word,
        state: row.state,
        hint: row.hint,
        occurrences: row.occurrences,
        createdAt: row.created_at,
        modifiedAt: row.modified_at,
        deletedAt: row.deleted_at,
        updatedAt: sql`statement_timestamp()`,
      }));
      const upsert = (batch: typeof values) =>
        tx.transaction((savepoint) =>
          savepoint
            .insert(words)
            .values(batch)
            .onConflictDoUpdate({
              target: [words.userId, words.id],
              set: {
                word: sql`excluded.word`,
                state: sql`excluded.state`,
                hint: sql`excluded.hint`,
                occurrences: sql`excluded.occurrences`,
                createdAt: sql`excluded.created_at`,
                modifiedAt: sql`excluded.modified_at`,
                deletedAt: sql`excluded.deleted_at`,
                updatedAt: sql`excluded.updated_at`,
              },
            })
            .returning(vocabularyColumns),
        );
      const rows: VocabularyRow[] = [];
      const rejected: string[] = [];
      try {
        rows.push(...((await upsert(values)) as VocabularyRow[]));
      } catch (error) {
        if (!rowTooLarge(error)) throw error;
        for (const row of values) {
          try {
            rows.push(...((await upsert([row])) as VocabularyRow[]));
          } catch (failure) {
            if (!rowTooLarge(failure)) throw failure;
            rejected.push(row.id);
          }
        }
      }
      return { rows, rejected, error: null };
    });
  } catch (error) {
    console.error('save vocabulary failed', error);
    return { rows: [], rejected: [], error: 'Failed to save vocabulary' };
  }
};
