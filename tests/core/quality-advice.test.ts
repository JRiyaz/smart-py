import { describe, expect, it } from 'vitest';
import { adviceFor } from '../../src/core/quality-advice.js';

describe('adviceFor', () => {
  it('matches exact codes, including pylint message ids', () => {
    expect(adviceFor('PCL-COGNITIVE')).toContain('early returns');
    expect(adviceFor('R0913 too-many-arguments')).toContain('dataclass');
    expect(adviceFor('no-untyped-def')).toContain('annotations');
  });

  it('falls back to rule families for tool codes only', () => {
    expect(adviceFor('B006')).toContain('bugbear');
    expect(adviceFor('E301')).toContain('Blank-line');
    expect(adviceFor('W0123 some-symbol')).toBeUndefined();
  });

  it('has no advice for unknown codes', () => {
    expect(adviceFor('ZZ999')).toBeUndefined();
    expect(adviceFor('SIMPLE')).toBeUndefined();
  });
});
