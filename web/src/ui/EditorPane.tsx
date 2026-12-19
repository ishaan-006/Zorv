import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { defaultKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  applyRemoteTextToView,
  setViewText,
  updateRemoteCursors,
  zorvCollab,
  type LocalTextChange,
  type RemotePeerCursor,
} from '@zorv/codemirror';

export type { LocalTextChange, RemotePeerCursor };

export interface EditorPaneHandle {
  applyRemoteText: (nextText: string) => void;
  setInitialText: (text: string) => void;
}

interface EditorPaneProps {
  initialText: string;
  remotePeers: RemotePeerCursor[];
  onLocalChanges: (changes: LocalTextChange[]) => void;
  onCursorChange: (offset: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
}

export const EditorPane = forwardRef<EditorPaneHandle, EditorPaneProps>(function EditorPane(
  { initialText, remotePeers, onLocalChanges, onCursorChange, onUndo, onRedo },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onLocalChangesRef = useRef(onLocalChanges);
  const onCursorChangeRef = useRef(onCursorChange);
  const onUndoRef = useRef(onUndo);
  const onRedoRef = useRef(onRedo);

  onLocalChangesRef.current = onLocalChanges;
  onCursorChangeRef.current = onCursorChange;
  onUndoRef.current = onUndo;
  onRedoRef.current = onRedo;

  useImperativeHandle(
    ref,
    () => ({
      applyRemoteText(nextText: string) {
        if (viewRef.current) {
          applyRemoteTextToView(viewRef.current, nextText);
        }
      },
      setInitialText(text: string) {
        if (viewRef.current) {
          setViewText(viewRef.current, text);
        }
      },
    }),
    [],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const collab = zorvCollab(
      {
        applyLocalChanges(changes) {
          onLocalChangesRef.current(changes);
        },
      },
      {
        setLocalCursor(offset) {
          onCursorChangeRef.current(offset);
        },
      },
    );

    const crdtUndoKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-z',
          run: () => {
            onUndoRef.current?.();
            return true;
          },
        },
        {
          key: 'Mod-Shift-z',
          run: () => {
            onRedoRef.current?.();
            return true;
          },
        },
        {
          key: 'Ctrl-y',
          run: () => {
            onRedoRef.current?.();
            return true;
          },
        },
      ]),
    );

    const state = EditorState.create({
      doc: initialText,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        crdtUndoKeymap,
        keymap.of(defaultKeymap),
        markdown(),
        oneDark,
        collab,
        EditorView.lineWrapping,
      ],
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (viewRef.current) {
      updateRemoteCursors(viewRef.current, remotePeers);
    }
  }, [remotePeers]);

  return <div ref={containerRef} className="editor-pane" />;
});
