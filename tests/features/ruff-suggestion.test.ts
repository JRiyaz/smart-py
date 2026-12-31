import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands } from 'vscode';
import { RUFF_DISMISSED_KEY, RUFF_EXTENSION_ID, suggestRuffExtension } from '../../src/features/ruff-suggestion.js';
import {
  createMockExtensionContext, mockInstalledExtensions, mockMessageChoices, shownMessages,
} from '../__mocks__/vscode.js';

describe('suggestRuffExtension', () => {
  const install = vi.fn();
  const registration = commands.registerCommand('workbench.extensions.installExtension', install);

  afterEach(() => {
    mockInstalledExtensions.add(RUFF_EXTENSION_ID);
    mockMessageChoices.length = 0;
    shownMessages.length = 0;
    install.mockClear();
  });

  it('stays silent when Ruff is installed', async () => {
    await suggestRuffExtension(createMockExtensionContext().globalState);
    expect(shownMessages).toHaveLength(0);
  });

  it('installs Ruff only when the user accepts', async () => {
    mockInstalledExtensions.delete(RUFF_EXTENSION_ID);
    mockMessageChoices.push('Install Ruff');
    await suggestRuffExtension(createMockExtensionContext().globalState);
    expect(install).toHaveBeenCalledWith(RUFF_EXTENSION_ID);
  });

  it('does nothing when the prompt is ignored', async () => {
    mockInstalledExtensions.delete(RUFF_EXTENSION_ID);
    const { globalState } = createMockExtensionContext();
    await suggestRuffExtension(globalState);
    expect(shownMessages).toHaveLength(1);
    expect(install).not.toHaveBeenCalled();
    expect(globalState.get(RUFF_DISMISSED_KEY)).toBeUndefined();
  });

  it('remembers "Don\'t ask again"', async () => {
    mockInstalledExtensions.delete(RUFF_EXTENSION_ID);
    mockMessageChoices.push("Don't ask again");
    const { globalState } = createMockExtensionContext();
    await suggestRuffExtension(globalState);
    await suggestRuffExtension(globalState);
    expect(shownMessages).toHaveLength(1);
    expect(install).not.toHaveBeenCalled();
    registration.dispose();
  });
});
