import pg from 'pg';

/** Creates `werk_app`, a user that row level security applies to, with a database of its own. */
const client = new pg.Client({connectionString: process.argv[2]});
await client.connect();
// Migrations create a role of their own.
await client.query(
  "create role werk_app login createrole createdb password 'werk_app'",
);

await client.query('create database werk_app owner werk_app');
await client.end();
