import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card, CardHeader } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { ModuleHeader, EmptyState, Spinner, CountPill, useToast, Toast } from './ModuleKit';

// Temperatures come from ecobee in tenths °F (720 = 72.0°F).
const f10 = (t) => (t / 10).toFixed(1);
const toTenths = (v) => Math.round(parseFloat(v) * 10);
const CLIMATE_ORDER = { home: 0, away: 1, sleep: 2 };
const sortClimates = (arr) => [...arr].sort((a, b) =>
  (CLIMATE_ORDER[a.climate_ref] ?? 9) - (CLIMATE_ORDER[b.climate_ref] ?? 9));

// Schedule = 7 days × 48 half-hour blocks. ecobee day index 0 = Sunday.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const BLOCKS = 48;
const CLIMATE_COLORS = { home: '#3FB950', away: '#E8A838', sleep: '#6E7AE6' };
const FALLBACK_COLORS = ['#DB6D5A', '#56B6C2', '#C678DD', '#98C379'];
const climateColor = (ref, idx = 0) => CLIMATE_COLORS[ref] || FALLBACK_COLORS[idx % FALLBACK_COLORS.length];
const blockTime = (b) => `${String(Math.floor(b / 2)).padStart(2, '0')}:${b % 2 ? '30' : '00'}`;
const emptySchedule = () => Array.from({ length: 7 }, () => Array.from({ length: BLOCKS }, () => 'home'));

const inputStyle = { width: '64px', boxSizing: 'border-box', padding: '5px 7px', borderRadius: '6px', background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.82rem', textAlign: 'center' };

// °F temperature field: no spinner arrows (text + inputMode), keeps a local string
// while typing, commits tenths on blur/Enter. First click selects the whole value;
// once focused, a second click positions the caret.
function TempField({ valueTenths, onCommit, disabled, width }) {
  const [str, setStr] = useState(() => f10(valueTenths));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setStr(f10(valueTenths)); }, [valueTenths]);
  const commit = () => {
    const t = toTenths(str);
    if (Number.isFinite(t) && t > 0) onCommit(t); else setStr(f10(valueTenths));
  };
  return (
    <input
      type="text" inputMode="decimal" disabled={disabled} value={str}
      onChange={(e) => setStr(e.target.value)}
      onMouseDown={(e) => { if (!focused.current && !disabled) { e.preventDefault(); e.currentTarget.focus(); e.currentTarget.select(); } }}
      onFocus={(e) => { focused.current = true; e.currentTarget.select(); }}
      onBlur={() => { focused.current = false; commit(); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      style={{ ...inputStyle, width: width || inputStyle.width, ...(disabled ? { opacity: 0.5 } : {}) }}
    />
  );
}

// ── credential gate ──────────────────────────────────────────────────────────
function CredPrompt({ onSaved, addLog, color = T.accent }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const inp = { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '7px', background: T.card2, border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.85rem' };
  const save = async () => {
    setSaving(true); setErr(null);
    try {
      const r = await invoke('ecobee_save_credentials', { username: username.trim(), password });
      if (r.success) { addLog?.('ecobee credentials saved', 'success'); onSaved(); }
      else setErr(r.message || 'Save failed');
    } catch (e) { setErr(String(e)); } finally { setSaving(false); }
  };
  return (
    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '40px' }}>
      <Card style={{ maxWidth: '420px', gap: '12px' }}>
        <CardHeader title="ecobee SmartBuildings Login" subtitle="Stored in the OS keyring. Used for sb.ecobee.com thermostat control." />
        <input style={inp} placeholder="username (email)" value={username} onChange={(e) => setUsername(e.target.value)} />
        <input style={inp} type="password" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {err && <div style={{ color: T.rose, fontSize: '0.78rem' }}>{err}</div>}
        <button onClick={save} disabled={saving || !username || !password} className="es-press"
          style={{ alignSelf: 'flex-start', padding: '8px 16px', borderRadius: '7px', background: color, color: '#05181A', border: 'none', fontWeight: 700, fontSize: '0.82rem', cursor: saving ? 'default' : 'pointer', opacity: saving || !username || !password ? 0.6 : 1 }}>
          {saving ? 'Saving…' : 'Save & Connect'}
        </button>
      </Card>
    </div>
  );
}

// ── editable climate row ─────────────────────────────────────────────────────
function ClimateEditor({ climate, onChange }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 0' }}>
      <span style={{ width: '64px', fontSize: '0.8rem', fontWeight: 700, color: T.text }}>{climate.name || climate.climate_ref}</span>
      <label style={{ fontSize: '0.72rem', color: T.rose }}>Heat</label>
      <TempField valueTenths={climate.heat_temp} onCommit={(t) => onChange({ ...climate, heat_temp: t })} />
      <label style={{ fontSize: '0.72rem', color: T.accent }}>Cool</label>
      <TempField valueTenths={climate.cool_temp} onCommit={(t) => onChange({ ...climate, cool_temp: t })} />
      <span style={{ fontSize: '0.7rem', color: T.dim }}>°F</span>
    </div>
  );
}

// ── schedule editor (time-period pickers per day) ────────────────────────────
const TIME_OPTIONS = Array.from({ length: BLOCKS }, (_, b) => ({ value: b, label: blockTime(b) }));

// Collapse a 48-block day into transition periods: [{start, climate}, …] (first start = 0).
const dayToPeriods = (day) => {
  const segs = []; let prev = null;
  day.forEach((c, i) => { if (c !== prev) { segs.push({ start: i, climate: c }); prev = c; } });
  return segs;
};
// Expand periods back to 48 blocks.
const periodsToDay = (segs, fallback) => {
  const sorted = [...segs].sort((a, b) => a.start - b.start);
  const out = Array(BLOCKS).fill(sorted[0]?.climate || fallback);
  for (let i = 0; i < BLOCKS; i++) {
    let cur = sorted[0]?.climate || fallback;
    for (const s of sorted) { if (s.start <= i) cur = s.climate; }
    out[i] = cur;
  }
  return out;
};

// Themed dropdown — native <select> stripped of browser chrome + custom caret.
function Select({ value, onChange, width, children }) {
  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <select value={value} onChange={onChange}
        style={{ appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none',
          padding: '4px 22px 4px 8px', borderRadius: '6px', background: T.card2,
          border: `0.5px solid ${T.border}`, color: T.text, fontSize: '0.74rem', fontWeight: 600,
          cursor: 'pointer', outline: 'none', colorScheme: 'dark', width: width || 'auto' }}>
        {children}
      </select>
      <span style={{ position: 'absolute', right: '7px', pointerEvents: 'none', color: T.muted, fontSize: '0.55rem' }}>▼</span>
    </span>
  );
}

function ScheduleEditor({ schedule, climates, onChange }) {
  const refs = sortClimates(climates);
  const fallback = refs[0]?.climate_ref || 'home';
  const colorIdx = (ref) => refs.findIndex((c) => c.climate_ref === ref);

  const setDay = (di, segs) => onChange(schedule.map((d, i) => (i === di ? periodsToDay(segs, fallback) : d)));
  const editClimate = (di, si, climate) => { const s = dayToPeriods(schedule[di]); s[si] = { ...s[si], climate }; setDay(di, s); };
  const editStart = (di, si, start) => { const s = dayToPeriods(schedule[di]); s[si] = { ...s[si], start }; setDay(di, s); };
  const addPeriod = (di) => {
    const s = dayToPeriods(schedule[di]);
    const used = new Set(s.map((x) => x.start));
    let start = Math.min(BLOCKS - 1, (s[s.length - 1]?.start ?? 0) + 2);
    while (used.has(start) && start < BLOCKS - 1) start += 1;
    if (used.has(start)) return;
    // Default the new period to a climate DIFFERENT from the one currently active
    // at `start`; otherwise periodsToDay collapses it into its neighbour and the
    // period appears to do nothing (notably in bulk, where the day starts all-Home).
    const curClimate = schedule[di][start];
    const climate = refs.find((c) => c.climate_ref !== curClimate)?.climate_ref || fallback;
    s.push({ start, climate }); setDay(di, s);
  };
  const removePeriod = (di, si) => { const s = dayToPeriods(schedule[di]); if (si === 0) return; s.splice(si, 1); setDay(di, s); };
  const copyToAll = (di) => onChange(schedule.map(() => [...schedule[di]]));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      {schedule.map((day, di) => {
        const periods = dayToPeriods(day);
        return (
          <div key={di} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '6px 0', borderTop: di ? `0.5px solid ${T.border}` : 'none' }}>
            <span style={{ width: '34px', fontSize: '0.74rem', color: T.text, fontWeight: 700, paddingTop: '4px' }}>{DAYS[di]}</span>
            {/* day color preview */}
            <div style={{ display: 'flex', width: '96px', height: '14px', borderRadius: '3px', overflow: 'hidden', marginTop: '3px', flexShrink: 0 }}>
              {day.map((ref, bi) => <div key={bi} style={{ flex: 1, background: climateColor(ref, colorIdx(ref)) }} />)}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', flex: 1 }}>
              {periods.map((p, si) => (
                <div key={si} style={{ display: 'flex', alignItems: 'center', gap: '4px', background: T.card, border: `0.5px solid ${T.border}`, borderRadius: '7px', padding: '3px 6px' }}>
                  {si === 0
                    ? <span style={{ fontSize: '0.72rem', color: T.muted, width: '40px' }}>00:00</span>
                    : <Select value={p.start} onChange={(e) => editStart(di, si, parseInt(e.target.value, 10))}>
                        {TIME_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </Select>}
                  <span style={{ width: '9px', height: '9px', borderRadius: '2px', background: climateColor(p.climate, colorIdx(p.climate)) }} />
                  <Select value={p.climate} onChange={(e) => editClimate(di, si, e.target.value)}>
                    {refs.map((c) => <option key={c.climate_ref} value={c.climate_ref}>{c.name || c.climate_ref}</option>)}
                  </Select>
                  {si > 0 && <button onClick={() => removePeriod(di, si)} title="Remove period"
                    style={{ background: 'none', border: 'none', color: T.muted, cursor: 'pointer', fontSize: '0.85rem', lineHeight: 1, padding: '0 2px' }}>×</button>}
                </div>
              ))}
              <button onClick={() => addPeriod(di)} style={{ fontSize: '0.72rem', color: T.accent, background: 'none', border: `0.5px dashed ${T.border}`, borderRadius: '7px', padding: '3px 9px', cursor: 'pointer' }}>+ period</button>
              <button onClick={() => copyToAll(di)} title="Copy this day to all days" style={{ fontSize: '0.68rem', color: T.muted, background: 'none', border: 'none', cursor: 'pointer' }}>copy→all</button>
            </div>
          </div>
        );
      })}
      <span style={{ fontSize: '0.66rem', color: T.dim }}>Each period runs from its start time until the next. The first period starts at 00:00. Times are in 30-minute steps.</span>
    </div>
  );
}

// ── single thermostat card (view + edit) ─────────────────────────────────────
function ThermostatCard({ building, thermostat, addLog, color = T.accent }) {
  const [tab, setTab] = useState('setpoints');
  const [climates, setClimates] = useState(sortClimates(thermostat.climates));
  const [schedule, setSchedule] = useState(thermostat.schedule?.length === 7 ? thermostat.schedule : emptySchedule());
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(null);
  const [hover, setHover] = useState(false);
  const [passcode, setPasscode] = useState('');
  const codeValid = passcode === '' || /^\d{4}$/.test(passcode);
  const [toast, showToast] = useToast();
  const who = thermostat.name || `Thermostat ${thermostat.id}`;

  const spDirty = useMemo(() =>
    JSON.stringify(climates) !== JSON.stringify(sortClimates(thermostat.climates)), [climates, thermostat]);
  const schDirty = useMemo(() =>
    JSON.stringify(schedule) !== JSON.stringify(thermostat.schedule), [schedule, thermostat]);

  const updateClimate = (next) => setClimates((cs) => cs.map((c) => c.climate_ref === next.climate_ref ? next : c));

  const saveSetpoints = async () => {
    setSaving(true); setStatus(null);
    try {
      const changes = climates.map((c) => ({ climate_ref: c.climate_ref, heat_temp: c.heat_temp, cool_temp: c.cool_temp }));
      await invoke('ecobee_set_setpoints', { buildingId: building.id, thermostatId: thermostat.id, changes });
      setStatus({ ok: true, msg: 'Saved' });
      showToast(`Setpoints saved · ${who}`, 'success');
      addLog?.(`ecobee: saved setpoints for ${building.name}`, 'success');
    } catch (e) { setStatus({ ok: false, msg: String(e) }); showToast(`Setpoints failed · ${who}`, 'error'); addLog?.(`ecobee save failed: ${String(e)}`, 'error'); }
    finally { setSaving(false); }
  };

  const saveSchedule = async () => {
    setSaving(true); setStatus(null);
    try {
      await invoke('ecobee_set_schedule', { buildingId: building.id, thermostatId: thermostat.id, schedule });
      setStatus({ ok: true, msg: 'Schedule saved' });
      showToast(`Schedule saved · ${who}`, 'success');
      addLog?.(`ecobee: saved schedule for ${building.name}`, 'success');
    } catch (e) { setStatus({ ok: false, msg: String(e) }); showToast(`Schedule failed · ${who}`, 'error'); addLog?.(`ecobee schedule save failed: ${String(e)}`, 'error'); }
    finally { setSaving(false); }
  };

  const savePasscode = async () => {
    setSaving(true); setStatus(null);
    try {
      await invoke('ecobee_set_passcode', { buildingId: building.id, thermostatId: thermostat.id, code: passcode });
      setStatus({ ok: true, msg: passcode ? 'Passcode saved' : 'Passcode cleared' });
      showToast(`${passcode ? 'Passcode saved' : 'Passcode cleared'} · ${who}`, 'success');
      addLog?.(`ecobee: saved passcode for ${building.name}`, 'success');
    } catch (e) { setStatus({ ok: false, msg: String(e) }); showToast(`Passcode failed · ${who}`, 'error'); addLog?.(`ecobee passcode save failed: ${String(e)}`, 'error'); }
    finally { setSaving(false); }
  };

  return (
    <div onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
    <Card style={{ gap: '10px', transition: 'transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease',
      ...(hover ? { transform: 'translateY(-2px)', borderColor: color, boxShadow: `0 6px 18px ${color}22` } : {}) }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span style={{ fontWeight: 700, color: T.text, fontSize: '0.9rem' }}>{thermostat.name || `Thermostat ${thermostat.id}`}</span>
        <span style={{ fontSize: '0.78rem', color: thermostat.connected ? T.muted : T.rose }}>
          {thermostat.connected
            ? `Now ${f10(thermostat.actual_temperature)}°F · ${thermostat.actual_humidity}%RH · ${thermostat.current_climate_ref || thermostat.hvac_mode}`
            : 'Disconnected'}
        </span>
      </div>

      <div style={{ display: 'flex', gap: '6px' }}>
        {[['setpoints', 'Setpoints'], ['schedule', 'Schedule'], ['passcode', 'Passcode']].map(([k, lbl]) => (
          <button key={k} onClick={() => { setTab(k); setStatus(null); }} className="es-press"
            style={{ padding: '5px 12px', borderRadius: '6px', fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer',
              background: tab === k ? `${color}26` : T.card2, border: `1px solid ${tab === k ? color : T.border}`, color: tab === k ? color : T.muted }}>
            {lbl}
          </button>
        ))}
      </div>

      {tab === 'setpoints' ? (
        <>
          <div>{climates.map((c) => <ClimateEditor key={c.climate_ref} climate={c} onChange={updateClimate} />)}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button onClick={saveSetpoints} disabled={!spDirty || saving} className="es-press"
              style={{ padding: '7px 16px', borderRadius: '7px', background: spDirty ? color : T.card2, color: spDirty ? '#05181A' : T.muted, border: `0.5px solid ${spDirty ? color : T.border}`, fontWeight: 700, fontSize: '0.8rem', cursor: !spDirty || saving ? 'default' : 'pointer' }}>
              {saving ? 'Saving…' : 'Save Setpoints'}
            </button>
            {status && <span style={{ fontSize: '0.78rem', color: status.ok ? T.green : T.rose }}>{status.msg}</span>}
          </div>
        </>
      ) : tab === 'schedule' ? (
        <>
          <ScheduleEditor schedule={schedule} climates={climates} onChange={setSchedule} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button onClick={saveSchedule} disabled={saving} className="es-press"
              style={{ padding: '7px 16px', borderRadius: '7px', background: color, color: '#05181A', border: `0.5px solid ${color}`, fontWeight: 700, fontSize: '0.8rem', cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.6 : 1 }}>
              {saving ? 'Saving…' : 'Save Schedule'}
            </button>
            {schDirty && <span style={{ fontSize: '0.72rem', color: T.amber }}>unsaved changes</span>}
            <button onClick={() => setSchedule(thermostat.schedule?.length === 7 ? thermostat.schedule : emptySchedule())}
              style={{ padding: '7px 12px', borderRadius: '7px', background: T.card2, color: T.muted, border: `0.5px solid ${T.border}`, fontSize: '0.78rem', cursor: 'pointer' }}>Reset</button>
            {status && <span style={{ fontSize: '0.78rem', color: status.ok ? T.green : T.rose }}>{status.msg}</span>}
          </div>
        </>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <label style={{ fontSize: '0.74rem', color: T.muted }}>Lock passcode — 4 digits, or blank to clear</label>
            <input value={passcode} inputMode="numeric" maxLength={4} placeholder="••••"
              onChange={(e) => setPasscode(e.target.value.replace(/\D/g, '').slice(0, 4))}
              style={{ ...inputStyle, width: '110px', letterSpacing: '0.35em', fontSize: '1rem', fontWeight: 700 }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button onClick={savePasscode} disabled={saving || !codeValid} className="es-press"
              style={{ padding: '7px 16px', borderRadius: '7px', background: codeValid ? color : T.card2, color: codeValid ? '#05181A' : T.muted, border: `0.5px solid ${codeValid ? color : T.border}`, fontWeight: 700, fontSize: '0.8rem', cursor: saving || !codeValid ? 'default' : 'pointer' }}>
              {saving ? 'Saving…' : 'Save Passcode'}
            </button>
            {status && <span style={{ fontSize: '0.78rem', color: status.ok ? T.green : T.rose }}>{status.msg}</span>}
          </div>
        </>
      )}
    </Card>
    <Toast toast={toast} />
    </div>
  );
}

// ── single-store mode ────────────────────────────────────────────────────────
function SingleMode({ buildings, addLog, color = T.accent }) {
  const [selected, setSelected] = useState(null);
  const [thermostats, setThermostats] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);          // highlighted result index
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const open = async (b) => {
    if (!b) return;
    setSelected(b); setLoading(true); setError(null); setThermostats([]);
    try { setThermostats(await invoke('ecobee_get_thermostats', { buildingId: b.id })); }
    catch (e) { setError(String(e)); } finally { setLoading(false); }
  };

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return buildings;
    // Rank exact/prefix store-number matches first, then substring name/city.
    const scored = buildings
      .map((b) => {
        const num = (b.store_num || '');
        const hay = `${b.name} ${b.city} ${b.state}`.toLowerCase();
        let score = -1;
        if (num === s) score = 0;
        else if (num.startsWith(s)) score = 1;
        else if (hay.includes(s)) score = 2;
        return { b, score };
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => a.score - b.score);
    return scored.map((x) => x.b);
  }, [buildings, q]);

  // Keep highlight in range and scrolled into view as the list changes.
  useEffect(() => { setHi(0); }, [q]);
  useEffect(() => {
    const el = listRef.current?.querySelector('[data-hi="1"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [hi, filtered]);
  // Autofocus the search when returning to the picker.
  useEffect(() => { if (!selected) inputRef.current?.focus(); }, [selected]);

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((i) => Math.min(i + 1, filtered.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); open(filtered[hi]); }
  };

  if (selected) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <button onClick={() => setSelected(null)} className="es-press" style={{ background: T.card2, border: `0.5px solid ${T.border}`, color: T.muted, borderRadius: '7px', padding: '5px 12px', fontSize: '0.78rem', cursor: 'pointer' }}>← Stores</button>
          <h3 style={{ margin: 0, color: T.text, fontSize: '1.05rem' }}>{selected.name}</h3>
          <span style={{ fontSize: '0.74rem', color: T.dim }}>{selected.fullAddress || selected.address}</span>
          {!loading && !error && thermostats.length > 0 && <CountPill color={color}>{thermostats.length}</CountPill>}
        </div>
        {loading ? <Spinner color={color} label="Loading thermostats…" />
          : error ? <div style={{ color: T.rose, padding: '12px' }}>{error}</div>
          : thermostats.length === 0 ? <EmptyState color={color} icon="🌡" title="No thermostats here" hint="This store has no ecobee thermostats reporting in." />
          : <div className="es-in es-stagger" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>{thermostats.map((t) => <ThermostatCard key={t.id} building={selected} thermostat={t} addLog={addLog} color={color} />)}</div>}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ maxWidth: '460px' }}>
        <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKeyDown}
          placeholder="Search store number or city…  (↑↓ to move · Enter to open)"
          style={{ ...inputStyle, width: '100%', textAlign: 'left', padding: '10px 12px', fontSize: '0.9rem', borderRadius: '9px' }} />
      </div>

      {filtered.length === 0 ? (
        <EmptyState color={color} icon="🏬" title="No stores match" hint="Try a different number or city." />
      ) : (
        <div ref={listRef} style={{ display: 'flex', flexDirection: 'column', border: `0.5px solid ${T.border}`, borderRadius: '10px', overflow: 'hidden', maxHeight: '460px', overflowY: 'auto' }}>
          {filtered.map((b, i) => {
            const active = i === hi;
            return (
              <button key={b.id} data-hi={active ? '1' : '0'} onClick={() => open(b)} onMouseEnter={() => setHi(i)}
                style={{ display: 'flex', alignItems: 'baseline', gap: '10px', textAlign: 'left', cursor: 'pointer',
                  background: active ? `${color}22` : 'transparent', border: 'none',
                  borderLeft: `3px solid ${active ? color : 'transparent'}`,
                  borderBottom: `0.5px solid ${T.border}`, padding: '9px 12px', transition: 'background 0.1s ease' }}>
                <span style={{ color: T.text, fontWeight: 700, fontSize: '0.85rem', minWidth: '46px', fontVariantNumeric: 'tabular-nums' }}>{b.store_num || '—'}</span>
                <span style={{ color: T.text, fontSize: '0.85rem', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
                <span style={{ color: T.muted, fontSize: '0.74rem', flexShrink: 0 }}>{b.city}{b.state ? `, ${b.state}` : ''}</span>
                {active && <span style={{ color: color, fontSize: '0.68rem', fontWeight: 700, flexShrink: 0 }}>Enter</span>}
              </button>
            );
          })}
        </div>
      )}
      <span style={{ fontSize: '0.7rem', color: T.dim }}>{filtered.length} of {buildings.length} stores</span>
    </div>
  );
}

// ── bulk mode ────────────────────────────────────────────────────────────────
const BULK_CLIMATES = [
  { ref: 'home', name: 'Home' },
  { ref: 'away', name: 'Away' },
  { ref: 'sleep', name: 'Sleep' },
];
const BULK_PALETTE = BULK_CLIMATES.map((c) => ({ climate_ref: c.ref, name: c.name, heat_temp: 0, cool_temp: 0 }));

// Shows which day rows will actually be written in a bulk schedule/combined apply.
function EditedDaysNote({ days }) {
  if (!days.length) {
    return <span style={{ fontSize: '0.72rem', color: T.amber }}>No days edited yet — the schedule will be left unchanged on every store. Edit a day's periods to include it.</span>;
  }
  return (
    <span style={{ fontSize: '0.72rem', color: T.muted }}>
      Writing <span style={{ color: T.text, fontWeight: 700 }}>{days.map((d) => DAYS[d]).join(', ')}</span> — all other days keep each store's existing schedule.
    </span>
  );
}
function BulkMode({ buildings, addLog, color = T.accent }) {
  const [sub, setSub] = useState('setpoints'); // setpoints | schedule
  const [picked, setPicked] = useState(() => new Set());
  const [q, setQ] = useState('');
  const [climateOn, setClimateOn] = useState({ home: true, away: false, sleep: false });
  const [vals, setVals] = useState({ home: { heat: 690, cool: 730 }, away: { heat: 620, cool: 820 }, sleep: { heat: 660, cool: 780 } }); // tenths °F
  const [schedule, setSchedule] = useState(emptySchedule());
  // Track which day rows the user actually edited so bulk writes ONLY those days
  // and leaves each store's other days untouched.
  const [editedDays, setEditedDays] = useState(() => new Set());
  const onSchedChange = (next) => {
    setEditedDays((prev) => {
      const s = new Set(prev);
      for (let d = 0; d < 7; d++) if (JSON.stringify(schedule[d]) !== JSON.stringify(next[d])) s.add(d);
      return s;
    });
    setSchedule(next);
  };
  const editedDayList = [...editedDays].sort((a, b) => a - b);
  const [bulkCode, setBulkCode] = useState('');
  const bulkCodeValid = bulkCode === '' || /^\d{4}$/.test(bulkCode);
  const [workers, setWorkers] = useState(8);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);
  const [toast, showToast] = useToast();

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return buildings;
    const scored = buildings
      .map((b) => {
        const num = (b.store_num || '');
        const hay = `${b.name} ${b.city} ${b.state}`.toLowerCase();
        let score = -1;
        if (num === s) score = 0;
        else if (num.startsWith(s)) score = 1;
        else if (hay.includes(s)) score = 2;
        return { b, score };
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => a.score - b.score);
    return scored.map((x) => x.b);
  }, [buildings, q]);
  const toggle = (id) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });

  // Resolve picked stores → flat thermostat targets, then run `fn(targets)`.
  const runBulk = async (fn) => {
    if (!picked.size) return;
    setRunning(true); setResults(null);
    try {
      const chosen = buildings.filter((b) => picked.has(b.id));
      addLog?.(`ecobee bulk: resolving thermostats for ${chosen.length} stores…`);
      const lists = await Promise.all(chosen.map(async (b) => {
        try {
          const ts = await invoke('ecobee_get_thermostats', { buildingId: b.id });
          return ts.map((t) => ({ building_id: b.id, thermostat_id: t.id, label: `${b.name} · ${t.name || t.id}` }));
        } catch { return []; }
      }));
      const targets = lists.flat().filter((t) => t.thermostat_id);
      const res = await fn(targets);
      setResults(res);
      const ok = res.filter((r) => r.success).length;
      showToast(`${ok}/${res.length} thermostats updated`, ok === res.length ? 'success' : 'warn');
      addLog?.(`ecobee bulk: ${ok}/${res.length} thermostats updated`, ok === res.length ? 'success' : 'warn');
    } catch (e) { showToast(`Bulk apply failed`, 'error'); addLog?.(`ecobee bulk failed: ${String(e)}`, 'error'); setResults([{ thermostat_id: '', label: 'error', success: false, message: String(e) }]); }
    finally { setRunning(false); }
  };

  const applySetpoints = () => {
    const changes = BULK_CLIMATES.filter((c) => climateOn[c.ref]).map((c) => ({
      climate_ref: c.ref, heat_temp: vals[c.ref].heat, cool_temp: vals[c.ref].cool }));
    if (!changes.length) return;
    runBulk((targets) => invoke('ecobee_bulk_set_setpoints', { targets, changes, concurrency: workers }));
  };
  const applySchedule = () => {
    if (!editedDays.size) return;
    runBulk((targets) => invoke('ecobee_bulk_set_schedule', { targets, schedule, days: editedDayList, concurrency: workers }));
  };
  const applyCombined = () => {
    const changes = BULK_CLIMATES.filter((c) => climateOn[c.ref]).map((c) => ({
      climate_ref: c.ref, heat_temp: vals[c.ref].heat, cool_temp: vals[c.ref].cool }));
    if (!changes.length) return;
    // days may be empty → schedule left untouched, setpoints still applied.
    runBulk((targets) => invoke('ecobee_bulk_set_all', { targets, changes, schedule, days: editedDayList, concurrency: workers }));
  };
  const applyPasscode = () => { if (!bulkCodeValid) return; runBulk((targets) => invoke('ecobee_bulk_set_passcode', { targets, code: bulkCode, concurrency: workers })); };

  const storePicker = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <input style={{ ...inputStyle, width: '260px', textAlign: 'left', padding: '9px 12px', fontSize: '0.9rem', borderRadius: '9px' }}
          placeholder="Search store number or city…" value={q} onChange={(e) => setQ(e.target.value)} />
        <CountPill color={color}>{picked.size} selected</CountPill>
        <button onClick={() => setPicked((p) => new Set([...p, ...filtered.map((b) => b.id)]))} style={{ fontSize: '0.72rem', color: color, background: 'none', border: 'none', cursor: 'pointer' }}>select all{q.trim() ? ' matches' : ''}</button>
        <button onClick={() => setPicked(new Set())} style={{ fontSize: '0.72rem', color: T.muted, background: 'none', border: 'none', cursor: 'pointer' }}>clear</button>
      </div>
      {filtered.length === 0 ? (
        <div style={{ padding: '18px', textAlign: 'center', color: T.muted, fontSize: '0.82rem', border: `0.5px solid ${T.border}`, borderRadius: '10px' }}>No stores match — try a different number or city.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', border: `0.5px solid ${T.border}`, borderRadius: '10px', overflow: 'hidden', maxHeight: '340px', overflowY: 'auto' }}>
          {filtered.map((b) => {
            const on = picked.has(b.id);
            return (
              <button key={b.id} onClick={() => toggle(b.id)}
                style={{ display: 'flex', alignItems: 'center', gap: '10px', textAlign: 'left', cursor: 'pointer',
                  background: on ? `${color}22` : 'transparent', border: 'none',
                  borderLeft: `3px solid ${on ? color : 'transparent'}`,
                  borderBottom: `0.5px solid ${T.border}`, padding: '8px 12px', transition: 'background 0.1s ease' }}>
                <span style={{ width: '15px', height: '15px', flexShrink: 0, borderRadius: '4px', border: `1.5px solid ${on ? color : T.muted}`, background: on ? color : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#05181A', fontSize: '0.7rem', fontWeight: 900 }}>{on ? '✓' : ''}</span>
                <span style={{ color: T.text, fontWeight: 700, fontSize: '0.82rem', minWidth: '46px', fontVariantNumeric: 'tabular-nums' }}>{b.store_num || '—'}</span>
                <span style={{ color: T.text, fontSize: '0.82rem', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
                <span style={{ color: T.muted, fontSize: '0.72rem', flexShrink: 0 }}>{b.city}{b.state ? `, ${b.state}` : ''}</span>
              </button>
            );
          })}
        </div>
      )}
      <span style={{ fontSize: '0.7rem', color: T.dim }}>{filtered.length} of {buildings.length} stores{picked.size ? ` · ${picked.size} selected` : ''}</span>
    </div>
  );

  const resultsList = results && (
    <div className="es-in" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      <CountPill color={color}>{results.filter((r) => r.success).length}/{results.length} updated</CountPill>
      <div style={{ maxHeight: '180px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px' }}>
        {results.map((r, i) => (
          <div key={i} style={{ display: 'flex', gap: '6px', fontSize: '0.72rem', alignItems: 'baseline' }}>
            <span style={{ color: r.success ? T.green : T.rose }}>{r.success ? '✓' : '✗'}</span>
            <span style={{ color: T.muted, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.message}>{r.label}</span>
          </div>
        ))}
      </div>
    </div>
  );

  const climateRows = BULK_CLIMATES.map((c) => (
    <div key={c.ref} style={{ display: 'flex', alignItems: 'center', gap: '8px', opacity: climateOn[c.ref] ? 1 : 0.45 }}>
      <input type="checkbox" checked={climateOn[c.ref]} onChange={(e) => setClimateOn((s) => ({ ...s, [c.ref]: e.target.checked }))} />
      <span style={{ width: '52px', fontSize: '0.8rem', fontWeight: 700, color: T.text }}>{c.name}</span>
      <label style={{ fontSize: '0.7rem', color: T.rose }}>Heat</label>
      <TempField valueTenths={vals[c.ref].heat} disabled={!climateOn[c.ref]}
        onCommit={(t) => setVals((v) => ({ ...v, [c.ref]: { ...v[c.ref], heat: t } }))} />
      <label style={{ fontSize: '0.7rem', color: T.accent }}>Cool</label>
      <TempField valueTenths={vals[c.ref].cool} disabled={!climateOn[c.ref]}
        onCommit={(t) => setVals((v) => ({ ...v, [c.ref]: { ...v[c.ref], cool: t } }))} />
      <span style={{ fontSize: '0.7rem', color: T.dim }}>°F</span>
    </div>
  ));

  const applyBtn = (onClick, disabled) => (
    running ? <Spinner color={color} label="Applying…" /> : (
    <button onClick={onClick} disabled={running || !picked.size || disabled} className="es-press"
      style={{ padding: '9px 16px', borderRadius: '8px', background: color, color: '#05181A', border: 'none', fontWeight: 700, fontSize: '0.85rem', cursor: running ? 'default' : 'pointer', opacity: running || !picked.size || disabled ? 0.6 : 1, alignSelf: 'flex-start' }}>
      {`Apply to ${picked.size} store${picked.size === 1 ? '' : 's'}`}
    </button>)
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
        {[['setpoints', 'Setpoints'], ['schedule', 'Schedule'], ['combined', 'Setpoints + Schedule'], ['passcode', 'Passcode']].map(([k, lbl]) => (
          <button key={k} onClick={() => { setSub(k); setResults(null); }} className="es-press"
            style={{ padding: '6px 14px', borderRadius: '7px', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer',
              background: sub === k ? `${color}26` : T.card2, border: `1px solid ${sub === k ? color : T.border}`, color: sub === k ? color : T.muted }}>
            {lbl}
          </button>
        ))}
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.74rem', color: T.muted }}>
          Parallel
          <Select value={workers} onChange={(e) => setWorkers(parseInt(e.target.value, 10))}>
            {[1, 4, 8, 12, 16].map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </span>
      </div>

      {storePicker}

      {sub === 'setpoints' ? (
        <Card style={{ gap: '12px' }}>
          <CardHeader title="Target Setpoints" subtitle="Applied to every selected store. Only checked climates change." />
          {climateRows}
          {applyBtn(applySetpoints, !Object.values(climateOn).some(Boolean))}
          {resultsList}
        </Card>
      ) : sub === 'schedule' ? (
        <Card style={{ gap: '12px' }}>
          <CardHeader title="Target Schedule" subtitle="Only the days you edit are written; every store keeps its existing schedule for untouched days." />
          <ScheduleEditor schedule={schedule} climates={BULK_PALETTE} onChange={onSchedChange} />
          <EditedDaysNote days={editedDayList} />
          {applyBtn(applySchedule, editedDays.size === 0)}
          {resultsList}
        </Card>
      ) : sub === 'combined' ? (
        <Card style={{ gap: '12px' }}>
          <CardHeader title="Setpoints + Schedule" subtitle="Written in a single pass. Only checked climates change; only edited days are written (other days kept per store)." />
          {climateRows}
          <div style={{ height: '1px', background: T.border, margin: '2px 0' }} />
          <ScheduleEditor schedule={schedule} climates={BULK_PALETTE} onChange={onSchedChange} />
          <EditedDaysNote days={editedDayList} />
          {applyBtn(applyCombined, !Object.values(climateOn).some(Boolean))}
          {resultsList}
        </Card>
      ) : (
        <Card style={{ gap: '12px' }}>
          <CardHeader title="Lock Passcode" subtitle="The same 4-digit passcode is set on every thermostat in each selected store. Leave blank to clear." />
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '0.8rem', fontWeight: 700, color: T.text }}>Passcode</span>
            <input value={bulkCode} inputMode="numeric" maxLength={4} placeholder="••••"
              onChange={(e) => setBulkCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
              style={{ ...inputStyle, width: '110px', letterSpacing: '0.35em', fontSize: '1rem', fontWeight: 700 }} />
            {!bulkCodeValid && <span style={{ fontSize: '0.72rem', color: T.rose }}>4 digits required</span>}
          </div>
          {applyBtn(applyPasscode, !bulkCodeValid)}
          {resultsList}
        </Card>
      )}
      <Toast toast={toast} />
    </div>
  );
}

// ── main view ────────────────────────────────────────────────────────────────
export function EcobeeView({ addLog, onExit }) {
  const color = colorForKey('Ecobee');
  const [credsReady, setCredsReady] = useState(null);
  const [buildings, setBuildings] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState('single');

  useEffect(() => {
    invoke('ecobee_has_credentials').then((r) => setCredsReady(!!r.success)).catch(() => setCredsReady(false));
  }, []);

  // While the credential gate is up, Esc returns to Home.
  useEffect(() => {
    if (credsReady === true || !onExit) return;
    const h = (e) => { if (e.key === 'Escape') onExit(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [credsReady, onExit]);

  const loadBuildings = useCallback(async () => {
    setLoading(true); setError(null);
    try { setBuildings(await invoke('ecobee_list_buildings')); }
    catch (e) { setError(String(e)); } finally { setLoading(false); }
  }, []);

  useEffect(() => { if (credsReady) loadBuildings(); }, [credsReady, loadBuildings]);

  if (credsReady === null) return <Spinner color={color} label="Checking ecobee credentials…" />;
  if (!credsReady) return <CredPrompt onSaved={() => setCredsReady(true)} addLog={addLog} color={color} />;

  const headerRight = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', gap: '6px' }}>
        {['single', 'bulk'].map((m) => (
          <button key={m} onClick={() => setMode(m)} className="es-press"
            style={{ padding: '6px 14px', borderRadius: '7px', fontSize: '0.8rem', fontWeight: 700, cursor: 'pointer', background: mode === m ? `${color}26` : T.card2, border: `1px solid ${mode === m ? color : T.border}`, color: mode === m ? color : T.muted, textTransform: 'capitalize' }}>
            {m === 'single' ? 'Single Store' : 'Bulk'}
          </button>
        ))}
      </div>
      <CountPill color={color}>{buildings.length} stores</CountPill>
      <button onClick={loadBuildings} disabled={loading} className="es-press"
        style={{ padding: '6px 14px', borderRadius: '7px', background: T.card2, color: T.muted, border: `0.5px solid ${T.border}`, fontSize: '0.8rem', fontWeight: 600, cursor: loading ? 'default' : 'pointer', opacity: loading ? 0.6 : 1 }}>
        {loading ? 'Loading…' : 'Refresh'}
      </button>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%' }}>
      <ModuleHeader color={color} title="ecobee" right={headerRight} />

      {error && <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '10px 14px', color: T.rose, fontSize: '0.8rem' }}>{error}</div>}

      {loading && buildings.length === 0 ? <Spinner color={color} label="Loading stores…" />
        : mode === 'single' ? <SingleMode buildings={buildings} addLog={addLog} color={color} />
        : <BulkMode buildings={buildings} addLog={addLog} color={color} />}
    </div>
  );
}
