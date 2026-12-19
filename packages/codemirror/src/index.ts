import { Annotation, StateEffect, StateField, type AnnotationType, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';

export interface LocalTextChange {
  fromA: number;
  toA: number;
  inserted: string;
}

export interface RemotePeerCursor {
  peerId: string;
  cursor: number;
  color: string;
}

export interface ZorvCollabDoc {
  applyLocalChanges: (changes: LocalTextChange[]) => void | Promise<void>;
}

export interface ZorvAwareness {
  setLocalCursor?: (offset: number) => void;
  subscribe?: (listener: (peers: RemotePeerCursor[]) => void) => () => void;
}

export interface ZorvCollabOptions {
  remoteSyncAnnotation?: AnnotationType<boolean>;
}

export const remoteSyncAnnotation = Annotation.define<boolean>();

export const setRemoteCursorsEffect = StateEffect.define<RemotePeerCursor[]>();

class RemoteCursorWidget extends WidgetType {
  constructor(private readonly peer: RemotePeerCursor) {
    super();
  }

  eq(other: RemoteCursorWidget): boolean {
    return (
      other.peer.peerId === this.peer.peerId &&
      other.peer.cursor === this.peer.cursor &&
      other.peer.color === this.peer.color
    );
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('span');
    wrapper.className = 'cm-remote-cursor';
    wrapper.style.setProperty('--peer-color', this.peer.color);

    const label = document.createElement('span');
    label.className = 'cm-remote-cursor-label';
    label.textContent = this.peer.peerId.slice(0, 8);
    wrapper.appendChild(label);
    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

type DecorationSetType = ReturnType<typeof Decoration.set>;

function buildCursorDecorations(peers: RemotePeerCursor[], docLength: number): DecorationSetType {
  const sorted = [...peers]
    .map((p) => {
      const raw = Number.isFinite(p.cursor) ? Math.trunc(p.cursor) : 0;
      return { ...p, cursor: Math.max(0, Math.min(docLength, raw)) };
    })
    .sort((a, b) => a.cursor - b.cursor);

  const ranges: Range<Decoration>[] = sorted.map((peer) =>
    Decoration.widget({
      widget: new RemoteCursorWidget(peer),
      side: 1,
    }).range(peer.cursor),
  );

  return Decoration.set(ranges);
}

export const remoteCursorsField = StateField.define<DecorationSetType>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    let latestPeers: RemotePeerCursor[] | null = null;
    for (const effect of tr.effects) {
      if (effect.is(setRemoteCursorsEffect)) {
        latestPeers = effect.value;
      }
    }
    if (latestPeers !== null) {
      return buildCursorDecorations(latestPeers, tr.newDoc.length);
    }
    if (tr.docChanged) {
      return decorations.map(tr.changes);
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

export function computeMinimalDiff(
  prev: string,
  next: string,
): { from: number; to: number; insert: string } | null {
  if (prev === next) {
    return null;
  }
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start += 1;
  }
  if (
    start > 0 &&
    ((start < prev.length && isLowSurrogate(prev.charCodeAt(start))) ||
      (start < next.length && isLowSurrogate(next.charCodeAt(start)))) &&
    isHighSurrogate(prev.charCodeAt(start - 1))
  ) {
    start -= 1;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (prevEnd > start && nextEnd > start && prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  if (
    ((prevEnd > start && prevEnd < prev.length && isHighSurrogate(prev.charCodeAt(prevEnd - 1)) && isLowSurrogate(prev.charCodeAt(prevEnd))) ||
      (nextEnd > start && nextEnd < next.length && isHighSurrogate(next.charCodeAt(nextEnd - 1)) && isLowSurrogate(next.charCodeAt(nextEnd))))
  ) {
    prevEnd += 1;
    nextEnd += 1;
  }
  return {
    from: start,
    to: prevEnd,
    insert: next.slice(start, nextEnd),
  };
}

export function applyRemoteTextToView(
  view: EditorView,
  nextText: string,
  syncAnnotation: AnnotationType<boolean> = remoteSyncAnnotation,
): void {
  if (view.composing) {
    return;
  }
  const currentText = view.state.doc.toString();
  const diff = computeMinimalDiff(currentText, nextText);
  if (!diff) {
    return;
  }
  view.dispatch({
    changes: diff,
    annotations: syncAnnotation.of(true),
  });
}

export function setViewText(
  view: EditorView,
  text: string,
  syncAnnotation: AnnotationType<boolean> = remoteSyncAnnotation,
): void {
  const currentText = view.state.doc.toString();
  if (currentText === text) {
    return;
  }
  view.dispatch({
    changes: { from: 0, to: currentText.length, insert: text },
    annotations: syncAnnotation.of(true),
  });
}

export function updateRemoteCursors(view: EditorView, peers: RemotePeerCursor[]): void {
  view.dispatch({
    effects: setRemoteCursorsEffect.of(peers),
  });
}

export function zorvCollab(
  doc: ZorvCollabDoc,
  awareness?: ZorvAwareness | null,
  options?: ZorvCollabOptions,
): Extension {
  const syncMarker = options?.remoteSyncAnnotation ?? remoteSyncAnnotation;

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      const edits: LocalTextChange[] = [];
      for (const tr of update.transactions) {
        if (!tr.docChanged || tr.annotation(syncMarker)) {
          continue;
        }
        tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
          edits.push({
            fromA,
            toA,
            inserted: inserted.toString(),
          });
        });
      }
      if (edits.length > 0) {
        void doc.applyLocalChanges(edits);
      }
    }

    if ((update.selectionSet || update.docChanged) && awareness?.setLocalCursor) {
      awareness.setLocalCursor(update.state.selection.main.head);
    }
  });

  const extensions: Extension[] = [remoteCursorsField, updateListener];

  if (awareness?.subscribe) {
    const subscribe = awareness.subscribe;
    const awarenessPlugin = ViewPlugin.fromClass(
      class {
        private readonly unsubscribe: () => void;
        private destroyed = false;

        constructor(view: EditorView) {
          this.unsubscribe = subscribe((peers) => {
            queueMicrotask(() => {
              if (!this.destroyed) {
                updateRemoteCursors(view, peers);
              }
            });
          });
        }

        destroy(): void {
          this.destroyed = true;
          this.unsubscribe();
        }
      },
    );
    extensions.push(awarenessPlugin);
  }

  return extensions;
}
