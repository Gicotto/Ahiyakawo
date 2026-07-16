import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { ModuleHeader, EmptyState, Spinner, CountPill } from './ModuleKit';

const SUBVIEWS = [['detect', 'Rule Detection'], ['redirect', 'Set Redirect']];

const ACTION_SCOPES = [
  ['all', 'All actions'], ['forward', 'Forward / Redirect'], ['folder', 'Move / Copy'],
  ['delete', 'Delete'], ['flag', 'Flag / Mark'],
];

export function OutlookView({ addLog }) {
  const color = colorForKey('Outlook');
  const [sub, setSub] = useState('detect');
  const [ready, setReady] = useState(null); // null=checking, false/true

  useEffect(() => {
    invoke('outlook_config_status').then(r => setReady(!!r.ready)).catch(() => setReady(false));
  }, []);

  // Shared control sizing so inputs and selects line up at the same height.
  const input = {
    background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
    color: T.text, height: '36px', padding: '0 10px', fontSize: '0.82rem', outline: 'none', width: '100%',
    boxSizing: 'border-box', colorScheme: 'dark',
  };
  const select = {
    ...input, cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none',
    paddingRight: '28px',
    backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' stroke='%237a8a99' stroke-width='1.5' fill='none' stroke-linecap='round'/></svg>")`,
    backgroundRepeat: 'no-repeat', backgroundPosition: 'right 10px center',
  };
  const label = { fontSize: '0.78rem', color: T.muted, margin: 0, marginBottom: '4px' };
  const accentBtn = {
    padding: '8px 16px', borderRadius: '7px', background: color,
    border: `0.5px solid ${color}`, color: '#05181A', fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer',
  };

  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <ModuleHeader color={color} title="Outlook" subtitle="Microsoft 365 inbox rules"
        right={ready === false ? <CountPill color={T.rose}>creds missing</CountPill> : null} />

      {/* Subview tabs */}
      <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '10px', border: `0.5px solid ${T.border}`, width: 'fit-content' }}>
        {SUBVIEWS.map(([key, lbl]) => (
          <button key={key} onClick={() => setSub(key)} className="es-press"
            style={{ padding: '6px 18px', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600,
              background: sub === key ? color : 'transparent', color: sub === key ? '#05181A' : T.muted }}>
            {lbl}
          </button>
        ))}
      </div>

      {ready === false && (
        <div className="es-in" style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '12px 14px', color: T.rose, fontSize: '0.82rem' }}>
          Microsoft Graph credentials not loaded. Reload config from the webhook (Settings) — needs GRAPH_TENANT_ID / GRAPH_CLIENT_ID / GRAPH_CLIENT_SECRET.
        </div>
      )}

      {sub === 'detect'   && <RuleDetection addLog={addLog} input={input} select={select} label={label} accentBtn={accentBtn} color={color} />}
      {sub === 'redirect' && <SetRedirect  addLog={addLog} input={input} label={label} accentBtn={accentBtn} color={color} />}
    </div>
  );
}

// ── Rule Detection ─────────────────────────────────────────────────────────────
function RuleDetection({ addLog, input, select, label, accentBtn, color }) {
  const [domain, setDomain]       = useState('');
  const [person, setPerson]       = useState('');
  const [ruleName, setRuleName]   = useState('');
  const [matchMode, setMatchMode] = useState('has');
  const [scope, setScope]         = useState('all');
  const [loading, setLoading]     = useState(false);
  const [progress, setProgress]   = useState(null);
  const [rows, setRows]           = useState(null);
  const [error, setError]         = useState(null);
  const [selected, setSelected]   = useState(() => new Set());
  const [removing, setRemoving]   = useState(false);

  useEffect(() => {
    const un = listen('outlook-scan-progress', e => setProgress({ completed: e.payload.completed, total: e.payload.total }));
    return () => { un.then(f => f()); };
  }, []);

  const scan = async () => {
    setLoading(true); setError(null); setRows(null); setSelected(new Set()); setProgress(null);
    try {
      const r = await invoke('outlook_scan_rules', {
        domainFilter: domain.trim(), person: person.trim(), ruleNameFilter: ruleName.trim(),
        matchMode, actionScope: scope,
      });
      setRows(r);
      addLog?.(`Outlook scan: ${r.length} result(s)`, 'success');
    } catch (e) { setError(String(e)); addLog?.(`Outlook scan failed: ${e}`, 'error'); }
    finally { setLoading(false); setProgress(null); }
  };

  const rowKey = (row, i) => `${row.upn}|${row.ruleId || i}`;
  const removable = (rows || []).filter(r => r.ruleId);
  const toggle = (k) => setSelected(prev => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const toggleAll = () => {
    if (selected.size === removable.length) setSelected(new Set());
    else setSelected(new Set(removable.map((r, i) => rowKey(r, i))));
  };

  const removeSelected = async () => {
    const targets = (rows || []).filter((r, i) => r.ruleId && selected.has(rowKey(r, i)))
      .map(r => ({ upn: r.upn, rule_id: r.ruleId }));
    if (!targets.length) return;
    if (!window.confirm(`Delete ${targets.length} inbox rule(s)? This permanently removes them from the mailboxes.`)) return;
    setRemoving(true);
    try {
      const res = await invoke('outlook_remove_rules', { rules: targets });
      addLog?.(`Outlook remove: ${res.successful}/${res.total} deleted`, res.failed ? 'error' : 'success');
      await scan();
    } catch (e) { addLog?.(`Outlook remove failed: ${e}`, 'error'); }
    finally { setRemoving(false); }
  };

  const cell = { padding: '6px 8px', fontSize: '0.78rem', color: T.text, borderBottom: `0.5px solid ${T.border}`, verticalAlign: 'top' };
  const th = { ...cell, color: T.muted, fontWeight: 700, position: 'sticky', top: 0, background: T.surface };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <Card>
        <CardHeader title="Rule Detection" subtitle="Scan mailboxes for inbox rules (forwarding, moves, deletes, flags)" />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
          <div><p style={label}>Domain (optional)</p><input style={input} value={domain} onChange={e => setDomain(e.target.value)} placeholder="contoso.com" /></div>
          <div><p style={label}>Single person (optional)</p><input style={input} value={person} onChange={e => setPerson(e.target.value)} placeholder="user@contoso.com" /></div>
          <div><p style={label}>Rule name (optional, exact)</p><input style={input} value={ruleName} onChange={e => setRuleName(e.target.value)} placeholder="any rule" /></div>
          <div><p style={label}>Match</p>
            <select style={select} value={matchMode} onChange={e => setMatchMode(e.target.value)}>
              <option value="has">Mailboxes WITH a rule</option>
              <option value="missing">Mailboxes WITHOUT any rule</option>
            </select>
          </div>
          <div><p style={label}>Action scope</p>
            <select style={select} value={scope} onChange={e => setScope(e.target.value)}>
              {ACTION_SCOPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '12px' }}>
          <button className="es-press" style={{ ...accentBtn, opacity: loading ? 0.5 : 1 }} onClick={scan} disabled={loading}>
            {loading ? 'Scanning…' : 'Scan'}
          </button>
          {loading && (
            <Spinner color={color} label={progress ? `${progress.completed}/${progress.total} mailboxes…` : 'Scanning mailboxes…'} />
          )}
          {error && <span style={{ fontSize: '0.8rem', color: T.rose }}>{error}</span>}
        </div>
      </Card>

      {rows && (
        <Card>
          <div className="es-in" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
            <CountPill color={color}>{rows.length} result{rows.length === 1 ? '' : 's'}</CountPill>
            {removable.length > 0 && (
              <button className="es-press" onClick={removeSelected} disabled={removing || selected.size === 0}
                style={{ padding: '6px 14px', borderRadius: '7px', background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, color: T.rose, fontWeight: 600, fontSize: '0.8rem', cursor: selected.size ? 'pointer' : 'not-allowed', opacity: selected.size ? 1 : 0.5 }}>
                {removing ? 'Removing…' : `Delete selected (${selected.size})`}
              </button>
            )}
          </div>
          {rows.length === 0 ? (
            <EmptyState color={color} icon="✉" title="No matches found"
              hint="No mailboxes matched these filters. Try widening the action scope or clearing the domain/person fields, then scan again." />
          ) : (
            <div className="es-in" style={{ overflowX: 'auto', maxHeight: '520px', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    {removable.length > 0 && <th style={{ ...th, width: '28px' }}>
                      <input type="checkbox" style={{ accentColor: color }} checked={selected.size === removable.length && removable.length > 0} onChange={toggleAll} />
                    </th>}
                    <th style={th}>Mailbox</th><th style={th}>Rule</th><th style={th}>Action</th>
                    <th style={th}>Destination</th><th style={th}>Conditions</th><th style={th}>On</th>
                  </tr>
                </thead>
                <tbody className="es-stagger">
                  {rows.map((r, i) => {
                    const k = rowKey(r, i);
                    return (
                      <tr key={k} style={{ transition: 'transform 0.12s ease, box-shadow 0.12s ease' }}
                        onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`; }}
                        onMouseLeave={e => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = ''; }}>
                        {removable.length > 0 && <td style={cell}>{r.ruleId && <input type="checkbox" style={{ accentColor: color }} checked={selected.has(k)} onChange={() => toggle(k)} />}</td>}
                        <td style={cell}><div style={{ fontWeight: 600 }}>{r.displayName || r.upn}</div><div style={{ color: T.dim, fontSize: '0.72rem' }}>{r.upn}</div></td>
                        <td style={cell}>{r.ruleName || '—'}</td>
                        <td style={cell}>{r.actionType || '—'}</td>
                        <td style={cell}>{r.destination || '—'}</td>
                        <td style={{ ...cell, color: T.muted }}>{r.conditions || (r.ruleName ? 'all mail' : '—')}</td>
                        <td style={cell}>{r.isEnabled === false ? <span style={{ color: T.amber }}>off</span> : r.ruleName ? <span style={{ color: T.green }}>on</span> : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

// ── Set Redirect ───────────────────────────────────────────────────────────────
function SetRedirect({ addLog, input, label, accentBtn, color }) {
  const [csv, setCsv]           = useState('');
  const [ruleName, setRuleName] = useState('Auto Forward All Emails');
  const [loading, setLoading]   = useState(false);
  const [result, setResult]     = useState(null);

  // Parse "upn,forward_to" lines (header row optional).
  const parse = () => csv.split('\n').map(l => l.trim()).filter(Boolean).map(line => {
    const [upn, fwd] = line.split(',').map(s => (s || '').trim());
    return { upn, forward_to: fwd };
  }).filter(r => r.upn && r.forward_to && !/^upn$/i.test(r.upn));

  const items = parse();

  const submit = async () => {
    if (!items.length) return;
    if (!window.confirm(`Create a forwarding rule on ${items.length} mailbox(es)? This forwards ALL their inbound mail.`)) return;
    setLoading(true); setResult(null);
    try {
      const res = await invoke('outlook_set_redirects', { redirects: items, ruleName: ruleName.trim() || null });
      setResult(res);
      addLog?.(`Outlook set redirects: ${res.successful}/${res.total}`, res.failed ? 'error' : 'success');
    } catch (e) { setResult({ results: [{ upn: '—', success: false, error: String(e) }], successful: 0, failed: 1, total: 1 }); addLog?.(`Set redirects failed: ${e}`, 'error'); }
    finally { setLoading(false); }
  };

  const cell = { padding: '6px 8px', fontSize: '0.78rem', borderBottom: `0.5px solid ${T.border}` };

  return (
    <Card>
      <CardHeader title="Set Redirect" subtitle="Create an auto-forward rule on each mailbox (one per line: upn,forward_to)" />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '10px' }}>
        <div>
          <p style={label}>Rule name</p>
          <input style={input} value={ruleName} onChange={e => setRuleName(e.target.value)} />
        </div>
        <div>
          <p style={label}>Mailboxes (CSV: upn,forward_to — one per line)</p>
          <textarea style={{ ...input, height: 'auto', minHeight: '140px', padding: '8px 10px', fontFamily: 'ui-monospace, Menlo, monospace', resize: 'vertical' }}
            value={csv} onChange={e => setCsv(e.target.value)}
            placeholder={"alice@contoso.com,boss@contoso.com\nbob@contoso.com,boss@contoso.com"} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button className="es-press" style={{ ...accentBtn, opacity: items.length && !loading ? 1 : 0.5, cursor: items.length && !loading ? 'pointer' : 'not-allowed' }}
            onClick={submit} disabled={!items.length || loading}>
            {loading ? 'Setting…' : `Set redirect on ${items.length} mailbox${items.length === 1 ? '' : 'es'}`}
          </button>
          {loading
            ? <Spinner color={color} label="Creating forwarding rules…" />
            : <span style={{ fontSize: '0.72rem', color: T.dim }}>Forwards all inbound mail. Double-check addresses.</span>}
        </div>
      </div>

      {result && (
        <div className="es-in" style={{ marginTop: '14px' }}>
          <div style={{ fontSize: '0.85rem', fontWeight: 700, color: result.failed ? T.amber : T.green, marginBottom: '6px' }}>
            {result.successful}/{result.total} succeeded
          </div>
          <div className="es-stagger" style={{ maxHeight: '300px', overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {result.results.map((r, i) => (
                  <tr key={i} style={{ transition: 'transform 0.12s ease, box-shadow 0.12s ease' }}
                    onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = `0 6px 18px ${color}22`; }}
                    onMouseLeave={e => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = ''; }}>
                    <td style={{ ...cell, width: '18px', color: r.success ? T.green : T.rose, fontWeight: 700 }}>{r.success ? '✓' : '✕'}</td>
                    <td style={{ ...cell, color: T.text, fontWeight: 600 }}>{r.upn}</td>
                    <td style={{ ...cell, color: r.success ? T.muted : T.rose }}>{r.success ? (r.forwardTo || 'rule created') : r.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Card>
  );
}
