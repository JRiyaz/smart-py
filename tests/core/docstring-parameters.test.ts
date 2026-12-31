import { expect, it } from 'vitest';
import { collectDocstringHints, planDocstringFixes, type DocstringFix } from '../../src/core/docstring-parameters.js';
import { withAst } from '../helpers/ast.js';

function edits(source: string, label: string, eol = '\n') {
  const start = source.indexOf(label);
  return withAst(source, (root) => planDocstringFixes(root, source, start, start, eol, '    '));
}

function messages(source: string, eol = '\n') {
  return withAst(source, (root) => collectDocstringHints(root, source, eol).map((hint) => ({
    name: source.slice(hint.start, hint.end), message: hint.message,
  })));
}

function apply(source: string, fix: DocstringFix | undefined): string {
  if (!fix) throw new Error('Expected a docstring edit');
  return source.slice(0, fix.start) + fix.text + source.slice(fix.end);
}

it('marks real parameters and generates a typed template without guessing types', async () => {
  const source = [
    'class Client:',
    '    @classmethod',
    '    async def open(',
    '        # The receiver is intentionally undocumented',
    '        cls, host: str, /, *args: int, debug=False, **kwargs: object,',
    '    ):',
    '        # Keep this comment',
    '        return host',
  ].join('\n');
  expect((await messages(source)).map(({ name }) => name)).toEqual(['host', 'args', 'debug', 'kwargs']);
  const [fix] = await edits(source, 'host:');
  expect(fix?.title).toBe('Create docstring with all parameters');
  const updated = apply(source, fix);
  expect(updated).toContain([
    '        # Keep this comment',
    '        """Describe this function.',
    '',
    '        Args:',
    '            host (str): Describe host.',
    '            *args (int): Describe *args.',
    '            debug: Describe debug.',
    '            **kwargs (object): Describe **kwargs.',
    '        """',
    '        return host',
  ].join('\n'));
  expect(await messages(updated)).toEqual([]);
});

it('offers individual and bulk additions without touching existing descriptions or later sections', async () => {
  const source = [
    'def read(path: str, limit: int, verbose):',
    '    """Read data.',
    '',
    '    Args:',
    '        path (str): The input path.',
    '            It can be relative.',
    '',
    '    Returns:',
    '        The original data.',
    '    """',
    '    return path',
  ].join('\r\n');
  expect((await messages(source, '\r\n')).map(({ name }) => name)).toEqual(['limit', 'verbose']);
  const [one, all] = await edits(source, 'limit:', '\r\n');
  expect(one?.title).toBe("Add 'limit' to docstring");
  expect((await messages(apply(source, one), '\r\n')).map(({ name }) => name)).toEqual(['verbose']);
  expect(all?.title).toBe('Add all missing parameters to docstring');
  const updated = apply(source, all);
  expect(updated).toContain('It can be relative.\r\n        limit (int): Describe limit.\r\n        verbose: Describe verbose.\r\n\r\n    Returns:');
  expect(await messages(updated, '\r\n')).toEqual([]);
});

it('replaces only the mismatched type, not the signature or the description', async () => {
  const source = [
    'def load(value: Literal["a): b"], records: list["Row"], count: int = 0, flag=False):',
    '    """Load data.',
    '',
    '    Args:',
    '        value (Literal["c): d"], optional): Preserve this description.',
    '        records (list[ "Row" ]): The records.',
    '        count (int, optional): The count.',
    '        flag (bool): A flag without a signature annotation.',
    '    """',
    '    return value',
  ].join('\n');
  expect(await messages(source)).toEqual([{ name: 'value', message: expect.stringContaining('differs from the signature type') }]);
  const [fix] = await edits(source, 'value:');
  expect(fix?.title).toBe("Update docstring type for 'value'");
  const updated = apply(source, fix);
  expect(updated).toBe(source.replace('Literal["c): d"]', 'Literal["a): b"]'));
  expect(await messages(updated)).toEqual([]);
  expect(await edits(source, 'records:')).toEqual([]);
});

it('adds an Args section to a summary-only docstring or ahead of other Google sections', async () => {
  const summary = "def f(arg: 'Widget'):\n    'Keep this summary.'\n    return arg";
  const [fix] = await edits(summary, 'arg:');
  expect(apply(summary, fix)).toContain("'''Keep this summary.\n\n    Args:\n        arg (Widget): Describe arg.\n    '''");

  const returns = 'def f(arg: int):\n    """Read.\n\n    Returns:\n        The result.\n    """\n    return arg';
  const [before] = await edits(returns, 'arg:');
  expect(apply(returns, before)).toContain('Args:\n        arg (int): Describe arg.\n\n    Returns:');
});

it('keeps static and standalone parameters, including an inline suite with no space after the colon', async () => {
  const source = 'class C:\n\t@staticmethod\n\tdef f(value: int):return value\n\ndef g(self): pass';
  expect((await messages(source)).map(({ name }) => name)).toEqual(['value', 'self']);
  const [fix] = await edits(source, 'value:');
  const updated = apply(source, fix);
  expect(updated).toContain('def f(value: int):\n\t\t"""Describe this function.\n\n\t\tArgs:\n\t\t\tvalue (int): Describe value.\n\t\t"""\n\t\treturn value');
  expect((await messages(updated)).map(({ name }) => name)).toEqual(['self']);
});

it.each([
  '"""\n    Parameters\n    ----------\n    arg : int\n    """',
  '"""\n    :param arg: The argument.\n    """',
  '"""Summary.\n    Args:\n        arg (list[(int, str)]): Unsupported type spelling.\n    """',
  '"""Summary.\n        Args:\n            arg: Unrecognized section indentation.\n    """',
  '"""Summary.\n    Args:\n        arg: One.\n        arg: Two.\n    """',
  'r"""Raw docstring."""',
  '("One part" "Another part")',
])('does not rewrite an unsupported or ambiguous existing docstring: %s', async (literal) => {
  const source = `def f(arg: int):\n    ${literal}\n    return arg`;
  expect(await messages(source)).toEqual([]);
  expect(await edits(source, 'arg:')).toEqual([]);
});

it('handles separate keyword argument sections and ignores functions without eligible parameters', async () => {
  const source = [
    'def f(value: int, *, other: str, debug: bool):',
    '    """Args:',
    '        value (int): A value.',
    '    Keyword Args:',
    '        other: Already documented.',
    '    """',
    'def no_args(): pass',
    'def incomplete(value: int):',
    '    return (',
  ].join('\n');
  expect((await messages(source)).map(({ name }) => name)).toEqual(['debug']);
  const [fix] = await edits(source, 'debug:');
  expect(await messages(apply(source, fix))).toEqual([]);
  expect(await edits(source, 'Already documented')).toEqual([]);
});

it('does not rewrite an inline docstring or a function with a syntax error', async () => {
  const inline = 'def f(arg: int): "Existing inline docstring"; return arg';
  const invalid = 'def f(arg: int):\n    value =\n    return arg';
  for (const source of [inline, invalid]) {
    expect(await messages(source)).toEqual([]);
    expect(await edits(source, 'arg:')).toEqual([]);
  }
});
