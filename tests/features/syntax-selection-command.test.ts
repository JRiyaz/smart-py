import { expect, it, vi } from 'vitest';
import { PythonAstEngine } from '../../src/core/parser.js';
import { registerSyntaxSelectionCommands } from '../../src/features/syntax-selection-command.js';
import { commands, createMockDocument, createMockEditor, Position, Selection, showMockEditors } from '../__mocks__/vscode.js';

it('does not replace selections made while a command was parsing', async () => {
  const engine = new PythonAstEngine();
  const disposables = registerSyntaxSelectionCommands(engine);
  const document = createMockDocument('run(first, second)');
  const editor = createMockEditor(document, new Position(0, 5));
  const updated = new Selection(new Position(0, 2), new Position(0, 2));
  const command = 'pycharmLite.selectNextSyntaxSibling';
  const read = vi.spyOn(engine, 'readDocument');
  try {
    await commands.executeCommand(command);
    expect(read).not.toHaveBeenCalled();
    showMockEditors(editor);
    const pending = commands.executeCommand(command);
    expect(read).toHaveBeenCalledOnce();
    editor.selections = [updated];
    await pending;
    expect(editor.selections).toEqual([updated]);
  } finally {
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
    engine.dispose();
  }
});

it('moves all eligible cursors and preserves a selection with no next sibling', async () => {
  const engine = new PythonAstEngine();
  const disposables = registerSyntaxSelectionCommands(engine);
  const editor = createMockEditor(createMockDocument('run(first, second)\nuse(third, fourth)'), new Position(0, 5));
  const last = new Position(1, 13);
  editor.selections.push(new Selection(last, last));
  showMockEditors(editor);
  try {
    await commands.executeCommand('pycharmLite.selectNextSyntaxSibling');
    expect(editor.selections).toEqual([
      new Selection(new Position(0, 11), new Position(0, 17)),
      new Selection(last, last),
    ]);
  } finally {
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
    engine.dispose();
  }
});
