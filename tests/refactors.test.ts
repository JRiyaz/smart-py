import { afterAll, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import type { Node } from 'web-tree-sitter';
import { planConvertFString } from '../src/core/convert-fstring.js';
import { planCreateMethodFromUsage } from '../src/core/create-method-from-usage.js';
import { PythonAstEngine } from '../src/core/parser.js';
import { planSurroundWith } from '../src/core/surround-with.js';
import { findSyntaxSibling } from '../src/core/syntax-selection.js';
import { planUnwrapBlock } from '../src/core/unwrap-block.js';
import { PyCharmLiteCodeActionProvider } from '../src/features/code-actions.js';
import { createMockDocument } from './__mocks__/vscode.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

async function withAst<T>(source: string, run: (root: Node) => T): Promise<T> {
  const tree = await engine.parseTransient(source);
  if (!tree) throw new Error('Failed to parse test input');
  try {
    return run(tree.rootNode);
  } finally {
    tree.delete();
  }
}

describe('Surround With and Unwrap', () => {
  it('surrounds complete sibling statements with editable snippets and retains comments and CRLF', async () => {
    const source = 'def f():\r\n    first()  # note\r\n    second()\r\n    untouched()';
    const plans = await withAst(source, (root) => planSurroundWith(
      root, source, source.indexOf('first'), source.indexOf('    untouched'), '    ', '\r\n',
    ));
    expect(plans.map((plan) => plan.title)).toEqual([
      'Surround with if', 'Surround with try/except', 'Surround with context manager',
    ]);
    expect(plans[1]?.text).toBe('    try:\r\n        first()  # note\r\n        second()\r\n    except ${1:Exception}:\r\n        ${2:raise}$0');
    expect(source.slice(plans[0]?.end)).toBe('\r\n    untouched()');
  });

  it('skips partial statements and selections that would change a multiline string', async () => {
    const source = 'one()\ntext = """hello\n    world"""\n';
    await withAst(source, (root) => {
      expect(planSurroundWith(root, source, 0, 3, '    ', '\n')).toEqual([]);
      expect(planSurroundWith(root, source, 0, source.length, '    ', '\n')).toEqual([]);
    });
  });

  it('unwraps simple suites and declines branches or comments on the removed header', async () => {
    const source = 'def f():\n    if condition:\n        work()  # preserve\n        finish()\n    untouched()';
    const plan = await withAst(source, (root) => planUnwrapBlock(root, source, source.indexOf('work'), '\n'));
    expect(plan?.text).toBe('    work()  # preserve\n    finish()');
    expect(source.slice(plan?.end)).toBe('\n    untouched()');
    for (const rejected of ['if x: a()\nelse: b()', 'if x:  # reason\n    a()', 'if (\n    x  # why\n):\n    a()']) {
      expect(await withAst(rejected, (root) => planUnwrapBlock(root, rejected, 1, '\n'))).toBeNull();
    }
  });
});

describe('Convert to f-string', () => {
  it.each([
    ['"Hello, {}".format(name)', 'f"Hello, {name}"'],
    ['"Hello, %s" % (name,)', 'f"Hello, {name!s}"'],
    ['"Hello, %s" % "Ada"', 'f\'Hello, {"Ada"!s}\''],
    ['"{}".format({1, 2})', 'f"{({1, 2})}"'],
    ['"{{{0}}}".format(value)', 'f"{{{value}}}"'],
    ['"{{ok}} %s (100%%)" % (value,)', 'f"{{{{ok}}}} {value!s} (100%)"'],
  ])('converts %s', async (source, expected) => {
    const plan = await withAst(source, (root) => planConvertFString(root, source, 1));
    expect(plan?.text).toBe(expected);
    expect(await withAst(expected, (root) => root.hasError)).toBe(false);
  });

  it.each(['"Hi %s" % unknown', '"%s %" % (value,)', '"{0}{0}".format(get())', '"{x}".format(x=1)', '"{:02}".format(n)'])
    ('does not offer an unsafe rewrite for %s', async (source) => {
      expect(await withAst(source, (root) => planConvertFString(root, source, 1))).toBeNull();
    });
});

describe('Create Method from Usage', () => {
  it('infers parameters for a local awaited call without overwriting existing code', async () => {
    const source = 'class Repo:\n  async def run(self):\n    await self.load(path, 1, retries=3)  # note\n\nother()';
    const plan = await withAst(source, (root) => planCreateMethodFromUsage(root, source, source.indexOf('load'), '    ', '\n'));
    expect(plan?.text).toBe('\n\n  async def load(self, path, arg1, *, retries):\n    raise NotImplementedError');
    expect(source.slice(plan?.end)).toBe('\n\nother()');
  });

  it.each([
    'class Repo(Base):\n    def run(self):\n        self.load()',
    'class Repo:\n    def run(self):\n        self.load(*args)',
    'class Repo:\n    @property\n    def load(self):\n        return fn\n    def run(self):\n        self.load()',
    'class Repo:\n    def run(self):\n        self.load = fn\n        self.load()',
  ])('skips members that cannot be safely generated: %s', async (source) => {
    expect(await withAst(source, (root) => planCreateMethodFromUsage(root, source, source.lastIndexOf('load'), '    ', '\n'))).toBeNull();
  });
});

it('selects adjacent arguments in both directions without wrapping to other statements', async () => {
  const source = 'send(first + 1,  # note\n     second, retries=3)\nother()';
  await withAst(source, (root) => {
    const first = source.indexOf('first');
    const second = source.indexOf('second');
    const last = source.indexOf('retries');
    expect(findSyntaxSibling(root, first + 2, first + 2, 'next')).toEqual({ start: second, end: second + 6 });
    expect(findSyntaxSibling(root, last, last + 9, 'previous')).toEqual({ start: second, end: second + 6 });
    expect(findSyntaxSibling(root, last, last + 9, 'next')).toBeNull();
  });
});

it('returns applicable notebook edits from the shared code-action provider', async () => {
  const source = 'print("Hello, %s" % (name,))';
  const doc = createMockDocument(source, 'vscode-notebook-cell:///example.ipynb#1');
  const provider = new PyCharmLiteCodeActionProvider(engine);
  const actions = await provider.provideCodeActions(
    doc as unknown as vscode.TextDocument, new vscode.Range(0, 8, 0, 8),
  );
  const action = actions?.find((candidate) => candidate.title === 'Convert to f-string');
  const edit = action?.edit as unknown as vscode.WorkspaceEdit & { edits: Array<{ uri: unknown; text: string }> };
  expect(edit.edits[0]).toMatchObject({ uri: doc.uri, text: 'f"Hello, {name!s}"' });
});
