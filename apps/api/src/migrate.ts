import { connect, migrate } from '@toagis/core';

const url = process.env.TOAGIS_DATABASE_URL;
if (!url) throw new Error('TOAGIS_DATABASE_URL is required');
const db = await connect(url);
const applied = await migrate(db);
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'The database is up to date.');
await db.close();
