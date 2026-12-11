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
vi.mock('../lib/load-mathlive', () => ({ loadMathLive: () => Promise.resolve({}) }));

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

function setup({ source = SOURCE_WITH_AMSMATH, existing = null, insert }: { source?: string; existing?: MathExpression | null; insert?: BuildersController['insert'] } = {}) {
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
      guard: { from: 0, to: 0, expectedText: existing ? '$x$' : '', expectedBefore: '', expectedAfter: '' },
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

const latexField = () => screen.getByRole('textbox', { name: /LaTeX de la fórmula/ });

describe('EquationDialog', () => {
  it('is an accessible dialog with labelled controls and loads the editor lazily', async () => {
    setup();
    expect(screen.getByRole('dialog', { name: 'Insertar ecuación' })).toBeInTheDocument();
    expect(await screen.findByTestId('mathinput-Fórmula')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /En línea/ })).toBeChecked();
    expect(latexField()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeDisabled(); // empty formula
  });

  it.each([
    ['En línea', '\\(\\frac{a}{b}\\)', false],
    ['Destacada', '\\[\n  \\frac{a}{b}\n\\]', false],
    ['Numerada', '\\begin{equation}\n  \\frac{a}{b}\n\\end{equation}', true],
  ])('inserts in %s mode through the controller', async (modeName, expected, block) => {
    const { controller, user } = setup();
    await user.click(latexField());
    await user.paste('\\frac{a}{b}');
    await user.click(screen.getByRole('radio', { name: new RegExp(modeName) }));
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(controller.insert).toHaveBeenCalledWith(expected, { block });
  });

  it('adds a validated label to the numbered environment', async () => {
    const { controller, user } = setup();
    await user.click(latexField());
    await user.paste('E=mc^2');
    await user.click(screen.getByRole('radio', { name: /Numerada/ }));
    await user.type(screen.getByRole('textbox', { name: /Etiqueta/ }), 'eq:e');
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(controller.insert).toHaveBeenCalledWith('\\begin{equation}\n  \\label{eq:e}\n  E=mc^2\n\\end{equation}', { block: true });
  });

  it('blocks an invalid label', async () => {
    const { user } = setup();
    await user.click(latexField());
    await user.paste('x');
    await user.click(screen.getByRole('radio', { name: /Numerada/ }));
    await user.type(screen.getByRole('textbox', { name: /Etiqueta/ }), 'bad label');
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeDisabled();
    expect(screen.getByText(/La etiqueta solo admite/)).toBeInTheDocument();
  });

  it('inserts palette snippets into the field (placeholders block insertion)', async () => {
    const { user } = setup();
    await screen.findByTestId('mathinput-Fórmula');
    await user.click(screen.getByRole('button', { name: 'Fracción' }));
    expect(latexField()).toHaveValue('\\frac{}{}');
  });

  it('warns about a missing amsmath for matrices, with the line to add', async () => {
    const { user } = setup({ source: SOURCE_PLAIN });
    await user.click(latexField());
    await user.paste('\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix}');
    expect(await screen.findByText('Falta un paquete en el preámbulo')).toBeInTheDocument();
    expect(screen.getByText('\\usepackage{amsmath}')).toBeInTheDocument();
  });

  it('does not warn when the preamble already loads the package', async () => {
    const { user } = setup();
    await user.click(latexField());
    await user.paste('\\begin{pmatrix}1\\end{pmatrix}');
    expect(screen.queryByText('Falta un paquete en el preámbulo')).not.toBeInTheDocument();
  });

  it('says it cannot check the preamble of a file without \\documentclass', async () => {
    const { user } = setup({ source: '\\section{x}' });
    await user.click(latexField());
    await user.paste('\\mathbb{R}');
    expect(await screen.findByText('No se pudo comprobar el preámbulo')).toBeInTheDocument();
  });

  it('refuses to insert while MathLive placeholders remain', async () => {
    const { user } = setup();
    await user.click(latexField());
    await user.paste('\\frac{\\placeholder{}}{2}');
    expect(screen.getByText('Hay huecos sin rellenar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Insertar' })).toBeDisabled();
  });

  describe('editing an existing expression', () => {
    const existing: MathExpression = { mode: 'inline', latex: 'x', label: '' };

    it('preloads the original, offers Replace only after a change', async () => {
      const { controller, user } = setup({ existing });
      expect(screen.getByRole('dialog', { name: 'Editar ecuación' })).toBeInTheDocument();
      expect(latexField()).toHaveValue('x');
      expect(screen.getByText('$x$')).toBeInTheDocument(); // original shown
      expect(screen.getByRole('button', { name: 'Reemplazar' })).toBeDisabled();
      await user.type(latexField(), '^2');
      await user.click(screen.getByRole('button', { name: 'Reemplazar' }));
      expect(controller.insert).toHaveBeenCalledWith('\\(x^2\\)', { block: false });
    });

    it('reports unsupported commands and keeps the original untouched (Replace stays disabled)', async () => {
      stub.unsupportedOnReady = ['\\weirdcmd'];
      try {
        setup({ existing: { mode: 'inline', latex: '\\weirdcmd{x}', label: '' } });
        expect(await screen.findByText('Comandos no compatibles con el editor visual')).toBeInTheDocument();
        expect(screen.getByText(/\\weirdcmd/, { selector: 'code' })).toBeInTheDocument();
        expect(latexField()).toHaveValue('\\weirdcmd{x}');
        expect(screen.getByRole('button', { name: 'Reemplazar' })).toBeDisabled();
      } finally {
        stub.unsupportedOnReady = [];
      }
    });
  });

  it('keeps the draft and offers revalidation when the version guard rejects the insertion', async () => {
    const { controller, user } = setup({ insert: () => ({ ok: false, reason: 'stale' }) });
    await user.click(latexField());
    await user.paste('x+1');
    await user.click(screen.getByRole('button', { name: 'Insertar' }));
    expect(await screen.findByText('El documento cambió')).toBeInTheDocument();
    expect(controller.cancel).not.toHaveBeenCalled();
    expect(latexField()).toHaveValue('x+1');
    await user.click(screen.getByRole('button', { name: 'Revalidar ubicación' }));
    expect(controller.revalidate).toHaveBeenCalled();
    expect(screen.queryByText('El documento cambió')).not.toBeInTheDocument();
  });

  it('cancel and Escape never insert; with edits they ask before discarding', async () => {
    const { controller, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(controller.insert).not.toHaveBeenCalled();
  });

  it('Escape with pending edits confirms first', async () => {
    const { controller, user } = setup();
    await user.click(latexField());
    await user.paste('x');
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog', { name: '¿Descartar los cambios?' })).toBeInTheDocument();
    expect(controller.cancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(controller.insert).not.toHaveBeenCalled();
  });
});
