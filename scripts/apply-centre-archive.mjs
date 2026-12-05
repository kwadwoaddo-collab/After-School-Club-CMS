/** Explicit 0041-only migration; never replays the incomplete historical Drizzle journal. */
import postgres from 'postgres';
import { readFileSync } from 'node:fs';

const mode = process.argv[2];
if (!['--check', '--apply-0041'].includes(mode)) throw new Error('Use --check or --apply-0041');
const url = process.env.CENTRE_ARCHIVE_MIGRATION_URL;
if (!url) throw new Error('CENTRE_ARCHIVE_MIGRATION_URL is required; DATABASE_URL is never used');
const parsed = new URL(url);
if (parsed.hostname !== process.env.CENTRE_ARCHIVE_EXPECTED_HOST || decodeURIComponent(parsed.pathname.slice(1)) !== process.env.CENTRE_ARCHIVE_EXPECTED_DATABASE) {
    throw new Error('Migration target does not match the explicitly expected host and database');
}
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
const connection = postgres(url, { max: 1, connect_timeout: 10, ssl: loopback ? false : 'require' });
try {
    if (mode === '--apply-0041') {
        const ddl = readFileSync(new URL('../drizzle/0041_centre_archive.sql', import.meta.url), 'utf8');
        if (/\b(DROP|TRUNCATE|DELETE)\b/i.test(ddl)) throw new Error('Only additive migration SQL is allowed');
        await connection.begin(async tx => {
            await tx`SET LOCAL lock_timeout = '3s'`;
            await tx`SET LOCAL statement_timeout = '15s'`;
            await tx`SET LOCAL search_path = public`;
            await tx.unsafe(ddl);
        });
    }
    const columns = await connection`
        SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'centres'
          AND column_name IN ('archived_at','archived_by','archive_reason')`;
    const expected = { archived_at: 'timestamp with time zone', archived_by: 'uuid', archive_reason: 'character varying' };
    if (columns.length !== 3 || !columns.every(c => c.data_type === expected[c.column_name] && c.is_nullable === 'YES')) {
        throw new Error('0041 column verification failed; do not deploy');
    }
    console.log(`0041 ${mode === '--check' ? 'verified' : 'applied and verified'}: three nullable columns; historical journal untouched`);
} finally {
    await connection.end();
}
