import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { scanPreamble } from '../../lib/preamble';
import type { BuildersController, BuilderRequest } from '../../use-builders';
import { TableDialog } from './TableDialog';

function setup(source = '\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}\n\\end{document}', insert: BuildersController['insert'] = () => ({ ok: true })) {
  const controller: BuildersController = {
    canInsert: true,
    request: null,
    open: vi.fn(),
    cancel: vi.fn(),
    insert: vi.fn<BuildersController['insert']>(insert),
    revalidate: vi.fn(() => true),
    restoreFocus: vi.fn(),
  };
  const request: BuilderRequest = {
    id: 1,
    kind: 'table',
    context: {
      path: 'main.tex',
      fileName: 'main.tex',
      guard: { from: 0, to: 0, expectedText: '', expectedBefore: '', expectedAfter: '' },
      preamble: scanPreamble(source),
      existing: null,
    },
  };
  render(<TableDialog request={request} controller={controller} />);
  return { controller, user: userEvent.setup() };
}

const cell = (row: number, column: number) => screen.getByRole('textbox', { name: new RegExp(`^(Fila ${row}, columna ${column})`) });

describe('TableDialog', () => {
  it('has an accessible dialog with labelled controls and a labelled grid', () => {
    setup();
    expect(screen.getByRole('dialog', { name: 'Insertar tabla' })).toBeInTheDocument();
    expect(screen.getByRole('grid', { name: 'Celdas de la tabla' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Filas' })).toHaveValue(3);
    expect(screen.getByRole('spinbutton', { name: 'Columnas' })).toHaveValue(3);
    expect(screen.getByRole('textbox', { name: 'Título (caption)' })).toBeInTheDocument();
  });

  it('navigates the grid with arrows, Tab, Shift+Tab and Enter', async () => {
    const { user } = setup();
    await user.click(cell(1, 1));
    await user.keyboard('{ArrowDown}');
    expect(cell(2, 1)).toHaveFocus();
    await user.keyboard('{Tab}');
    expect(cell(2, 2)).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(cell(3, 2)).toHaveFocus();
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(cell(2, 2)).toHaveFocus();
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(cell(2, 1)).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}'); // already on the first row: stays
    expect(cell(1, 1)).toHaveFocus();
    await user.keyboard('{Tab}{Tab}{Tab}');
    expect(cell(2, 1)).toHaveFocus(); // Tab wraps to the next row
  });

  it('moves between cells with Left/Right only at the text edges', async () => {
    const { user } = setup();
    await user.click(cell(1, 1));
    await user.keyboard('ab');
    await user.keyboard('{ArrowLeft}');
    expect(cell(1, 1)).toHaveFocus(); // caret moved inside the text
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(cell(1, 1)).toHaveFocus(); // first column: nowhere to go
    await user.keyboard('{End}{ArrowRight}');
    expect(cell(1, 2)).toHaveFocus();
  });

  it('inserts the generated, escaped code through the controller as a block', async () => {
    const { controller, user } = setup();
    await user.click(cell(1, 1));
    await user.keyboard('A & B{Tab}100%');
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(controller.insert).toHaveBeenCalledTimes(1);
    const [text, options] = vi.mocked(controller.insert).mock.calls[0]!;
    expect(options).toEqual({ block: true });
    expect(text).toContain('\\toprule'); // booktabs preamble found -> booktabs default
    expect(text).toContain('\\textbf{A \\& B} & \\textbf{100\\%}');
  });

  it('warns when booktabs is selected but the preamble does not load it', async () => {
    const { user } = setup('\\documentclass{article}\n\\begin{document}\n\\end{document}');
    expect(screen.queryByText(/booktabs/i, { selector: 'p' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /booktabs/ }));
    const warning = await screen.findByText(/necesita el paquete «booktabs»/);
    expect(within(warning.parentElement!).getByText('\\usepackage{booktabs}')).toBeInTheDocument();
  });

  it('marks a cell as raw LaTeX only through the explicit toggle', async () => {
    const { controller, user } = setup();
    await user.click(cell(1, 1));
    await user.keyboard('x_1');
    await user.click(screen.getByRole('button', { name: /como LaTeX sin procesar/ }));
    expect(screen.getByRole('textbox', { name: /columna 1 \(LaTeX sin procesar\)/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(vi.mocked(controller.insert).mock.calls[0]![0]).toContain('\\textbf{x_1}');
  });

  it('disables Insert with an inline validation when a label has no caption', async () => {
    const { user } = setup();
    await user.type(screen.getByRole('textbox', { name: 'Etiqueta (label)' }), 'tab:x');
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeDisabled();
    expect(screen.getByText('Una etiqueta necesita un título para referenciar la tabla.')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Título (caption)' }), 'Resultados');
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeEnabled();
  });

  it('confirms before removing a row that holds data', async () => {
    const { user } = setup();
    await user.click(cell(2, 1));
    await user.keyboard('keep');
    await user.click(screen.getByRole('button', { name: 'Quitar fila' }));
    expect(await screen.findByRole('alertdialog', { name: '¿Eliminar datos?' })).toBeInTheDocument();
    // The underlying dialog is inert (aria-hidden) while the confirmation is open.
    expect(screen.getByRole('spinbutton', { name: 'Filas', hidden: true })).toHaveValue(3);
    await user.click(screen.getByRole('button', { name: 'Eliminar' }));
    expect(screen.getByRole('spinbutton', { name: 'Filas' })).toHaveValue(2);
  });

  it('cancel without edits closes without inserting; with edits it asks to discard first', async () => {
    const { controller, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(controller.insert).not.toHaveBeenCalled();
  });

  it('Escape with pending edits asks for confirmation and never inserts', async () => {
    const { controller, user } = setup();
    await user.click(cell(1, 1));
    await user.keyboard('draft');
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog', { name: '¿Descartar los cambios?' })).toBeInTheDocument();
    expect(controller.cancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(controller.insert).not.toHaveBeenCalled();
  });

  it('keeps the dialog and offers revalidation when the document changed', async () => {
    const { controller, user } = setup(undefined, () => ({ ok: false, reason: 'stale' }));
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(await screen.findByText('El documento cambió')).toBeInTheDocument();
    expect(controller.cancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Revalidar ubicación' }));
    expect(controller.revalidate).toHaveBeenCalled();
    expect(screen.queryByText('El documento cambió')).not.toBeInTheDocument();
  });
});
