import { afterAll, expect, it, vi } from 'vitest';
import { copyFile, mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Language, Parser, type Tree } from 'web-tree-sitter';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

it('retries WASM initialization and locates bundled assets in the dist directory', async () => {
  vi.resetModules();
  const { PythonAstEngine: IsolatedEngine } = await import('../../src/core/parser.js');
  const requireModule = createRequire(import.meta.url);
  const base = await mkdtemp(path.join(tmpdir(), 'pycharm-lite-wasm-'));
  const dist = path.join(base, 'dist');
  const runtime = path.join(dist, 'tree-sitter.wasm');
  const python = path.join(dist, 'tree-sitter-python.wasm');
  const recovering = new IsolatedEngine(base);
  const init = vi.spyOn(Parser, 'init').mockRejectedValueOnce(new Error('runtime unavailable'));
  const load = vi.spyOn(Language, 'load');
  try {
    await mkdir(dist);
    await Promise.all([
      copyFile(requireModule.resolve('web-tree-sitter/tree-sitter.wasm'), runtime),
      copyFile(path.join(path.dirname(requireModule.resolve('tree-sitter-wasms/package.json')), 'out', 'tree-sitter-python.wasm'), python),
    ]);
    await expect(recovering.ensureParser()).rejects.toThrow('runtime unavailable');
    expect(await recovering.readDocument('file:///dist.py', 1, 'pass', (tree) => tree.rootNode.hasError)).toBe(false);
    expect(init).toHaveBeenCalledTimes(2);
    expect(init.mock.calls.at(-1)?.[0]?.locateFile?.('', '')).toBe(runtime);
    expect(load).toHaveBeenCalledExactlyOnceWith(python);
  } finally {
    recovering.dispose();
    init.mockRestore();
    load.mockRestore();
    await Promise.all([rm(runtime, { force: true }), rm(python, { force: true })]);
    await rmdir(dist);
    await rmdir(base);
  }
});

it('reads concurrent document versions without invalidating trees or changing incremental parse results', async () => {
  const uri = 'vscode-notebook-cell:///example.ipynb#2';
  const read = (tree: Tree) => {
    const tail = tree.rootNode.lastNamedChild;
    return [tree.rootNode.toString(), tail?.startPosition, tail?.text];
  };
  const before = 'msg = "🙂"\r\nvalue = (1 + 2)';
  const after = 'msg = "🙃"\r\n# note\r\nvalue = {"id": 2}';
  const [first, second, older] = await Promise.all([
    engine.readDocument(uri, 1, before, read),
    engine.readDocument(uri, 2, after, read),
    engine.readDocument(uri, 1, before, read),
  ]);
  const fresh = await engine.parseTransient(after);
  try {
    expect(first?.[2]).toBe('value = (1 + 2)');
    expect(older).toEqual(first);
    expect(second).toEqual(read(fresh!));
  } finally {
    fresh?.delete();
    engine.evictDocument(uri);
  }
});

it('retries a failed grammar load and shares initialization with concurrent requests', async () => {
  const recovering = new PythonAstEngine();
  const load = vi.spyOn(Language, 'load').mockRejectedValueOnce(new Error('WASM unavailable'));
  try {
    const first = await Promise.allSettled([recovering.ensureParser(), recovering.ensureParser()]);
    expect(first.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(load).toHaveBeenCalledTimes(1);
    const [left, right] = await Promise.all([recovering.ensureParser(), recovering.ensureParser()]);
    expect(left).toBe(right);
    expect(await recovering.readDocument('file:///retry.py', 1, 'ready = True', (tree) => tree.rootNode.hasError)).toBe(false);
  } finally {
    load.mockRestore();
    recovering.dispose();
  }
});

it('keeps sanitized postfix trees separate and evicts old or closed documents', async () => {
  const cache = new PythonAstEngine();
  const parser = await cache.ensureParser();
  const parse = vi.spyOn(parser, 'parse');
  const uri = 'file:///cache.py';
  const read = (tree: Tree) => tree.rootNode.text;
  try {
    expect(await cache.readDocument(uri, 1, 'value.', read)).toBe('value.');
    expect(await cache.readDocument(uri, 1, 'value.placeholder', read, 'postfix')).toBe('value.placeholder');
    expect(await cache.readDocument(uri, 2, 'value.', read)).toBe('value.');
    expect(parse).toHaveBeenCalledTimes(2);
    cache.evictDocument(uri);
    await cache.readDocument(uri, 2, 'value.', read);
    await cache.readDocument(uri, 1, 'value.placeholder', read, 'postfix');
    expect(parse).toHaveBeenCalledTimes(4);
    for (let i = 0; i < 32; i++) await cache.readDocument(`file:///cache-${i}.py`, 1, 'pass', read);
    parse.mockClear();
    await cache.readDocument(uri, 2, 'value.', read);
    expect(parse).toHaveBeenCalledOnce();
  } finally {
    parse.mockRestore();
    cache.dispose();
  }
});

it('returns no result for failed parses without losing a newer cached snapshot', async () => {
  const cache = new PythonAstEngine();
  const parser = await cache.ensureParser();
  const parse = vi.spyOn(parser, 'parse');
  const uri = 'file:///snapshot.py';
  const read = vi.fn((tree: Tree) => tree.rootNode.text);
  try {
    expect(await cache.readDocument(uri, 3, 'value = 3', read)).toBe('value = 3');
    read.mockClear();
    parse.mockReturnValueOnce(null).mockReturnValueOnce(null);
    expect(await cache.readDocument(uri, 2, 'value = 2', read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(await cache.readDocument(uri, 3, 'value = 3', read)).toBe('value = 3');
    expect(await cache.readDocument(uri, 4, 'value = 4', read)).toBeNull();
    expect(await cache.readDocument(uri, 4, 'value = 4', read)).toBe('value = 4');
  } finally {
    parse.mockRestore();
    cache.dispose();
  }
});
