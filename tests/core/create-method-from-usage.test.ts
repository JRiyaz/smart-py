import { describe, expect, it, vi } from 'vitest';
import { Node } from 'web-tree-sitter';
import { planCreateMethodFromUsage } from '../../src/core/create-method-from-usage.js';
import { withAst } from '../helpers/ast.js';

describe('Create Method from Usage', () => {
  it('infers parameters for a local awaited call without overwriting existing code', async () => {
    const source = 'class Repo:\n  async def run(self):\n    await self.load(path, 1, retries=3)  # note\n\nother()';
    const plan = await withAst(source, (root) => planCreateMethodFromUsage(root, source, source.indexOf('load'), '    ', '\n'));
    expect(plan?.text).toBe('\n\n  async def load(self, path, arg1, *, retries):\n    raise NotImplementedError');
    expect(source.slice(plan?.end)).toBe('\n\nother()');
  });

  it.each([
    'class Repo:\n    def run(self):\n        other.load()',
    'class Repo:\n    def run(self):\n        self.load(',
    'class Repo:\n    factory = build()\n    def run(self):\n        self.load()',
    'class Repo(Base):\n    def run(self):\n        self.load()',
    'class Repo:\n    def run(self):\n        self.load(*args)',
    'class Repo:\n    def run(self):\n        self.load(self=1)',
    'class Repo:\n    def run(self):\n        self.load(item for item in rows)',
    'class Repo:\n    @property\n    def load(self):\n        return fn\n    def run(self):\n        self.load()',
    'class Repo:\n    def run(self):\n        self.load = fn\n        self.load()',
  ])('skips members that cannot be safely generated: %s', async (source) => {
    expect(await withAst(source, (root) => planCreateMethodFromUsage(root, source, source.lastIndexOf('load'), '    ', '\n'))).toBeNull();
  });

  it('handles inline suites, class docstrings, and positional name collisions', async () => {
    const source = 'class Repo:\r\n\t# note\r\n\t"""Docs."""\r\n\tpass\r\n\tdef run(self): self.load(doc.path, path, arg1, 0)';
    const plan = await withAst(source, (root) =>
      planCreateMethodFromUsage(root, source, source.indexOf('load'), '\t', '\r\n'));
    expect(plan?.text).toBe('\r\n\r\n\tdef load(self, path, arg1, arg2, arg3):\r\n\t\traise NotImplementedError');
  });

  it('does not reuse a generated parameter name reserved by a keyword argument', async () => {
    const source = 'class Repo:\n    def run(self):\n        self.load(42, arg1=1)';
    const plan = await withAst(source, (root) =>
      planCreateMethodFromUsage(root, source, source.indexOf('load'), '    ', '\n'));
    expect(plan?.text).toContain('def load(self, arg2, *, arg1):');
  });

  it('still finds a safe insertion point if the WASM binding reports a null class member', async () => {
    const source = 'class Repo:\n    def run(self):\n        self.load()';
    await withAst(source, (root) => {
      const getChildren = Object.getOwnPropertyDescriptor(Node.prototype, 'namedChildren')!.get!;
      const children = vi.spyOn(Node.prototype, 'namedChildren', 'get').mockImplementation(function (this: Node) {
        const nodes = getChildren.call(this) as Node['namedChildren'];
        return this.parent?.type === 'class_definition' ? [null, ...nodes] : nodes;
      });
      try {
        const plan = planCreateMethodFromUsage(root, source, source.indexOf('load'), '    ', '\n');
        expect(plan).toMatchObject({ start: source.length, text: '\n\n    def load(self):\n        raise NotImplementedError' });
      } finally {
        children.mockRestore();
      }
    });
  });
});
