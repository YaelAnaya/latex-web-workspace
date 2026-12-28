import { EditorView } from '@codemirror/view';
import { useEffect, useRef } from 'react';
import { usePreferencesStore } from '@/stores/preferences-store';
import { useSelectionStore } from '@/stores/selection-store';
import { useEditorSessionInstance } from '../editor-context';

/**
 * Hosts the single CodeMirror view of the open project. The view is created
 * once; tab switches swap EditorState inside EditorSession, preserving
 * per-tab undo history, selection and scroll.
 */
export function CodeEditor() {
  const session = useEditorSessionInstance();
  const hostRef = useRef<HTMLDivElement>(null);
  const fontSize = usePreferencesStore((s) => s.editorFontSize);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const setCursor = useSelectionStore.getState().setCursor;
    let lastLine = -1;
    let lastCol = -1;
    let lastActive: string | null = null;
    const reportCursor = () => {
      if (!session.getActivePath()) {
        lastLine = lastCol = -1;
        setCursor(null);
        return;
      }
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      const col = head - line.from + 1;
      if (line.number !== lastLine || col !== lastCol) {
        lastLine = line.number;
        lastCol = col;
        setCursor({ line: line.number, col });
      }
    };
    const view = new EditorView({
      parent: host,
      dispatchTransactions: (trs) => {
        for (const tr of trs) session.applyTransaction(tr);
        reportCursor();
      },
    });
    session.attachView(view);
    reportCursor();
    // Tab switches replace the state without a transaction: refresh the cursor.
    const unsubscribe = session.subscribe(() => {
      const active = session.getActivePath();
      if (active !== lastActive) {
        lastActive = active;
        reportCursor();
      }
    });
    return () => {
      unsubscribe();
      session.detachView();
      view.destroy();
      setCursor(null);
    };
  }, [session]);

  return (
    <div
      ref={hostRef}
      className="h-full min-h-0 overflow-hidden"
      style={{ '--editor-font-size': `${fontSize}px` } as React.CSSProperties}
    />
  );
}
