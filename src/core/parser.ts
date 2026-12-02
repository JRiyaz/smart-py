import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser, type Point, type Tree } from 'web-tree-sitter';

interface CachedTreeEntry {
  readonly version: number;
  readonly sourceText: string;
  readonly tree: Tree;
}

const MAX_CACHED_DOCUMENTS = 32;
let runtimeInit: Promise<void> | undefined;

function pointAt(text: string, index: number, start = 0, point: Point = { row: 0, column: 0 }): Point {
  let { row, column } = point;
  for (let i = start; i < index; i++) {
    if (text.charCodeAt(i) === 10) {
      row++;
      column = 0;
    } else {
      column++;
    }
  }
  return { row, column };
}

function editTree(tree: Tree, before: string, after: string): void {
  let startIndex = 0;
  let oldEndIndex = before.length;
  let newEndIndex = after.length;
  while (startIndex < oldEndIndex && startIndex < newEndIndex && before[startIndex] === after[startIndex]) {
    startIndex++;
  }
  while (oldEndIndex > startIndex && newEndIndex > startIndex && before[oldEndIndex - 1] === after[newEndIndex - 1]) {
    oldEndIndex--;
    newEndIndex--;
  }
  const startPosition = pointAt(before, startIndex);
  tree.edit({
    startIndex,
    oldEndIndex,
    newEndIndex,
    startPosition,
    oldEndPosition: pointAt(before, oldEndIndex, startIndex, startPosition),
    newEndPosition: pointAt(after, newEndIndex, startIndex, startPosition),
  });
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function resolveWasmPaths(explicitBaseDir?: string): Promise<{
  readonly runtimeWasmPath: string;
  readonly pythonWasmPath: string;
}> {
  const candidates: Array<{ runtime: string; python: string }> = [];

  if (explicitBaseDir) {
    candidates.push(
      {
        runtime: path.join(explicitBaseDir, 'tree-sitter.wasm'),
        python: path.join(explicitBaseDir, 'tree-sitter-python.wasm'),
      },
      {
        runtime: path.join(explicitBaseDir, 'dist', 'tree-sitter.wasm'),
        python: path.join(explicitBaseDir, 'dist', 'tree-sitter-python.wasm'),
      },
    );
  }

  for (const candidate of candidates) {
    if ((await fileExists(candidate.runtime)) && (await fileExists(candidate.python))) {
      return {
        runtimeWasmPath: candidate.runtime,
        pythonWasmPath: candidate.python,
      };
    }
  }

  // Fallback for unbundled test/dev environments using node module resolution
  const localRequire = createRequire(path.join(process.cwd(), 'package.json'));
  const runtimeWasmPath = localRequire.resolve('web-tree-sitter/tree-sitter.wasm');
  const grammarsDir = path.dirname(localRequire.resolve('tree-sitter-wasms/package.json'));

  return {
    runtimeWasmPath,
    pythonWasmPath: path.join(grammarsDir, 'out', 'tree-sitter-python.wasm'),
  };
}

export class PythonAstEngine {
  #initPromise: Promise<Parser> | null = null;
  #parser: Parser | null = null;
  readonly #cache = new Map<string, CachedTreeEntry>();
  #baseDir?: string;

  constructor(baseDir?: string) {
    this.#baseDir = baseDir;
  }

  configureBaseDir(baseDir: string): void {
    this.#baseDir = baseDir;
  }

  async ensureParser(): Promise<Parser> {
    if (this.#parser) {
      return this.#parser;
    }

    this.#initPromise ??= (async () => {
      try {
        const { runtimeWasmPath, pythonWasmPath } = await resolveWasmPaths(this.#baseDir);
        runtimeInit ??= Parser.init({
          locateFile: () => runtimeWasmPath,
        }).catch((err: unknown) => {
          runtimeInit = undefined;
          throw err;
        });
        await runtimeInit;
        const pythonLanguage = await Language.load(pythonWasmPath);
        const parser = new Parser();
        parser.setLanguage(pythonLanguage);
        this.#parser = parser;
        return parser;
      } catch (err) {
        this.#initPromise = null;
        throw err;
      }
    })();

    return this.#initPromise;
  }

  // Read cached trees synchronously so another request cannot edit or evict one in use.
  async readDocument<T>(
    uri: string,
    version: number,
    sourceText: string,
    read: (tree: Tree) => T,
    variant?: 'postfix',
  ): Promise<T | null> {
    const parser = await this.ensureParser();
    const key = variant ? `postfix\0${uri}` : uri;
    const cached = this.#cache.get(key);
    if (cached?.sourceText === sourceText) {
      if (version > cached.version) {
        this.#cache.set(key, { ...cached, version });
      }
      return read(cached.tree);
    }

    if (cached && version < cached.version) {
      const tree = parser.parse(sourceText);
      if (!tree) return null;
      try {
        return read(tree);
      } finally {
        tree.delete();
      }
    }

    if (cached) {
      editTree(cached.tree, cached.sourceText, sourceText);
      this.#cache.delete(key);
    }
    let tree: Tree | null;
    try {
      tree = parser.parse(sourceText, cached?.tree);
    } finally {
      cached?.tree.delete();
    }
    if (!tree) return null;

    if (this.#cache.size >= MAX_CACHED_DOCUMENTS) {
      const oldestKey = this.#cache.keys().next().value;
      if (oldestKey !== undefined) this.#evict(oldestKey);
    }
    this.#cache.set(key, { version, sourceText, tree });
    return read(tree);
  }

  async parseTransient(sourceText: string): Promise<Tree | null> {
    const parser = await this.ensureParser();
    return parser.parse(sourceText);
  }

  evictDocument(uri: string): void {
    this.#evict(uri);
    this.#evict(`postfix\0${uri}`);
  }

  #evict(key: string): void {
    const existing = this.#cache.get(key);
    if (existing) {
      existing.tree.delete();
      this.#cache.delete(key);
    }
  }

  dispose(): void {
    for (const entry of this.#cache.values()) {
      entry.tree.delete();
    }
    this.#cache.clear();
    this.#parser?.delete();
    this.#parser = null;
    this.#initPromise = null;
  }
}

export const sharedAstEngine = new PythonAstEngine();
