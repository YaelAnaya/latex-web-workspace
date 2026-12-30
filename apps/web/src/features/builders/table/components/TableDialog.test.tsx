import { render, screen } from '@testing-library/react';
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

const cell = (row: number, column: number) => screen.getByRole('textbox', { name: new RegExp(`^Fila ${row}, columna ${column}`) });
type User = ReturnType<typeof userEvent.setup>;
const goTo = (user: User, step: 'Tamaño' | 'Contenido' | 'Aspecto') => user.click(screen.getByRole('button', { name: new RegExp(`${step}$`) }));
const insert = async (user: User) => {
  await goTo(user, 'Aspecto');
  await user.click(screen.getByRole('button', { name: 'Insertar' }));
};
const inserted = (controller: BuildersController) => vi.mocked(controller.insert).mock.calls[0]![0];

describe('TableDialog', () => {
  it('starts at the size, one step at a time, and picking a size leads to the cells', async () => {
    const { user } = setup();
    expect(screen.getByRole('dialog', { name: 'Insertar tabla' })).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Filas' })).toHaveValue(3);
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Insertar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '2 filas × 4 columnas' }));
    expect(screen.getByRole('grid', { name: 'Celdas de la tabla' })).toBeInTheDocument();
    expect(cell(2, 4)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /^Fila 3/ })).not.toBeInTheDocument();
    expect(cell(1, 1)).toHaveFocus();
  });

  it('picks a size with the arrow keys', async () => {
    const { user } = setup();
    expect(screen.getByRole('button', { name: '3 filas × 3 columnas' })).toHaveFocus();
    await user.keyboard('{ArrowDown}{ArrowRight}{Enter}');
    expect(cell(4, 4)).toBeInTheDocument();
  });

  it('applies a typed size only when the field is left, so partial numbers lose nothing', async () => {
    const { user } = setup();
    await goTo(user, 'Contenido');
    await user.type(cell(3, 1), 'keep');
    await goTo(user, 'Tamaño');
    const rows = screen.getByRole('spinbutton', { name: 'Filas' });
    await user.clear(rows);
    await user.type(rows, '12');
    await user.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(cell(12, 1)).toBeInTheDocument();
    expect(cell(3, 1)).toHaveValue('keep');
  });

  it('builds the table from pasted spreadsheet cells', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('textbox', { name: 'O pega una tabla' }));
    await user.paste('Muestra\tMasa\nA\t12.4\n');
    expect(cell(1, 2)).toHaveValue('Masa');
    expect(cell(2, 1)).toHaveValue('A');
    expect(screen.queryByRole('textbox', { name: /^Fila 3/ })).not.toBeInTheDocument();
  });

  it('spreads cells pasted into the grid and grows it', async () => {
    const { user } = setup();
    await goTo(user, 'Contenido');
    await user.click(cell(3, 3));
    await user.paste('a\tb\nc\td');
    expect(cell(3, 3)).toHaveValue('a');
    expect(cell(4, 4)).toHaveValue('d');
  });

  it('navigates the grid with arrows, Tab, Shift+Tab and Enter', async () => {
    const { user } = setup();
    await goTo(user, 'Contenido');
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
    await user.keyboard('{Enter}{Enter}');
    expect(cell(4, 1)).toHaveFocus(); // Enter on the last row adds one
  });

  it('moves between cells with Left/Right only at the text edges', async () => {
    const { user } = setup();
    await goTo(user, 'Contenido');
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
    await goTo(user, 'Contenido');
    await user.click(cell(1, 1));
    await user.keyboard('A & B{Tab}100%');
    await insert(user);
    expect(controller.insert).toHaveBeenCalledTimes(1);
    expect(vi.mocked(controller.insert).mock.calls[0]![1]).toEqual({ block: true });
    expect(inserted(controller)).toContain('\\toprule'); // booktabs preamble found -> booktabs default
    expect(inserted(controller)).toContain('\\textbf{A \\& B} & \\textbf{100\\%}');
  });

  it('aligns, inserts and deletes from the column and row menus', async () => {
    const { controller, user } = setup();
    await goTo(user, 'Contenido');
    await user.type(cell(1, 1), 'x');
    await user.click(screen.getByRole('button', { name: 'Acciones de la columna 1' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Alinear a la derecha' }));
    await user.click(screen.getByRole('button', { name: 'Acciones de la columna 1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Insertar a la izquierda' }));
    expect(cell(1, 2)).toHaveValue('x');
    await user.click(screen.getByRole('button', { name: 'Acciones de la fila 1' }));
    await user.click(screen.getByRole('menuitem', { name: 'Insertar arriba' }));
    expect(cell(2, 2)).toHaveValue('x');
    await insert(user);
    expect(inserted(controller)).toContain('\\begin{tabular}{rrll}');
  });

  it('deletes a row with data at once and can undo it', async () => {
    const { user } = setup();
    await goTo(user, 'Contenido');
    await user.type(cell(2, 1), 'keep');
    await user.click(screen.getByRole('button', { name: 'Acciones de la fila 2' }));
    await user.click(screen.getByRole('menuitem', { name: 'Eliminar fila' }));
    expect(screen.queryByRole('textbox', { name: /^Fila 3/ })).not.toBeInTheDocument();
    expect(screen.getByText('Fila 2 eliminada')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(cell(2, 1)).toHaveValue('keep');
    expect(screen.queryByText('Fila 2 eliminada')).not.toBeInTheDocument();
  });

  it('warns when booktabs is selected but the preamble does not load it', async () => {
    const { user } = setup('\\documentclass{article}\n\\begin{document}\n\\end{document}');
    await goTo(user, 'Aspecto');
    expect(screen.queryByText(/Falta el paquete/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Booktabs' }));
    expect(screen.getByText('Falta el paquete booktabs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copiar \\usepackage{booktabs}' }));
    expect(await navigator.clipboard.readText()).toBe('\\usepackage{booktabs}');
  });

  it('marks a cell as raw LaTeX only through the explicit toggle', async () => {
    const { controller, user } = setup();
    await goTo(user, 'Contenido');
    await user.click(cell(1, 1));
    await user.keyboard('x_1');
    await user.click(screen.getByRole('button', { name: /como LaTeX sin procesar/ }));
    expect(screen.getByRole('textbox', { name: /columna 1 \(LaTeX sin procesar\)/ })).toBeInTheDocument();
    await insert(user);
    expect(inserted(controller)).toContain('\\textbf{x_1}');
  });

  it('disables Insert with an inline validation when a label has no caption', async () => {
    const { controller, user } = setup();
    await goTo(user, 'Aspecto');
    await user.type(screen.getByRole('textbox', { name: 'Etiqueta (opcional)' }), 'tab:x');
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeDisabled();
    expect(screen.getByText('Añade un título para usar la etiqueta')).toBeInTheDocument();
    // The shortcut from another step does not insert either: it goes to the problem.
    await goTo(user, 'Contenido');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(controller.insert).not.toHaveBeenCalled();
    await user.type(screen.getByRole('textbox', { name: 'Título' }), 'Resultados');
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeEnabled();
  });

  it('inserts only the tabular when the table does not float', async () => {
    const { controller, user } = setup();
    await goTo(user, 'Aspecto');
    await user.type(screen.getByRole('textbox', { name: 'Título' }), 'Resultados');
    await user.click(screen.getByRole('switch', { name: 'Flotante, con título' }));
    expect(screen.getByRole('textbox', { name: 'Título' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(inserted(controller)).toMatch(/^\\begin\{tabular\}/);
    expect(inserted(controller)).not.toContain('caption');
  });

  it('shows the code on demand', async () => {
    const { user } = setup();
    await goTo(user, 'Aspecto');
    expect(screen.queryByText(/begin\{tabular\}/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Código' }));
    expect(screen.getByText(/begin\{tabular\}/)).toBeInTheDocument();
  });

  it('a double click on Next does not insert', async () => {
    const { controller, user } = setup();
    await goTo(user, 'Contenido');
    await user.dblClick(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeInTheDocument();
    expect(controller.insert).not.toHaveBeenCalled();
  });

  it('cancel without edits closes without inserting', async () => {
    const { controller, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(controller.insert).not.toHaveBeenCalled();
  });

  it('Escape with pending edits asks for confirmation and never inserts', async () => {
    const { controller, user } = setup();
    await goTo(user, 'Contenido');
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
    await insert(user);
    expect(await screen.findByText('El documento cambió')).toBeInTheDocument();
    expect(controller.cancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Revalidar ubicación' }));
    expect(controller.revalidate).toHaveBeenCalled();
    expect(screen.queryByText('El documento cambió')).not.toBeInTheDocument();
  });
});
