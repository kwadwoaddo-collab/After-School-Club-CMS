import { assertTestDatabaseIsolation } from './src/lib/test-database-isolation';
// Never read .env or fall back to the application's configured database.
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is required');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
assertTestDatabaseIsolation(process.env);
