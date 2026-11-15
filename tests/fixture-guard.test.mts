// Run with: node --test tests/fixture-guard.test.mts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectionPort, refuseConnection } from './fixture-guard.mts';

const conn = (server: string) => `${server};Database=DisalabData;User Id=sa;Password=x;Encrypt=false;TrustServerCertificate=true`;

test('ports 14331 and 14339 are accepted', () => {
  assert.equal(refuseConnection(conn('Server=127.0.0.1,14331')), null);
  assert.equal(refuseConnection(conn('Server=127.0.0.1,14339')), null);
});

test('ports outside 14331 to 14339 are refused', () => {
  for (const port of [1433, 14330, 14340]) {
    assert.equal(refuseConnection(conn(`Server=127.0.0.1,${port}`)), `refused: port ${port} is not a scratch port (14331 to 14339)`);
  }
});

test('a connection string with no port is refused', () => {
  for (const c of [conn('Server=127.0.0.1'), conn('Server=localhost'), conn('Server=127.0.0.1:14331'), 'Database=DisalabData', 'garbage']) {
    assert.match(refuseConnection(c) ?? '', /^refused: CDR_FIXTURE_DB must name the port/, c);
  }
});

test('a missing connection string is refused', () => {
  assert.notEqual(refuseConnection(undefined), null);
  assert.notEqual(refuseConnection(''), null);
});

test('both forms are read: Server= and Data Source=, any case and spacing', () => {
  assert.equal(connectionPort(conn('Server=127.0.0.1,14331')), 14331);
  assert.equal(connectionPort(conn('Data Source=127.0.0.1,14332')), 14332);
  assert.equal(connectionPort(conn(' data  source = localhost , 14333 ')), 14333);
  assert.equal(connectionPort(conn('SERVER=localhost,1433')), 1433);
  assert.equal(refuseConnection(conn('Data Source=127.0.0.1,14335')), null);
  assert.notEqual(refuseConnection(conn('Data Source=127.0.0.1,1433')), null);
});

test('only the server key is read, not a port written elsewhere', () => {
  assert.equal(connectionPort('Server=127.0.0.1,1433;Application Name=x,14331'), 1433);
  assert.equal(connectionPort('Application Name=a,14331;Server=127.0.0.1'), null);
});

test('a string that names the server twice is refused', () => {
  assert.equal(connectionPort('Server=127.0.0.1,14331;Server=127.0.0.1,1433'), null);
  assert.notEqual(refuseConnection('Server=127.0.0.1,14331;Data Source=127.0.0.1,1433;Database=x'), null);
  // Other names a driver reads for the server count too.
  assert.notEqual(refuseConnection('Server=127.0.0.1,14331;Address=127.0.0.1,1433;Database=x'), null);
  assert.notEqual(refuseConnection('Server=127.0.0.1,14331;Network Address=127.0.0.1,1433;Database=x'), null);
});

test('a separate port key is refused, even when it agrees', () => {
  const msg = 'refused: a separate port key is not accepted; write the port as Server=host,port';
  assert.equal(refuseConnection('Server=h,14331;Port=1433'), msg);
  assert.equal(refuseConnection('Server=h,14331; PORT = 14331'), msg);
  assert.equal(refuseConnection(conn('Server=h,14331') + ';port=14331'), msg);
  // The two accepted forms are still accepted.
  assert.equal(refuseConnection(conn('Server=h,14331')), null);
  assert.equal(refuseConnection(conn('Data Source=h,14339')), null);
});
