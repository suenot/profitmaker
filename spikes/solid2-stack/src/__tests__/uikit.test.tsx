import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import UiKit from '../pages/UiKit';

describe('Kobalte on Solid 2', () => {
  it('opens the dialog and closes it with Escape', async () => {
    render(() => <UiKit />);
    fireEvent.click(screen.getByRole('button', { name: 'Open dialog' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Rename widget');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
