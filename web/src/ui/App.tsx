import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getOrCreateRoomKeyStateFromHash, type RoomKeyStatus } from '../net/crypto';
import { P2PTransport, type TrafficEvent, type TransportMode } from '../net/transport';
import type { DocStats, WorkerRequest, WorkerResponse } from '../worker/crdt.worker';
import { appendDelta, loadRoomState, saveSnapshot } from '../worker/persistence';
import { EditorPane, type EditorPaneHandle, type LocalTextChange, type RemotePeerCursor } from './EditorPane';
import { InspectorPanel } from './InspectorPanel';
import { MarkdownPreview } from './MarkdownPreview';

const PEER_COLORS = ['#58a6ff', '#3fb950', '#d29922', '#bc8cff', '#ff7b72', '#39d353', '#f778ba'];

const INITIAL_STATS: DocStats = {
  activeChars: 0,
  tombstoneChars: 0,
  blockCount: 0,
  pendingOps: 0,
  rawBytes: 0,
  compressedBytes: 0,
};

function generateRoomId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `studio-${hex}`;
}

function getOrCreateRoomId(): string {
  const url = new URL(window.location.href);
  const existing = url.searchParams.get('room')?.trim();
  if (existing) {
    return existing;
  }
  const generated = generateRoomId();
  url.searchParams.set('room', generated);
  window.history.replaceState(null, '', url.toString());
  return generated;
}

function generateIdentity(): { clientId: string; peerId: string } {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return {
    clientId: BigInt(`0x${hex}`).toString(),
    peerId: `peer-${hex.slice(0, 8)}`,
  };
}

function colorForPeer(peerId: string): string {
  let hash = 0;
  for (let i = 0; i < peerId.length; i += 1) {
    hash = (hash * 31 + peerId.charCodeAt(i)) >>> 0;
  }
  return PEER_COLORS[hash % PEER_COLORS.length];
}

function readSignalingUrl(): string {
  const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
  const configured = meta.env?.VITE_SIGNALING_URL?.trim();
  if (configured) {
    return configured;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.hostname}:8080`;
}

function validateWsRelayUrl(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = new URL(raw);
    const isLocalhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol === 'wss:') {
      return parsed.toString();
    }
    if (parsed.protocol === 'ws:' && (window.location.protocol !== 'https:' || isLocalhost)) {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readInitialTransportConfig(): { mode: TransportMode; wsRelayUrl?: string } {
  const params = new URLSearchParams(window.location.search);
  const modeParam = params.get('mode')?.trim();
  const wsParam = validateWsRelayUrl(params.get('ws')?.trim());
  if (modeParam === 'ws-relay' || modeParam === 'webrtc' || modeParam === 'broadcast') {
    return { mode: modeParam, wsRelayUrl: wsParam };
  }
  const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
  const configuredSignaling = meta.env?.VITE_SIGNALING_URL?.trim();
  const isLocalhost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  if (configuredSignaling && !isLocalhost) {
    return { mode: 'webrtc', wsRelayUrl: wsParam };
  }
  return { mode: 'broadcast', wsRelayUrl: wsParam };
}

export function App() {
  const [roomId] = useState<string>(() => getOrCreateRoomId());
  const initialTransport = useMemo(() => readInitialTransportConfig(), []);
  const identity = useMemo(() => generateIdentity(), []);

  const [ready, setReady] = useState(false);
  const [initialText, setInitialText] = useState('');
  const [previewText, setPreviewText] = useState('');
  const [showPreview, setShowPreview] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const [copied, setCopied] = useState(false);

  const [transportMode, setTransportMode] = useState<TransportMode>(initialTransport.mode);
  const [connectionStatus, setConnectionStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [connectedPeers, setConnectedPeers] = useState<string[]>([]);
  const [offline, setOffline] = useState(false);
  const [latencyMs, setLatencyMs] = useState(0);
  const [reorderEnabled, setReorderEnabled] = useState(false);
  const [dropRate, setDropRate] = useState(0);

  const [stats, setStats] = useState<DocStats>(INITIAL_STATS);
  const [trafficLog, setTrafficLog] = useState<TrafficEvent[]>([]);
  const [remoteCursorsMap, setRemoteCursorsMap] = useState<Record<string, RemotePeerCursor>>({});
  const [cryptoKey, setCryptoKey] = useState<CryptoKey | null>(null);
  const [roomKeyStatus, setRoomKeyStatus] = useState<RoomKeyStatus>('active');
  const [decryptFailures, setDecryptFailures] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const editorRef = useRef<EditorPaneHandle | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const transportRef = useRef<P2PTransport | null>(null);
  const cryptoKeyRef = useRef<CryptoKey | null>(null);
  const reqIdRef = useRef(0);
  const pendingRef = useRef(new Map<number, { resolve: (res: WorkerResponse) => void; reject: (err: Error) => void }>());
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingLocalCountRef = useRef<number>(0);
  const sawRemoteWhilePendingRef = useRef<boolean>(false);
  const knownOpIdsRef = useRef<Set<number>>(new Set());
  const lastCursorSentRef = useRef<number>(0);

  const callWorker = useCallback(<T extends WorkerResponse>(req: WorkerRequest): Promise<T> => {
    const worker = workerRef.current;
    if (!worker) {
      return Promise.reject(new Error('CRDT worker not initialized'));
    }
    const id = ++reqIdRef.current;
    return new Promise<T>((resolve, reject) => {
      pendingRef.current.set(id, {
        resolve: (res) => resolve(res as T),
        reject,
      });
      worker.postMessage({ ...req, id });
    });
  }, []);

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = queueRef.current.then(task, task);
    queueRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }, []);

  const refreshStatsAndText = useCallback(
    async (syncEditor: boolean) => {
      const [statsRes, textRes, undoRes] = await Promise.all([
        callWorker<Extract<WorkerResponse, { type: 'getStats' }>>({ type: 'getStats' }),
        callWorker<Extract<WorkerResponse, { type: 'getText' }>>({ type: 'getText' }),
        callWorker<Extract<WorkerResponse, { type: 'getUndoState' }>>({ type: 'getUndoState' }),
      ]);
      setStats(statsRes.stats);
      setPreviewText(textRes.text);
      setCanUndo(undoRes.canUndo);
      setCanRedo(undoRes.canRedo);
      if (syncEditor) {
        editorRef.current?.applyRemoteText(textRes.text);
      }
    },
    [callWorker],
  );

  const persistAndCompact = useCallback(
    async (delta: Uint8Array) => {
      if (delta.byteLength === 0) {
        return;
      }
      const { recordId, shouldCompact } = await appendDelta(roomId, delta, cryptoKeyRef.current);
      if (recordId >= 0) {
        knownOpIdsRef.current.add(recordId);
      }
      if (shouldCompact) {
        const svRes = await callWorker<Extract<WorkerResponse, { type: 'getStateVector' }>>({
          type: 'getStateVector',
        });
        const safeFrontier = transportRef.current?.getSafeFrontier(svRes.stateVector) ?? svRes.stateVector;
        const [snapRes, undoRes] = await Promise.all([
          callWorker<Extract<WorkerResponse, { type: 'compactSnapshotAt' }>>({
            type: 'compactSnapshotAt',
            stateVector: safeFrontier,
          }),
          callWorker<Extract<WorkerResponse, { type: 'serializeUndo' }>>({
            type: 'serializeUndo',
          }),
        ]);
        if (snapRes.snapshot.byteLength > 0) {
          const snapshotOpIds = new Set(knownOpIdsRef.current);
          const saved = await saveSnapshot(
            roomId,
            snapRes.snapshot,
            cryptoKeyRef.current,
            undoRes.data,
            snapshotOpIds,
          );
          if (saved) {
            for (const id of snapshotOpIds) {
              knownOpIdsRef.current.delete(id);
            }
          }
        }
      }
    },
    [callWorker, roomId],
  );

  useEffect(() => {
    const worker = new Worker(new URL('../worker/crdt.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const res = event.data;
      if (typeof res.id !== 'number') {
        return;
      }
      const entry = pendingRef.current.get(res.id);
      if (!entry) {
        return;
      }
      pendingRef.current.delete(res.id);
      if (res.type === 'error') {
        entry.reject(new Error(res.error));
      } else {
        entry.resolve(res);
      }
    };

    worker.onerror = (err) => {
      for (const entry of pendingRef.current.values()) {
        entry.reject(new Error(err.message || 'Worker error'));
      }
      pendingRef.current.clear();
    };

    let cancelled = false;

    void enqueue(async () => {
      try {
        const { key: roomKey, status } = await getOrCreateRoomKeyStateFromHash();
        cryptoKeyRef.current = roomKey;
        if (!cancelled) {
          setCryptoKey(roomKey);
          setRoomKeyStatus(status);
        }
        await callWorker({ type: 'init', clientId: identity.clientId });
        const persisted = await loadRoomState(roomId, roomKey);
        knownOpIdsRef.current = new Set(persisted.opIds);
        if (!cancelled && persisted.decryptFailures > 0) {
          setDecryptFailures((prev) => prev + persisted.decryptFailures);
        }
        if (persisted.snapshot && persisted.snapshot.byteLength > 0) {
          const isCompactSnap =
            persisted.snapshot.byteLength >= 3 &&
            persisted.snapshot[0] === 0x5a &&
            persisted.snapshot[1] === 0x53 &&
            persisted.snapshot[2] === 0x01;
          if (isCompactSnap) {
            await callWorker({ type: 'applyCompactSnapshot', snapshot: persisted.snapshot });
          } else {
            await callWorker({ type: 'applyDelta', delta: persisted.snapshot });
          }
        }
        for (const delta of persisted.deltas) {
          if (delta.byteLength > 0) {
            await callWorker({ type: 'applyDelta', delta });
          }
        }
        if (persisted.undoState && persisted.undoState.byteLength > 0) {
          await callWorker({ type: 'deserializeUndo', data: persisted.undoState });
        }
        const [textRes, statsRes, undoRes] = await Promise.all([
          callWorker<Extract<WorkerResponse, { type: 'getText' }>>({ type: 'getText' }),
          callWorker<Extract<WorkerResponse, { type: 'getStats' }>>({ type: 'getStats' }),
          callWorker<Extract<WorkerResponse, { type: 'getUndoState' }>>({ type: 'getUndoState' }),
        ]);
        if (!cancelled) {
          setInitialText(textRes.text);
          setPreviewText(textRes.text);
          setStats(statsRes.stats);
          setCanUndo(undoRes.canUndo);
          setCanRedo(undoRes.canRedo);
          setReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to initialize CRDT session:', err);
          setReady(true);
        }
      }
    });

    return () => {
      cancelled = true;
      worker.terminate();
      workerRef.current = null;
      for (const entry of pendingRef.current.values()) {
        entry.reject(new Error('CRDT worker terminated'));
      }
      pendingRef.current.clear();
    };
  }, [callWorker, enqueue, identity.clientId, roomId]);

  useEffect(() => {
    if (!ready) {
      return;
    }

    const transport = new P2PTransport({
      roomId,
      peerId: identity.peerId,
      mode: transportMode,
      signalingUrl: transportMode === 'webrtc' ? readSignalingUrl() : undefined,
      wsRelayUrl: initialTransport.wsRelayUrl,
      cryptoKey,
      onDecryptError: () => {
        setDecryptFailures((prev) => prev + 1);
      },
      sync: {
        getStateVector: () =>
          enqueue(async () => {
            const res = await callWorker<Extract<WorkerResponse, { type: 'getStateVector' }>>({
              type: 'getStateVector',
            });
            return res.stateVector;
          }),
        getDeltaForStateVector: (remoteStateVector) =>
          enqueue(async () => {
            const res = await callWorker<Extract<WorkerResponse, { type: 'getDeltaForStateVector' }>>({
              type: 'getDeltaForStateVector',
              stateVector: remoteStateVector,
            });
            return res.delta;
          }),
        applyDelta: (delta) =>
          enqueue(async () => {
            const res = await callWorker<Extract<WorkerResponse, { type: 'applyDelta' }>>({
              type: 'applyDelta',
              delta,
            });
            if (res.integrated > 0) {
              await persistAndCompact(delta);
              if (pendingLocalCountRef.current > 0) {
                sawRemoteWhilePendingRef.current = true;
              }
            }
            await refreshStatsAndText(res.integrated > 0 && pendingLocalCountRef.current === 0);
            return res.integrated;
          }),
      },
      onPeersChange: (peers) => {
        setConnectedPeers(peers);
        if (peers.length === 1 && peers[0] === 'ws-relay') {
          return;
        }
        setRemoteCursorsMap((prev) => {
          const activeSet = new Set(peers);
          const next: Record<string, RemotePeerCursor> = {};
          for (const [id, cursor] of Object.entries(prev)) {
            if (activeSet.has(id)) {
              next[id] = cursor;
            }
          }
          return next;
        });
      },
      onStatusChange: (status) => {
        setConnectionStatus(status);
      },
      onPresence: (peerId, payload) => {
        if (!payload || typeof payload !== 'object') {
          return;
        }
        const cursorVal = (payload as { cursor?: unknown }).cursor;
        if (typeof cursorVal !== 'number' || !Number.isFinite(cursorVal)) {
          return;
        }
        setRemoteCursorsMap((prev) => ({
          ...prev,
          [peerId]: {
            peerId,
            cursor: cursorVal,
            color: colorForPeer(peerId),
          },
        }));
      },
    });

    const unsubTraffic = transport.onTraffic((event) => {
      setTrafficLog((prev) => [event, ...prev].slice(0, 30));
    });

    transport.setOffline(offline);
    transport.setLatencyMs(latencyMs);
    transport.setReorderEnabled(reorderEnabled);
    transport.setDropRate(dropRate);

    transportRef.current = transport;
    transport.connect();

    return () => {
      unsubTraffic();
      transport.disconnect();
      transportRef.current = null;
      setConnectedPeers([]);
      setRemoteCursorsMap({});
    };
  }, [ready, roomId, identity.peerId, transportMode, cryptoKey, callWorker, enqueue, persistAndCompact, refreshStatsAndText]);

  const handleLocalChanges = useCallback(
    (changes: LocalTextChange[]) => {
      pendingLocalCountRef.current += 1;
      void enqueue(async () => {
        try {
          let deltaOffset = 0;
          for (const change of changes) {
            const pos = change.fromA + deltaOffset;
            const delLen = change.toA - change.fromA;
            if (delLen > 0) {
              const delRes = await callWorker<Extract<WorkerResponse, { type: 'localDelete' }>>({
                type: 'localDelete',
                index: pos,
                len: delLen,
              });
              if (delRes.delta.byteLength > 0) {
                transportRef.current?.broadcastDelta(delRes.delta);
                try {
                  await persistAndCompact(delRes.delta);
                } catch (err) {
                  console.error('Failed to persist delete delta:', err);
                }
              }
            }
            if (change.inserted.length > 0) {
              const insRes = await callWorker<Extract<WorkerResponse, { type: 'localInsert' }>>({
                type: 'localInsert',
                index: pos,
                text: change.inserted,
              });
              if (insRes.delta.byteLength > 0) {
                transportRef.current?.broadcastDelta(insRes.delta);
                try {
                  await persistAndCompact(insRes.delta);
                } catch (err) {
                  console.error('Failed to persist insert delta:', err);
                }
              }
            }
            deltaOffset += change.inserted.length - delLen;
          }
        } finally {
          pendingLocalCountRef.current = Math.max(0, pendingLocalCountRef.current - 1);
          const needsSync =
            pendingLocalCountRef.current === 0 && sawRemoteWhilePendingRef.current;
          if (pendingLocalCountRef.current === 0) {
            sawRemoteWhilePendingRef.current = false;
          }
          await refreshStatsAndText(needsSync);
        }
      });
    },
    [callWorker, enqueue, persistAndCompact, refreshStatsAndText],
  );

  const handleCursorChange = useCallback((offset: number) => {
    const now = performance.now();
    if (now - lastCursorSentRef.current < 40) {
      return;
    }
    lastCursorSentRef.current = now;
    transportRef.current?.broadcastPresence({ cursor: offset });
  }, []);

  const handleCopyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }, []);
  const handleToggleOffline = useCallback(() => {
    setOffline((prev) => {
      const next = !prev;
      transportRef.current?.setOffline(next);
      return next;
    });
  }, []);

  const handleLatencyChange = useCallback((ms: number) => {
    setLatencyMs(ms);
    transportRef.current?.setLatencyMs(ms);
  }, []);

  const handleToggleReorder = useCallback(() => {
    setReorderEnabled((prev) => {
      const next = !prev;
      transportRef.current?.setReorderEnabled(next);
      return next;
    });
  }, []);

  const handleDropRateChange = useCallback((rate: number) => {
    setDropRate(rate);
    transportRef.current?.setDropRate(rate);
  }, []);

  const handleForceResync = useCallback(() => {
    void transportRef.current?.syncAllPeers();
  }, []);

  const handleUndo = useCallback(() => {
    void enqueue(async () => {
      const res = await callWorker<Extract<WorkerResponse, { type: 'undo' }>>({ type: 'undo' });
      if (res.delta.byteLength > 0) {
        transportRef.current?.broadcastDelta(res.delta);
        await persistAndCompact(res.delta);
        await refreshStatsAndText(true);
      }
    });
  }, [callWorker, enqueue, persistAndCompact, refreshStatsAndText]);

  const handleRedo = useCallback(() => {
    void enqueue(async () => {
      const res = await callWorker<Extract<WorkerResponse, { type: 'redo' }>>({ type: 'redo' });
      if (res.delta.byteLength > 0) {
        transportRef.current?.broadcastDelta(res.delta);
        await persistAndCompact(res.delta);
        await refreshStatsAndText(true);
      }
    });
  }, [callWorker, enqueue, persistAndCompact, refreshStatsAndText]);

  const remotePeers = useMemo(() => Object.values(remoteCursorsMap), [remoteCursorsMap]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-dot" />
            <span>CRDT Studio</span>
          </div>
          <div className="room-chip">
            <span>room</span>
            <strong>{roomId}</strong>
          </div>
          <button type="button" className="btn" onClick={() => void handleCopyLink()}>
            {copied ? 'Copied!' : 'Copy Room Link'}
          </button>
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className="btn"
            disabled={!ready || !canUndo}
            onClick={handleUndo}
            title="Undo (Ctrl+Z / Cmd+Z)"
          >
            Undo
          </button>
          <button
            type="button"
            className="btn"
            disabled={!ready || !canRedo}
            onClick={handleRedo}
            title="Redo (Ctrl+Shift+Z / Ctrl+Y)"
          >
            Redo
          </button>
          <button
            type="button"
            className={`btn ${showPreview ? 'btn-active' : ''}`}
            onClick={() => setShowPreview((v) => !v)}
          >
            Preview
          </button>
          <button
            type="button"
            className={`btn ${showInspector ? 'btn-active' : ''}`}
            onClick={() => setShowInspector((v) => !v)}
          >
            Inspector
          </button>
        </div>
      </header>

      {copied && (
        <div className="room-link-toast" role="status" aria-live="polite">
          Room link copied to clipboard!
        </div>
      )}

      <main className="workspace">
        <div className="editor-area">
          {ready ? (
            <EditorPane
              ref={editorRef}
              initialText={initialText}
              remotePeers={remotePeers}
              onLocalChanges={handleLocalChanges}
              onCursorChange={handleCursorChange}
              onUndo={handleUndo}
              onRedo={handleRedo}
            />
          ) : (
            <div className="loading-banner">Initializing WASM CRDT engine &amp; IndexedDB...</div>
          )}

          {showPreview && <MarkdownPreview text={previewText} />}
        </div>

        <InspectorPanel
          open={showInspector}
          transportMode={transportMode}
          onModeChange={setTransportMode}
          connectionStatus={connectionStatus}
          connectedPeers={connectedPeers}
          offline={offline}
          onToggleOffline={handleToggleOffline}
          latencyMs={latencyMs}
          onLatencyChange={handleLatencyChange}
          reorderEnabled={reorderEnabled}
          onToggleReorder={handleToggleReorder}
          dropRate={dropRate}
          onDropRateChange={handleDropRateChange}
          onForceResync={handleForceResync}
          stats={stats}
          trafficLog={trafficLog}
          roomKeyStatus={roomKeyStatus}
          decryptFailures={decryptFailures}
          hasWsRelay={Boolean(initialTransport.wsRelayUrl)}
        />
      </main>
    </div>
  );
}
