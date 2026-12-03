import { describe, expect, it } from 'vitest';
import { QUALITY_TOOLS, ruffFormatArgs } from '../../src/core/quality-tools.js';

describe('ruff', () => {
  it('reads JSON output into zero-based issues with severity and docs', () => {
    const stdout = JSON.stringify([
      { code: 'F401', message: 'unused', url: 'https://docs/F401', location: { row: 2, column: 8 }, end_location: { row: 2, column: 12 } },
      { code: 'E902', message: 'bad', location: { row: 1, column: 1 } },
      { code: null, message: 'invalid syntax', location: { row: 3, column: 1 } },
    ]);
    expect(QUALITY_TOOLS.ruff.parse(stdout)).toEqual([
      { source: 'ruff', code: 'F401', message: 'unused', severity: 'warning', line: 1, column: 7, endLine: 1, endColumn: 11, docUrl: 'https://docs/F401' },
      { source: 'ruff', code: 'E902', message: 'bad', severity: 'error', line: 0, column: 0 },
      { source: 'ruff', code: 'syntax-error', message: 'invalid syntax', severity: 'error', line: 2, column: 0 },
    ]);
    expect(QUALITY_TOOLS.ruff.parse('  ')).toEqual([]);
    expect(() => QUALITY_TOOLS.ruff.parse('{}')).toThrow(TypeError);
  });

  it('builds stdin check and format arguments, including a one-based range', () => {
    expect(QUALITY_TOOLS.ruff.buildArgs(['--select', 'E'], 'a.py')).toEqual([
      'check', '--select', 'E', '--output-format', 'json', '--stdin-filename', 'a.py', '-',
    ]);
    expect(ruffFormatArgs(['--line-length', '99'], 'a.py')).toEqual(['format', '--line-length', '99', '--stdin-filename', 'a.py', '-']);
    expect(ruffFormatArgs([], 'a.py', { startLine: 0, startColumn: 4, endLine: 2, endColumn: 0 })).toEqual([
      'format', '--range', '1:5-3:1', '--stdin-filename', 'a.py', '-',
    ]);
  });
});

describe('flake8', () => {
  it('parses the custom format and ignores unrelated lines', () => {
    const stdout = '3:5:E501:line too long\r\n1:0:E999:SyntaxError: bad\nnoise\n4:1:CCR001:Cognitive complexity is too high (3 > 2)\n';
    expect(QUALITY_TOOLS.flake8.parse(stdout)).toEqual([
      { source: 'flake8', code: 'E501', message: 'line too long', severity: 'warning', line: 2, column: 4 },
      { source: 'flake8', code: 'E999', message: 'SyntaxError: bad', severity: 'error', line: 0, column: 0 },
      { source: 'flake8', code: 'CCR001', message: 'Cognitive complexity is too high (3 > 2)', severity: 'warning', line: 3, column: 0 },
    ]);
  });

  it('reads the buffer from stdin', () => {
    expect(QUALITY_TOOLS.flake8.buildArgs(['--max-line-length=99'], 'a.py')).toEqual([
      '--max-line-length=99', '--format=%(row)d:%(col)d:%(code)s:%(text)s', '--stdin-display-name', 'a.py', '-',
    ]);
  });
});

describe('pylint', () => {
  it('maps message types to severities and links the message docs', () => {
    const stdout = JSON.stringify([
      { type: 'refactor', symbol: 'too-many-branches', message: 'Too many branches (13/10)', 'message-id': 'R0912', line: 4, column: 0, endLine: 4, endColumn: 7 },
      { type: 'error', symbol: 'undefined-variable', message: 'Undefined', 'message-id': 'E0602', line: 9, column: 2, endLine: null, endColumn: null },
      { type: 'warning', symbol: 'unused-argument', message: 'Unused', 'message-id': 'W0613', line: 1, column: 1 },
    ]);
    const [branches, undefinedName, unused] = QUALITY_TOOLS.pylint.parse(stdout);
    expect(branches).toMatchObject({
      code: 'R0912 too-many-branches', severity: 'info', line: 3, column: 0, endLine: 3, endColumn: 7,
      docUrl: 'https://pylint.readthedocs.io/en/stable/user_guide/messages/refactor/too-many-branches.html',
    });
    expect(undefinedName).toMatchObject({ severity: 'error', line: 8, column: 2 });
    expect(undefinedName).not.toHaveProperty('endLine');
    expect(unused?.severity).toBe('warning');
    expect(QUALITY_TOOLS.pylint.buildArgs(['--max-args=5'], 'a.py')).toEqual([
      '--max-args=5', '--output-format=json', '--from-stdin', 'a.py',
    ]);
  });
});

describe('mypy', () => {
  it('parses errors, notes and lines without a code or column', () => {
    const stdout = [
      'C:\\proj\\a.py:3:5: error: Missing return  [return]',
      'a.py:4: note: See docs',
      'a.py:5:1: warning: Careless',
      'Found something',
    ].join('\n');
    expect(QUALITY_TOOLS.mypy.parse(stdout)).toEqual([
      {
        source: 'mypy', code: 'return', message: 'Missing return', severity: 'error', line: 2, column: 4,
        docUrl: 'https://mypy.readthedocs.io/en/stable/error_code_list.html#code-return',
      },
      { source: 'mypy', code: 'note', message: 'See docs', severity: 'info', line: 3, column: 0 },
      { source: 'mypy', code: 'warning', message: 'Careless', severity: 'warning', line: 4, column: 0 },
    ]);
  });

  it('analyses the saved file instead of stdin', () => {
    expect(QUALITY_TOOLS.mypy.stdin).toBe(false);
    expect(QUALITY_TOOLS.mypy.buildArgs(['--strict'], 'a.py').at(-1)).toBe('a.py');
  });
});
