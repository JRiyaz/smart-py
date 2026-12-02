import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const isProduction = process.argv.includes('--production');
const isWatch = process.argv.includes('--watch');

async function copyWasmAssets() {
  const distDir = path.join(__dirname, 'dist');
  await mkdir(distDir, { recursive: true });

  const runtimeWasmCandidates = [
    () => require.resolve('web-tree-sitter/tree-sitter.wasm'),
    () => path.join(path.dirname(require.resolve('web-tree-sitter/package.json')), 'tree-sitter.wasm'),
  ];

  let runtimeWasmPath = '';
  for (const resolveCandidate of runtimeWasmCandidates) {
    try {
      runtimeWasmPath = resolveCandidate();
      break;
    } catch {
      // try next candidate
    }
  }

  if (!runtimeWasmPath) {
    throw new Error('Could not resolve tree-sitter.wasm from web-tree-sitter');
  }

  const pythonWasmPath = path.join(
    path.dirname(require.resolve('tree-sitter-wasms/package.json')),
    'out',
    'tree-sitter-python.wasm',
  );

  await Promise.all([
    copyFile(runtimeWasmPath, path.join(distDir, 'tree-sitter.wasm')),
    copyFile(pythonWasmPath, path.join(distDir, 'tree-sitter-python.wasm')),
  ]);
}

const buildOptions = {
  entryPoints: [path.join(__dirname, 'src', 'extension.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  outfile: path.join(__dirname, 'dist', 'extension.cjs'),
  external: ['vscode'],
  banner: {
    js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
  },
  define: {
    'import.meta.url': '__importMetaUrl',
  },
  sourcemap: !isProduction,
  minify: isProduction,
  logLevel: 'info',
};

await copyWasmAssets();

if (isWatch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
} else {
  await esbuild.build(buildOptions);
}
