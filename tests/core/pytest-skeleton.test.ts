import { describe, expect, it } from 'vitest';
import { planPytestFile, planPytestSkeleton, pytestTargetFor, type PytestPlan } from '../../src/core/pytest-skeleton.js';
import { withAst } from '../helpers/ast.js';

async function plan(marked: string): Promise<PytestPlan | null> {
  const offset = marked.indexOf('|');
  return withAst(marked.replace('|', ''), (root) => planPytestSkeleton(root, offset));
}

async function apply(existing: string, subject: PytestPlan, eol = '\n'): Promise<string | null | undefined> {
  return withAst(existing, (root) => {
    const edits = planPytestFile(subject, 'pkg.mod', eol, { root, source: existing });
    if (!edits) return null;
    let result = '';
    let cursor = 0;
    for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
      result += existing.slice(cursor, edit.start) + edit.text;
      cursor = edit.end;
    }
    return result + existing.slice(cursor);
  });
}

const functionPlan: PytestPlan = { symbol: 'load', tests: [{ owner: null, name: 'test_load' }] };
const classPlan: PytestPlan = {
  symbol: 'Repo', tests: [{ owner: 'TestRepo', name: 'test_save' }, { owner: 'TestRepo', name: 'test_load' }],
};

describe('planPytestSkeleton', () => {
  it('plans a test for the function under the cursor, including decorators and nested functions', async () => {
    const expected = { symbol: 'load', tests: [{ owner: null, name: 'test_load' }] };
    expect(await plan('def lo|ad():\n    pass')).toEqual(expected);
    expect(await plan('@cache\ndef load():\n    def in|ner():\n        pass')).toEqual(expected);
    expect(await plan('@ca|che\ndef load():\n    pass')).toEqual(expected);
    expect(await plan('def _load_():\n    p|ass')).toEqual({ symbol: '_load_', tests: [{ owner: null, name: 'test_load' }] });
  });

  it('plans a method test in the matching test class', async () => {
    expect(await plan('class Repo:\n    @property\n    def na|me(self):\n        pass')).toEqual({
      symbol: 'Repo', tests: [{ owner: 'TestRepo', name: 'test_name' }],
    });
    expect(await plan('class Repo:\n    def __in|it__(self):\n        pass').then((value) => value?.tests))
      .toEqual([{ owner: 'TestRepo', name: 'test_init' }]);
  });

  it('plans every public method for a class, falling back to one placeholder', async () => {
    expect((await plan('class R|epo:\n    def save(self): ...\n    def _hidden(self): ...\n    def load(self): ...\n    @x.setter\n    def load(self): ...'))?.tests)
      .toEqual([{ owner: 'TestRepo', name: 'test_save' }, { owner: 'TestRepo', name: 'test_load' }]);
    expect((await plan('class R|epo:\n    value = 1'))?.tests).toEqual([{ owner: 'TestRepo', name: 'test_init' }]);
    expect((await plan('class Repo:\n    class Inner:\n        def f|ield(self): ...\n    def save(self): ...'))?.tests)
      .toEqual([{ owner: 'TestRepo', name: 'test_save' }]);
  });

  it('returns null outside definitions', async () => {
    expect(await plan('x = |1')).toBeNull();
  });
});

describe('pytestTargetFor', () => {
  it('derives the import module and test path', () => {
    expect(pytestTargetFor('src/pkg/mod.py')).toEqual({ module: 'pkg.mod', testPath: 'tests/test_mod.py' });
    expect(pytestTargetFor('app\\utils.py')).toEqual({ module: 'app.utils', testPath: 'tests/test_utils.py' });
    expect(pytestTargetFor('pkg/__init__.py')).toEqual({ module: 'pkg', testPath: 'tests/test_pkg.py' });
  });

  it('rejects test files, other file types, unusable names, and paths outside the workspace', () => {
    for (const bad of ['tests/mod.py', 'test_mod.py', 'mod_test.py', 'mod.txt', 'my-pkg/mod.py', '../mod.py', '__init__.py', 'src/__init__.py']) {
      expect(pytestTargetFor(bad), bad).toBeNull();
    }
  });
});

describe('planPytestFile', () => {
  it('renders a complete new file', async () => {
    const edit = planPytestFile(functionPlan, 'pkg.mod', '\n', null);
    expect(edit).toEqual([{ start: 0, end: 0, text: 'from pkg.mod import load\n\n\ndef test_load():\n    raise NotImplementedError\n' }]);
    expect(planPytestFile(classPlan, 'pkg.mod', '\r\n', null)?.[0]?.text).toBe(
      'from pkg.mod import Repo\r\n\r\n\r\nclass TestRepo:\r\n    def test_save(self):\r\n        raise NotImplementedError\r\n\r\n' +
      '    def test_load(self):\r\n        raise NotImplementedError\r\n',
    );
  });

  it('appends a test and a missing import after existing imports', async () => {
    expect(await apply('import pytest\nfrom os import path\n\n\ndef test_other():\n    assert True\n', functionPlan)).toBe(
      'import pytest\nfrom os import path\nfrom pkg.mod import load\n\n\ndef test_other():\n    assert True\n\n\n' +
      'def test_load():\n    raise NotImplementedError\n',
    );
  });

  it('skips existing imports and tests, and reports when everything exists', async () => {
    const complete = 'from pkg.mod import load, other\n\ndef test_load():\n    pass\n';
    expect(await withAst(complete, (root) => planPytestFile(functionPlan, 'pkg.mod', '\n', { root, source: complete })))
      .toEqual([]);
    expect(await apply('from pkg.mod import load\n', functionPlan)).toBe(
      'from pkg.mod import load\n\n\ndef test_load():\n    raise NotImplementedError\n',
    );
  });

  it('adds only the missing methods to an existing test class, matching its indentation', async () => {
    const existing = 'from pkg.mod import Repo\n\n\nclass TestRepo:\n  def test_save(self):\n    pass\n\n\ndef test_z():\n    pass\n';
    expect(await apply(existing, classPlan)).toBe(
      'from pkg.mod import Repo\n\n\nclass TestRepo:\n  def test_save(self):\n    pass\n\n  def test_load(self):\n      raise NotImplementedError\n\n\ndef test_z():\n    pass\n',
    );
    const complete = 'from pkg.mod import Repo\n\nclass TestRepo:\n\tdef test_save(self):\n\t\tpass\n\tdef test_load(self):\n\t\tpass\n';
    expect(await apply(complete, classPlan)).toBe(complete);
    expect(await apply('class TestRepo:\n\tdef test_save(self):\n\t\tpass', classPlan)).toBe(
      'from pkg.mod import Repo\n\n\nclass TestRepo:\n\tdef test_save(self):\n\t\tpass\n\n\tdef test_load(self):\n\t\traise NotImplementedError',
    );
  });

  it('appends a missing test class and refuses inline class bodies', async () => {
    expect(await apply('from pkg.mod import Repo\n', classPlan)).toContain('\n\n\nclass TestRepo:\n    def test_save(self):');
    expect(await apply('class TestRepo: pass\n', classPlan)).toBeNull();
  });

  it('places the import after a docstring or at the top, and fills an empty file', async () => {
    expect(await apply('"""Tests."""\n', functionPlan)).toBe(
      '"""Tests."""\n\nfrom pkg.mod import load\n\n\ndef test_load():\n    raise NotImplementedError\n',
    );
    expect(await apply('VALUE = 1\n', functionPlan)).toBe(
      'from pkg.mod import load\n\n\nVALUE = 1\n\n\ndef test_load():\n    raise NotImplementedError\n',
    );
    expect(await apply('', functionPlan, '\r\n')).toBe(
      'from pkg.mod import load\r\n\r\n\r\ndef test_load():\r\n    raise NotImplementedError\r\n',
    );
  });
});
