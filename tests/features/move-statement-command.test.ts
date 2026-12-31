import { expect, it, vi } from 'vitest';
import { PythonAstEngine } from '../../src/core/parser.js';
import { registerMoveStatementCommands } from '../../src/features/move-statement-command.js';
import { commands, createMockDocument, createMockEditor, Position, Selection, showMockEditors } from '../__mocks__/vscode.js';

async function withCommands(run: (engine: PythonAstEngine) => Promise<void>): Promise<void> {
  const engine = new PythonAstEngine();
  const disposables = registerMoveStatementCommands(engine);
  try {
    await run(engine);
  } finally {
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
    engine.dispose();
  }
}

it('swaps statements and moves the selection with them', () => withCommands(async () => {
  const editor = createMockEditor(createMockDocument('a = 1\nb = 2'), new Position(1, 4));
  showMockEditors(editor);
  await commands.executeCommand('smartPy.moveStatementUp');
  expect(editor.edits.map(({ newText }) => newText)).toEqual(['b = 2\na = 1']);
  expect(editor.selection).toEqual(new Selection(new Position(0, 4), new Position(0, 4)));
}));

it('does nothing for non-Python, multi-cursor, or no-op requests', () => withCommands(async (engine) => {
  const read = vi.spyOn(engine, 'readDocument');
  await commands.executeCommand('smartPy.moveStatementDown');
  const document = createMockDocument('a = 1\nb = 2');
  const editor = createMockEditor(document, new Position(1, 0));
  showMockEditors(editor);
  await commands.executeCommand('smartPy.moveStatementDown');
  editor.selections.push(new Selection(new Position(0, 0), new Position(0, 0)));
  await commands.executeCommand('smartPy.moveStatementUp');
  const text = createMockEditor({ ...document, languageId: 'plaintext' } as typeof document);
  showMockEditors(text);
  await commands.executeCommand('smartPy.moveStatementUp');
  expect(read).toHaveBeenCalledOnce();
  expect(editor.edits).toEqual([]);
}));

it('discards a plan when the selection changes or the edit is rejected', () => withCommands(async () => {
  const editor = createMockEditor(createMockDocument('a = 1\nb = 2'), new Position(1, 0));
  showMockEditors(editor);
  const pending = commands.executeCommand('smartPy.moveStatementUp');
  editor.selection = new Selection(new Position(0, 0), new Position(0, 0));
  await pending;
  expect(editor.edits).toEqual([]);

  editor.selection = new Selection(new Position(1, 0), new Position(1, 0));
  editor.edit = async () => false;
  await commands.executeCommand('smartPy.moveStatementUp');
  expect(editor.selection).toEqual(new Selection(new Position(1, 0), new Position(1, 0)));
}));
