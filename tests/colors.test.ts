import { afterAll, expect, it } from 'vitest';
import { findMultilineDocstrings } from '../src/core/docstring-ranges.js';
import { PythonAstEngine } from '../src/core/parser.js';
import { applyDebugConsoleColors, restoreDebugConsoleColors } from '../src/features/debug-console-colors.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

it('finds only triple-quoted document, class, and function docstrings', async () => {
  const source = [
    '# Python cell',
    '"""module',
    'notes"""',
    'value = """not a docstring"""',
    'class Example:',
    "    r'''class docs'''",
    '    @staticmethod',
    '    async def run():',
    '        # implementation note',
    '        """method docs"""',
    '        """not the first statement"""',
    'def plain():',
    '    "not triple quoted"',
    'def formatted():',
    '    f"""not a docstring"""',
  ].join('\r\n');
  const tree = await engine.parseTransient(source);
  if (!tree) throw new Error('Failed to parse Python test input');
  try {
    expect(findMultilineDocstrings(tree.rootNode).map(({ start, end }) => source.slice(start, end))).toEqual([
      '"""module\r\nnotes"""', "r'''class docs'''", '"""method docs"""',
    ]);
  } finally {
    tree.delete();
  }
});

it('applies and restores only the five Debug Console colors without altering theme overrides', () => {
  const theme = { 'debugConsole.errorForeground': '#000000', 'editor.background': '#123456' };
  const original = {
    '[Default Dark Modern]': theme,
    'editor.background': '#222222',
    'debugConsole.errorForeground': '#ff0000',
    'debugConsole.warningForeground': null,
    'debugConsole.infoForeground': '#9cdcfe',
  };
  const { next, backup } = applyDebugConsoleColors(original);
  expect(next).toEqual({
    ...original,
    'debugConsole.errorForeground': '#bbbbbb',
    'debugConsole.warningForeground': '#bbbbbb',
    'debugConsole.infoForeground': '#9cdcfe',
    'debugConsole.sourceForeground': '#888888',
    'debugConsoleInputIcon.foreground': '#3399ff',
  });
  expect(next['[Default Dark Modern]']).toBe(theme);
  expect(restoreDebugConsoleColors(next, backup)).toEqual(original);
  const edited = { ...next, 'debugConsole.errorForeground': '#abcdef', 'activityBar.background': '#333333' };
  expect(restoreDebugConsoleColors(edited, backup)).toEqual({
    ...original, 'debugConsole.errorForeground': '#abcdef', 'activityBar.background': '#333333',
  });
});
