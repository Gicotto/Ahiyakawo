import React, { useRef, useEffect } from 'react';
import { Card } from './Card';
import { CardHeader } from './Card';
import { LOG_COLORS } from '../constants/logColors';
import { T } from '../constants/theme';

export function AppConsole({ logs, onClear }) {
  const scrollRef = useRef(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    if (isNearBottom) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  return (
    <Card>
      <CardHeader
        title="Activity Log"
        subtitle="Timestamped events from store loading, devices, cache, and VNC"
        right={
          <button onClick={onClear} style={{ padding: '4px 12px', borderRadius: '8px', border: `0.5px solid ${T.roseBorder}`, background: 'transparent', color: T.rose, fontSize: '0.75rem', fontWeight: 600, cursor: 'pointer' }}>
            Clear
          </button>
        }
      />
      <div ref={scrollRef} style={{ height: '200px', overflowY: 'auto', fontFamily: 'monospace', fontSize: '0.75rem', lineHeight: 1.65, backgroundColor: T.bg, border: `0.5px solid ${T.border}`, borderRadius: '10px', padding: '10px 14px', boxSizing: 'border-box' }}>
        {logs.length === 0 ? (
          <span style={{ color: T.dim, fontStyle: 'italic' }}>No activity yet…</span>
        ) : (
          logs.map((entry) => (
            <div key={entry.id} style={{ display: 'flex', gap: '8px', flexWrap: 'nowrap' }}>
              <span style={{ color: T.dim, flexShrink: 0 }}>[{entry.ts}]</span>
              <span style={{ color: LOG_COLORS[entry.level] ?? LOG_COLORS.info, wordBreak: 'break-word' }}>{entry.msg}</span>
            </div>
          ))
        )}
      </div>
    </Card>
  );
}
