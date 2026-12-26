// Restoring one database from a custom-format dump so that it comes back usable: with the owner and the database-level grants it
// had, and with every object still owned by the role that owned it. A database restored as the superuser's property looks fine
// and is useless, because each system signs in as its own role.
//
// `run(args, { input })` runs a PostgreSQL client program next to the server, with `input` (a file descriptor) on its standard
// input, and returns { status, stdout }. restore.mjs does that through Docker Compose; the test does it in a container of its own.

/** The statements about the database itself (owner, grants) that the dump carries, rewritten for the target name. */
export function databaseStatements(sql, target) {
  const out = [];
  for (const line of sql.split(/\r?\n/)) {
    const m = line.match(/^((?:ALTER DATABASE|(?:GRANT|REVOKE) .+? ON DATABASE) )("?)[A-Za-z0-9_]+\2( (?:OWNER TO|TO|FROM) .+;)$/);
    if (m) out.push(`${m[1]}${target}${m[3]}`);
  }
  return out;
}

export function restoreDatabase({ run, open, close, db }) {
  if (!/^[a-z0-9_]+$/.test(db)) throw new Error(`"${db}" is not a plain database name.`);
  const feed = (args) => {
    const input = open();
    try {
      return run(args, { input });
    } finally {
      close(input);
    }
  };
  const psql = (text) => run(['psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', text], {});

  // Read the dump before touching anything: a file that cannot be read must not cost the database it was meant to replace.
  const header = feed(['pg_restore', '--create', '--schema-only', '-f', '-']);
  if (header.status !== 0) return { status: header.status ?? 1, step: 'read the dump' };
  for (const text of [`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`, `CREATE DATABASE ${db}`, ...databaseStatements(header.stdout, db)]) {
    const r = psql(text);
    if (r.status !== 0) return { status: r.status ?? 1, step: text };
  }
  const r = feed(['pg_restore', '-U', 'postgres', '-d', db]);
  return { status: r.status ?? 1, step: 'restore the contents' };
}
