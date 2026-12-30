import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useImperativeHandle, type Ref } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { scanPreamble } from '../../lib/preamble';
import type { BuildersController, BuilderRequest } from '../../use-builders';
import type { MathExpression } from '../lib/latex';
import type { MathInputHandle } from './MathInput';
import { EquationDialog } from './EquationDialog';

// MathLive needs a real browser (custom elements, layout); the dialog logic is tested against a stub.
vi.mock('../lib/load-mathlive', () => ({ loadMathLive: () => mathlive.load() }));

const mathlive = vi.hoisted(() => ({ load: (): Promise<unknown> => Promise.resolve({ convertLatexToMarkup: () => '' }) }));
const stub = vi.hoisted(() => ({ unsupportedOnReady: [] as string[] }));
vi.mock('./MathInput', () => ({
  MathInput: ({
    ref,
    label,
    onReady,
    onUserInput,
  }: {
    ref?: Ref<MathInputHandle>;
    label: string;
    onReady?: (u: string[]) => void;
    onUserInput?: (latex: string, u: string[]) => void;
  }) => {
    useImperativeHandle(ref, () => ({
      setLatex: () => undefined,
      insert: (latex) => onUserInput?.(latex.replace(/#[0?]/g, ''), []),
      focus: () => undefined,
      unsupportedCommands: () => [],
    }));
    if (onReady && stub.unsupportedOnReady.length) queueMicrotask(() => onReady(stub.unsupportedOnReady));
    return <div data-testid={`mathinput-${label}`} />;
  },
}));

const SOURCE_WITH_AMSMATH = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\end{document}';
const SOURCE_PLAIN = '\\documentclass{article}\n\\begin{document}\n\\end{document}';

function setup({ source = SOURCE_WITH_AMSMATH, existing = null, insert, around = { expectedBefore: '', expectedAfter: '' } }: { source?: string; existing?: MathExpression | null; insert?: BuildersController['insert']; around?: { expectedBefore: string; expectedAfter: string } } = {}) {
  const controller: BuildersController = {
    canInsert: true,
    request: null,
    open: vi.fn(),
    cancel: vi.fn(),
    insert: vi.fn<BuildersController['insert']>(insert ?? (() => ({ ok: true }))),
    revalidate: vi.fn(() => true),
    restoreFocus: vi.fn(),
  };
  const request: BuilderRequest = {
    id: 1,
    kind: 'equation',
    context: {
      path: 'main.tex',
      fileName: 'main.tex',
      guard: { from: 0, to: 0, expectedText: existing ? '$x$' : '', ...around },
      preamble: scanPreamble(source),
      existing,
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EquationDialog request={request} controller={controller} />
    </QueryClientProvider>,
  );
  return { controller, user: userEvent.setup() };
}

type User = ReturnType<typeof userEvent.setup>;
const goTo = (user: User, step: 'Plantilla' | 'Fórmula' | 'Colocación') => user.click(screen.getByRole('button', { name: new RegExp(`^\\d\\s*${step}$`) }));
const latexField = () => screen.getByRole('textbox', { name: 'LaTeX de la fórmula' });
/** Writes the formula in the LaTeX view of the second step. */
async function writeLatex(user: User, latex: string) {
  await goTo(user, 'Fórmula');
  await screen.findByTestId('mathinput-Fórmula');
  await user.click(screen.getByRole('button', { name: 'LaTeX de la fórmula' }));
  await user.clear(latexField());
  await user.paste(latex);
}

describe('EquationDialog', () => {
  it('starts from a template and continues in the formula', async () => {
    const { user } = setup();
    expect(screen.getByRole('dialog', { name: 'Insertar ecuación' })).toBeInTheDocument();
    expect(screen.queryByTestId('mathinput-Fórmula')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Fracción' }));
    expect(await screen.findByTestId('mathinput-Fórmula')).toBeInTheDocument();
    expect(screen.getByText('Completa los huecos para insertar')).toBeInTheDocument();
    await goTo(user, 'Colocación');
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeDisabled(); // unfilled holes
  });

  it.each([
    ['En el texto', '\\(\\frac{a}{b}\\)', false],
    ['Centrada', '\\[\n  \\frac{a}{b}\n\\]', false],
    ['Numerada', '\\begin{equation}\n  \\frac{a}{b}\n\\end{equation}', true],
  ])('inserts in %s mode through the controller', async (modeName, expected, block) => {
    const { controller, user } = setup();
    await writeLatex(user, '\\frac{a}{b}');
    await goTo(user, 'Colocación');
    await user.click(screen.getByRole('radio', { name: modeName }));
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(controller.insert).toHaveBeenCalledWith(expected, { block });
  });

  it.each([
    ['on a line of its own', { expectedBefore: 'texto\n', expectedAfter: '\nmás' }, 'Centrada'],
    ['inside a sentence', { expectedBefore: 'donde ', expectedAfter: ' es' }, 'En el texto'],
  ])('proposes the placement from the cursor: %s', async (_case, around, expected) => {
    const { user } = setup({ around });
    await goTo(user, 'Colocación');
    expect(screen.getByRole('radio', { name: expected })).toBeChecked();
  });

  it('adds a validated label to the numbered environment', async () => {
    const { controller, user } = setup();
    await writeLatex(user, 'E=mc^2');
    await goTo(user, 'Colocación');
    await user.click(screen.getByRole('radio', { name: 'Numerada' }));
    await user.type(screen.getByRole('textbox', { name: /Etiqueta/ }), 'eq:e');
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(controller.insert).toHaveBeenCalledWith('\\begin{equation}\n  \\label{eq:e}\n  E=mc^2\n\\end{equation}', { block: true });
  });

  it('blocks an invalid label', async () => {
    const { user } = setup();
    await writeLatex(user, 'x');
    await goTo(user, 'Colocación');
    await user.click(screen.getByRole('radio', { name: 'Numerada' }));
    await user.type(screen.getByRole('textbox', { name: /Etiqueta/ }), 'bad label');
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeDisabled();
    expect(screen.getByText(/La etiqueta solo admite/)).toBeInTheDocument();
  });

  it('inserts symbols into the field', async () => {
    const { user } = setup();
    await goTo(user, 'Fórmula');
    await screen.findByTestId('mathinput-Fórmula');
    await user.click(screen.getByRole('button', { name: 'Raíz cuadrada' }));
    await user.click(screen.getByRole('button', { name: 'LaTeX de la fórmula' }));
    expect(latexField()).toHaveValue('\\sqrt{}');
  });

  it('a template never loses a written formula: it can be undone', async () => {
    const { user } = setup();
    await writeLatex(user, 'a+b');
    await goTo(user, 'Plantilla');
    await user.click(screen.getByRole('button', { name: 'Raíz' }));
    await user.click(screen.getByRole('button', { name: 'Deshacer' }));
    await user.click(screen.getByRole('button', { name: 'LaTeX de la fórmula' }));
    expect(latexField()).toHaveValue('a+b');
  });

  it('warns about a missing amsmath for matrices, with the line to add', async () => {
    const { user } = setup({ source: SOURCE_PLAIN });
    await writeLatex(user, '\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix}');
    expect(screen.getByText('Falta el paquete amsmath')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copiar \\usepackage{amsmath}' })).toBeInTheDocument();
  });

  it('does not warn when the preamble already loads the package', async () => {
    const { user } = setup();
    await writeLatex(user, '\\begin{pmatrix}1\\end{pmatrix}');
    expect(screen.queryByText(/Falta el paquete/)).not.toBeInTheDocument();
  });

  it('says it cannot check the preamble of a file without \\documentclass', async () => {
    const { user } = setup({ source: '\\section{x}' });
    await writeLatex(user, '\\mathbb{R}');
    expect(screen.getByText('No se pudo comprobar el preámbulo')).toBeInTheDocument();
  });

  it('Cmd/Ctrl+Enter inserts from any step, or goes to what is missing', async () => {
    const { controller, user } = setup();
    await goTo(user, 'Colocación');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(controller.insert).not.toHaveBeenCalled();
    expect(await screen.findByTestId('mathinput-Fórmula')).toBeInTheDocument();
    await writeLatex(user, 'x');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(controller.insert).toHaveBeenCalledWith('\\[\n  x\n\\]', { block: false });
  });

  it('falls back to LaTeX when the visual editor cannot load', async () => {
    const original = mathlive.load;
    mathlive.load = () => Promise.reject(new Error('offline'));
    try {
      const { controller, user } = setup();
      await goTo(user, 'Fórmula');
      expect(await screen.findByText('No se pudo cargar el editor de fórmulas')).toBeInTheDocument();
      await user.type(latexField(), 'x');
      await user.keyboard('{Control>}{Enter}{/Control}');
      expect(controller.insert).toHaveBeenCalled();
    } finally {
      mathlive.load = original;
    }
  });

  describe('editing an existing expression', () => {
    const existing: MathExpression = { mode: 'inline', latex: 'x', label: '' };

    it('opens on the formula and offers Replace only after a change', async () => {
      const { controller, user } = setup({ existing });
      expect(screen.getByRole('dialog', { name: 'Editar ecuación' })).toBeInTheDocument();
      expect(await screen.findByTestId('mathinput-Fórmula')).toBeInTheDocument();
      await goTo(user, 'Colocación');
      expect(screen.getByRole('radio', { name: 'En el texto' })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Reemplazar' })).toBeDisabled();
      await writeLatex(user, 'x^2');
      await goTo(user, 'Colocación');
      await user.click(screen.getByRole('button', { name: 'Reemplazar' }));
      expect(controller.insert).toHaveBeenCalledWith('\\(x^2\\)', { block: false });
    });

    it('reports unsupported commands and keeps the original untouched (Replace stays disabled)', async () => {
      stub.unsupportedOnReady = ['\\weirdcmd'];
      try {
        const { user } = setup({ existing: { mode: 'inline', latex: '\\weirdcmd{x}', label: '' } });
        expect(await screen.findByText('El editor visual no reconoce \\weirdcmd')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'LaTeX de la fórmula' }));
        expect(latexField()).toHaveValue('\\weirdcmd{x}');
        await goTo(user, 'Colocación');
        expect(screen.getByRole('button', { name: 'Reemplazar' })).toBeDisabled();
      } finally {
        stub.unsupportedOnReady = [];
      }
    });
  });

  it('keeps the draft and offers revalidation when the version guard rejects the insertion', async () => {
    const { controller, user } = setup({ insert: () => ({ ok: false, reason: 'stale' }) });
    await writeLatex(user, 'x+1');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(await screen.findByText('El documento cambió')).toBeInTheDocument();
    expect(controller.cancel).not.toHaveBeenCalled();
    expect(latexField()).toHaveValue('x+1');
    await user.click(screen.getByRole('button', { name: 'Revalidar ubicación' }));
    expect(controller.revalidate).toHaveBeenCalled();
    expect(screen.queryByText('El documento cambió')).not.toBeInTheDocument();
  });

  it('cancel without edits closes and never inserts', async () => {
    const { controller, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(controller.insert).not.toHaveBeenCalled();
  });

  it('Escape with pending edits confirms first', async () => {
    const { controller, user } = setup();
    await writeLatex(user, 'x');
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog', { name: '¿Descartar los cambios?' })).toBeInTheDocument();
    expect(controller.cancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(controller.insert).not.toHaveBeenCalled();
  });
});
