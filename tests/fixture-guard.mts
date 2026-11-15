// Checks that keep the fixture generator off any server but a scratch one.
//
// The generator drops and creates databases named like a real source. This machine holds
// restored sources under those names, so a wrong connection string must never reach them.

/** The ports a scratch SQL Server may use here. */
export const SCRATCH_PORTS = { from: 14331, to: 14339 };

/** The table the generator creates in each database it makes. Only those may be dropped. */
export const MARKER_TABLE = 'cdr_source_fixture_marker';

/** Keys a SQL Server connection string may use for the server. All are read, so none slips by. */
const SERVER_KEYS = ['server', 'data source', 'address', 'addr', 'network address'];

/**
 * The port named in a connection string of the form `Server=host,port;...` or
 * `Data Source=host,port;...`, or null when it names none. Keys ignore case and spaces.
 * A string that names the server twice gives null, since a driver may read either one.
 */
export function connectionPort(connection: string): number | null {
  const servers = connection
    .split(';')
    .filter((part) => part.includes('='))
    .filter((part) => {
      const key = part.slice(0, part.indexOf('=')).trim().toLowerCase().replace(/\s+/g, ' ');
      return SERVER_KEYS.includes(key);
    });
  if (servers.length !== 1) return null;
  const value = servers[0]!.slice(servers[0]!.indexOf('=') + 1).trim();
  const m = /^[^,]+,\s*(\d{1,5})\s*$/.exec(value);
  return m ? Number(m[1]) : null;
}

/** True when the string has a `port` key, in any case and with any spacing. */
export function hasPortKey(connection: string): boolean {
  return connection
    .split(';')
    .filter((part) => part.includes('='))
    .some((part) => part.slice(0, part.indexOf('=')).trim().toLowerCase() === 'port');
}

/** Null when the generator may use this connection, else a one-line reason. */
export function refuseConnection(connection: string | undefined): string | null {
  if (!connection) return 'set CDR_FIXTURE_DB to the scratch server connection string';
  if (hasPortKey(connection)) {
    return 'refused: a separate port key is not accepted; write the port as Server=host,port';
  }
  const port = connectionPort(connection);
  if (port === null) {
    return 'refused: CDR_FIXTURE_DB must name the port, as Server=host,port (a scratch server uses 14331 to 14339)';
  }
  if (port < SCRATCH_PORTS.from || port > SCRATCH_PORTS.to) {
    return `refused: port ${port} is not a scratch port (14331 to 14339)`;
  }
  return null;
}

/**
 * Whether the generator may drop and recreate one database, from what the query returned.
 * `db` is the id of the database, or null when there is none. `marker` is the id of the marker
 * table in it, or null when it has none. Only a database that does not exist, or one that exists
 * and has the marker (a number), may go. Anything else is refused, so a changed query that
 * returns the wrong column name refuses instead of dropping.
 */
export function mayDrop(found: { db?: unknown; marker?: unknown }): boolean {
  if (found.db === null) return true;
  return typeof found.db === 'number' && typeof found.marker === 'number';
}
