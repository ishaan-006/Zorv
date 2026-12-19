import type { DocStats } from '../worker/crdt.worker';
import type { RoomKeyStatus } from '../net/crypto';
import type { TrafficEvent, TransportMode } from '../net/transport';

interface InspectorPanelProps {
  open: boolean;
  transportMode: TransportMode;
  onModeChange: (mode: TransportMode) => void;
  connectionStatus: 'disconnected' | 'connecting' | 'connected';
  connectedPeers: string[];
  offline: boolean;
  onToggleOffline: () => void;
  latencyMs: number;
  onLatencyChange: (ms: number) => void;
  reorderEnabled: boolean;
  onToggleReorder: () => void;
  dropRate: number;
  onDropRateChange: (rate: number) => void;
  onForceResync: () => void;
  stats: DocStats;
  trafficLog: TrafficEvent[];
  roomKeyStatus: RoomKeyStatus;
  decryptFailures: number;
  hasWsRelay: boolean;
}

function formatKindTag(kind: TrafficEvent['kind']): { label: string; cls: string } {
  if (kind === 'state-vector') {
    return { label: 'SV', cls: 'tag-kind-sv' };
  }
  if (kind === 'delta') {
    return { label: 'DELTA', cls: 'tag-kind-delta' };
  }
  return { label: 'PRESENCE', cls: 'tag-kind-presence' };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function InspectorPanel({
  open,
  transportMode,
  onModeChange,
  connectionStatus,
  connectedPeers,
  offline,
  onToggleOffline,
  latencyMs,
  onLatencyChange,
  reorderEnabled,
  onToggleReorder,
  dropRate,
  onDropRateChange,
  onForceResync,
  stats,
  trafficLog,
  roomKeyStatus,
  decryptFailures,
  hasWsRelay,
}: InspectorPanelProps) {
  if (!open) {
    return null;
  }

  const totalChars = stats.activeChars + stats.tombstoneChars;
  const tombstoneRatio = totalChars > 0 ? ((stats.tombstoneChars / totalChars) * 100).toFixed(1) : '0.0';

  let badgeLabel = 'Connecting';
  let badgeClass = 'conn-connecting';

  if (offline || connectionStatus === 'disconnected') {
    badgeLabel = 'Offline';
    badgeClass = 'conn-offline';
  } else if (transportMode === 'ws-relay') {
    badgeLabel = connectionStatus === 'connected' ? 'WebSocket Direct' : 'Connecting';
    badgeClass = connectionStatus === 'connected' ? 'conn-webrtc' : 'conn-connecting';
  } else if (transportMode === 'broadcast') {
    badgeLabel = 'Local Multi-Tab';
    badgeClass = 'conn-broadcast';
  } else if (connectionStatus === 'connected') {
    badgeLabel = 'WebRTC P2P';
    badgeClass = 'conn-webrtc';
  }

  let e2eeLabel = 'AES-256-GCM Zero-Knowledge';
  let e2eeClass = 'conn-webrtc';
  if (roomKeyStatus === 'insecure-context') {
    e2eeLabel = 'E2EE requires HTTPS or localhost';
    e2eeClass = 'conn-offline';
  } else if (roomKeyStatus === 'missing-or-invalid') {
    e2eeLabel = 'E2EE Key Missing / Invalid';
    e2eeClass = 'conn-offline';
  }

  return (
    <aside className="inspector" aria-label="CRDT Inspector">
      <section className="inspector-section">
        <div className="section-title">
          <span>Network &amp; Transport</span>
          <span className="peer-count">
            {connectedPeers.length} {connectedPeers.length === 1 ? 'peer' : 'peers'}
          </span>
        </div>

        <div className="conn-row">
          <span className={`conn-badge ${badgeClass}`}>
            <span className="conn-badge-dot" />
            {badgeLabel}
          </span>
          <span className={`conn-badge ${e2eeClass}`}>
            <span className="conn-badge-dot" />
            {e2eeLabel}
          </span>
        </div>

        {decryptFailures > 0 && (
          <div className="conn-row" role="alert">
            <span className="conn-badge conn-offline">
              <span className="conn-badge-dot" />
              {decryptFailures} frame{decryptFailures === 1 ? '' : 's'} failed decryption (wrong key or tampered)
            </span>
          </div>
        )}

        <div className="segmented" role="group" aria-label="Transport Mode">
          <button
            type="button"
            className={`segmented-btn ${transportMode === 'webrtc' ? 'active' : ''}`}
            onClick={() => onModeChange('webrtc')}
          >
            WebRTC
          </button>
          <button
            type="button"
            className={`segmented-btn ${transportMode === 'broadcast' ? 'active' : ''}`}
            onClick={() => onModeChange('broadcast')}
          >
            Local Multi-Tab
          </button>
          {hasWsRelay && (
            <button
              type="button"
              className={`segmented-btn ${transportMode === 'ws-relay' ? 'active' : ''}`}
              onClick={() => onModeChange('ws-relay')}
            >
              WebSocket Direct
            </button>
          )}
        </div>
      </section>

      <section className="inspector-section">
        <div className="section-title">
          <span>Live Engine Stats</span>
          <span className="stat-sub">WASM C++20</span>
        </div>

        <div className="stats-grid">
          <div className="stat-card">
            <span className="stat-label">Active Chars</span>
            <span className="stat-value">{stats.activeChars.toLocaleString()}</span>
          </div>

          <div className="stat-card">
            <span className="stat-label">Tombstones</span>
            <span className="stat-value">
              {stats.tombstoneChars.toLocaleString()}{' '}
              <span className="stat-sub">({tombstoneRatio}%)</span>
            </span>
          </div>

          <div className="stat-card">
            <span className="stat-label">RLE Blocks</span>
            <span className="stat-value">{stats.blockCount.toLocaleString()}</span>
          </div>

          <div className="stat-card">
            <span className="stat-label">Pending Ops</span>
            <span className="stat-value">{stats.pendingOps.toLocaleString()}</span>
          </div>

          <div className="stat-card stat-card-wide">
            <span className="stat-label">Memory: Raw vs. Compressed</span>
            <span className="stat-value">
              {formatBytes(stats.rawBytes)}{' '}
              <span className="stat-sub">/ {formatBytes(stats.compressedBytes)}</span>
            </span>
          </div>
        </div>
      </section>

      <section className="inspector-section">
        <div className="section-title">
          <span>Chaos Controls</span>
        </div>

        <div className="chaos-btn-row">
          <button
            type="button"
            className={`btn ${offline ? 'btn-danger' : ''}`}
            onClick={onToggleOffline}
          >
            {offline ? 'Go Online' : 'Simulate Offline'}
          </button>
          <button
            type="button"
            className={`btn ${reorderEnabled ? 'btn-active' : ''}`}
            onClick={onToggleReorder}
          >
            {reorderEnabled ? 'Reorder: ON' : 'Reorder Packets'}
          </button>
        </div>

        <div className="control-group">
          <div className="control-header">
            <span>Artificial Latency</span>
            <strong>{latencyMs} ms</strong>
          </div>
          <input
            type="range"
            min={0}
            max={2000}
            step={50}
            value={latencyMs}
            onChange={(e) => onLatencyChange(Number(e.target.value))}
          />
        </div>

        <div className="control-group">
          <div className="control-header">
            <span>Packet Drop Rate</span>
            <strong>{Math.round(dropRate * 100)}%</strong>
          </div>
          <input
            type="range"
            min={0}
            max={50}
            step={5}
            value={Math.round(dropRate * 100)}
            onChange={(e) => onDropRateChange(Number(e.target.value) / 100)}
          />
        </div>

        <button
          type="button"
          className="btn btn-primary btn-full"
          disabled={offline}
          onClick={onForceResync}
        >
          Force Re-Sync (State Vector)
        </button>
      </section>

      <section className="inspector-section">
        <div className="section-title">
          <span>Live Traffic Log</span>
          <span className="stat-sub">Last {trafficLog.length}</span>
        </div>

        <div className="traffic-log">
          {trafficLog.length === 0 ? (
            <div className="traffic-empty">No frames observed yet.</div>
          ) : (
            trafficLog.map((item, idx) => {
              const { label, cls } = formatKindTag(item.kind);
              return (
                <div key={`${item.timestamp}-${idx}`} className="traffic-row">
                  <span className={item.direction === 'in' ? 'tag-dir-in' : 'tag-dir-out'}>
                    {item.direction.toUpperCase()}
                  </span>
                  <span className={`tag-kind ${cls}`}>{label}</span>
                  <span className="traffic-bytes">{item.bytes}B</span>
                  <span className="traffic-peer" title={item.peerId}>
                    {item.peerId.slice(0, 8)}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </section>
    </aside>
  );
}
