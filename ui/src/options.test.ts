import { fromOptions, problems, toOptions } from './options';

const empty = { dataDb: '', globalDb: '', dictDb: '' };

describe('database name options', () => {
  it('accepts empty fields and plain names', () => {
    expect(problems(empty)).toEqual({});
    expect(problems({ dataDb: 'Data_1', globalDb: 'G', dictDb: 'a'.repeat(64) })).toEqual({});
  });

  it('names each wrong field with its message key', () => {
    expect(problems({ dataDb: 'a-b', globalDb: 'ok', dictDb: 'a'.repeat(65) }))
      .toEqual({ dataDb: 'problem.dbName', dictDb: 'problem.dbName' });
    expect(problems({ ...empty, globalDb: "x'; DROP" })).toEqual({ globalDb: 'problem.dbName' });
  });

  it('sends only the fields that were filled in, trimmed', () => {
    expect(toOptions({ dataDb: ' D1 ', globalDb: '', dictDb: 'K' })).toEqual({ dataDb: 'D1', dictDb: 'K' });
    expect(toOptions(empty)).toEqual({});
  });

  it('reads a stored run back into the form and ignores keys it does not know', () => {
    expect(fromOptions({ dataDb: 'D1', other: 'x' })).toEqual({ dataDb: 'D1', globalDb: '', dictDb: '' });
    expect(fromOptions({})).toEqual(empty);
  });

  it('leaves an empty field out', () => expect(toOptions({ dataDb: '', globalDb: 'G1', dictDb: '' })).toEqual({ globalDb: 'G1' }));
  it('reports a name with a space', () => expect(problems({ dataDb: 'a b', globalDb: '', dictDb: '' })).toEqual({ dataDb: 'problem.dbName' }));
});
