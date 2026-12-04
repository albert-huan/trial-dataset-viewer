// test/unit/fixtureSmoke.test.ts
// Verifies that tiny.sas7bdat exists and is non-empty.
// This is the CI "can we even read a fixture" gate —
// deeper integration tests continue to run locally.

import * as fs from 'fs';
import * as path from 'path';

describe('CI fixtures', () => {
  const fixturePath = path.join(__dirname, '..', 'fixtures', 'tiny.sas7bdat');

  it('tiny.sas7bdat exists and is non-empty', () => {
    expect(fs.existsSync(fixturePath)).toBe(true);
    const stat = fs.statSync(fixturePath);
    expect(stat.size).toBeGreaterThan(0);
  });

  it('tiny.sas7bdat is at least 100 bytes (not an empty stub)', () => {
    const stat = fs.statSync(path.join(__dirname, '..', 'fixtures', 'tiny.sas7bdat'));
    expect(stat.size).toBeGreaterThan(100);
  });
});
