import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser, type Tree } from 'web-tree-sitter';

interface CachedTreeEntry {
  readonly version: number;
  readonly textLength: number;
  readonly tree: Tree;
}

const MAX_CACHED_DOCUMENTS = 32;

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
        await Parser.init({
          locateFile: () => runtimeWasmPath,
        });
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

  async parseDocument(uri: string, version: number, sourceText: string): Promise<Tree | null> {
    const cached = this.#cache.get(uri);
    if (cached?.version === version && cached.textLength === sourceText.length) {
      return cached.tree;
    }

    const parser = await this.ensureParser();
    const tree = parser.parse(sourceText);
    if (!tree) {
      return null;
    }

    if (cached) {
      cached.tree.delete();
      this.#cache.delete(uri);
    } else if (this.#cache.size >= MAX_CACHED_DOCUMENTS) {
      const oldestKey = this.#cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.#cache.get(oldestKey)?.tree.delete();
        this.#cache.delete(oldestKey);
      }
    }

    this.#cache.set(uri, { version, textLength: sourceText.length, tree });
    return tree;
  }

  async parseTransient(sourceText: string): Promise<Tree | null> {
    const parser = await this.ensureParser();
    return parser.parse(sourceText);
  }

  evictDocument(uri: string): void {
    const existing = this.#cache.get(uri);
    if (existing) {
      existing.tree.delete();
      this.#cache.delete(uri);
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
