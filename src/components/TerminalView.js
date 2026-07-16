import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { spawn as ptySpawn } from 'tauri-pty';
import { XTERM_THEME } from '../constants/xtermTheme';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';

export function TerminalView({ isVisible }) {
  const color = colorForKey('Terminal');
  const [tabs, setTabs] = useState([{ id: 0, title: 'Shell 1' }]);
  const [activeTabId, setActiveTabId] = useState(0);
  const nextIdRef = useRef(1);
  const sessionsRef = useRef({});
  const termAreaRef = useRef(null);
  const [panelHeight, setPanelHeight] = useState(440);
  const panelHeightRef = useRef(440);

  useEffect(() => { panelHeightRef.current = panelHeight; }, [panelHeight]);

  const initSession = useCallback(async (tabId) => {
    if (sessionsRef.current[tabId]) return;
    const shell = await invoke('get_default_shell').catch(() => '/bin/sh');
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;inset:0;display:none;overflow:hidden;';
    termAreaRef.current?.appendChild(el);
    const term = new Terminal({
      theme: XTERM_THEME,
      fontFamily: '"JetBrains Mono","Fira Code","Cascadia Code",monospace',
      fontSize: 13, lineHeight: 1.2, cursorBlink: true, scrollback: 5000, allowTransparency: false,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();
    let pty;
    try {
      pty = ptySpawn(shell, [], { cols: term.cols, rows: term.rows });
      pty.onData(data => term.write(data));
      pty.onExit(() => { term.write('\r\n\x1b[2m[process exited — press Enter to close tab]\x1b[0m\r\n'); });
    } catch (err) {
      term.write(`\x1b[31mFailed to spawn shell: ${err}\x1b[0m\r\n`);
    }
    term.onData(data => pty?.write(data));
    term.onResize(({ cols, rows }) => { try { pty?.resize(cols, rows); } catch {} });
    sessionsRef.current[tabId] = { term, fitAddon, pty, el };
    showTab(tabId);
  }, []); // eslint-disable-line

  const showTab = useCallback((tabId) => {
    Object.entries(sessionsRef.current).forEach(([id, s]) => {
      s.el.style.display = parseInt(id) === tabId ? 'block' : 'none';
    });
    setTimeout(() => { try { sessionsRef.current[tabId]?.fitAddon.fit(); } catch {} }, 40);
  }, []);

  useEffect(() => {
    if (isVisible) setTimeout(() => { try { sessionsRef.current[activeTabId]?.fitAddon.fit(); } catch {} }, 60);
  }, [isVisible, activeTabId]);

  useEffect(() => { initSession(0); }, [initSession]);
  useEffect(() => { showTab(activeTabId); }, [activeTabId, showTab]);

  useEffect(() => {
    if (!termAreaRef.current) return;
    const ro = new ResizeObserver(() => { try { sessionsRef.current[activeTabId]?.fitAddon.fit(); } catch {} });
    ro.observe(termAreaRef.current);
    return () => ro.disconnect();
  }, [activeTabId]);

  const addTab = useCallback(() => {
    const id = nextIdRef.current++;
    setTabs(prev => [...prev, { id, title: `Shell ${id + 1}` }]);
    setActiveTabId(id);
    initSession(id);
  }, [initSession]);

  const closeTab = useCallback((tabId) => {
    const s = sessionsRef.current[tabId];
    if (s) {
      try { s.pty?.kill(); } catch {}
      s.term.dispose();
      s.el.parentNode?.removeChild(s.el);
      delete sessionsRef.current[tabId];
    }
    setTabs(prev => {
      const remaining = prev.filter(t => t.id !== tabId);
      if (remaining.length === 0) return prev;
      setActiveTabId(cur => {
        if (cur !== tabId) return cur;
        const idx = prev.findIndex(t => t.id === tabId);
        return remaining[Math.max(0, idx - 1)].id;
      });
      return remaining;
    });
  }, []);

  const handleResizeDragStart = useCallback((e) => {
    e.preventDefault();
    const startY = e.clientY, startH = panelHeightRef.current;
    const onMove = (ev) => setPanelHeight(Math.max(180, Math.min(window.innerHeight - 200, startH + ev.clientY - startY)));
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      try { sessionsRef.current[activeTabId]?.fitAddon.fit(); } catch {}
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [activeTabId]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', gap: '12px' }}>
      {/* Tab bar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0', backgroundColor: T.surface, border: `0.5px solid ${T.border}`, borderRadius: '10px 10px 0 0', padding: '4px 6px', overflowX: 'auto', flexShrink: 0 }}>
        {tabs.map(tab => (
          <div key={tab.id} onClick={() => setActiveTabId(tab.id)}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600, color: activeTabId === tab.id ? T.text : T.muted, backgroundColor: activeTabId === tab.id ? T.glow : 'transparent', border: activeTabId === tab.id ? `0.5px solid ${color}` : '0.5px solid transparent', borderBottom: activeTabId === tab.id ? `2px solid ${color}` : '0.5px solid transparent', transition: 'all 0.15s', userSelect: 'none', flexShrink: 0 }}>
            <span style={{ color: activeTabId === tab.id ? color : T.muted }}>⬡</span>
            <span>{tab.title}</span>
            {tabs.length > 1 && (
              <span className="es-press" onClick={e => { e.stopPropagation(); closeTab(tab.id); }} style={{ color: T.muted, fontSize: '0.65rem', marginLeft: '2px', lineHeight: 1, cursor: 'pointer' }} title="Close tab">✕</span>
            )}
          </div>
        ))}
        <button onClick={addTab} className="es-press" title="New terminal tab" style={{ marginLeft: '4px', padding: '3px 8px', borderRadius: '6px', border: 'none', backgroundColor: color, color: '#05181A', fontSize: '1rem', fontWeight: 700, lineHeight: 1, cursor: 'pointer', flexShrink: 0 }}>+</button>
      </div>

      {/* Resize handle */}
      <div onMouseDown={handleResizeDragStart} title="Drag to resize terminal" style={{ height: '6px', cursor: 'ns-resize', flexShrink: 0, backgroundColor: T.hoverMed, borderRadius: '3px', border: `0.5px solid ${T.borderMed}`, margin: '-8px 0' }} />

      {/* Terminal area */}
      <div style={{ position: 'relative', height: `${panelHeight}px`, borderRadius: '0 0 10px 10px', overflow: 'hidden', border: `0.5px solid ${T.border}`, borderTop: 'none', backgroundColor: T.bg }}>
        <div ref={termAreaRef} style={{ position: 'absolute', inset: 0 }} />
      </div>
    </div>
  );
}
