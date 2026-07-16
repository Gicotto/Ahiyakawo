import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { T } from '../constants/theme';
import { SM_BORDER, SM_INPUT_BG, SM_BTN, SM_LABEL, HOVER_BTN } from '../constants/storeManagerStyles';
import { PauseDatePicker } from './PauseDatePicker';

const SUB_TABS = [
  ['summary',  'Store Summary'],
  ['insights', 'Insights'],
  ['employee', 'By Employee'],
  ['day',      'By Day'],
  ['position', 'By Position'],
];

const SCOPES = [
  ['current', 'Current Store'],
  ['select',  'Select Stores'],
  ['all',     'All Stores'],
];

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function isoToDate(iso) { const [y,m,d] = iso.split('-').map(Number); return new Date(y, m-1, d); }
function dateToIso(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function mondayOf(iso) {
  const d = isoToDate(iso);
  const dow = (d.getDay() + 6) % 7; // 0=Mon
  d.setDate(d.getDate() - dow);
  return dateToIso(d);
}
function sundayOf(iso) {
  const m = isoToDate(mondayOf(iso));
  m.setDate(m.getDate() + 6);
  return dateToIso(m);
}
function fmtMin(min) {
  if (min == null) return '';
  const h = Math.floor(min / 60), m = min % 60;
  const hh = ((h + 11) % 12) + 1;
  const am = h < 12 ? 'a' : 'p';
  return `${hh}:${String(m).padStart(2,'0')}${am}`;
}
function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadBlob(blob, name) {
  const u = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = u; a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(u); }, 100);
}

// Compute hours from a shift's minute range.
const shiftHours = (s) => Math.max(0, (s.EndDayMinute - s.StartDayMinute) / 60);

// Higher SPLH = more efficient (sales generated per labor hour).
const splhTone = (v) => v >= 75 ? 'success' : v >= 40 ? 'warning' : v > 0 ? 'danger' : 'muted';
// Lower labor% = more efficient.
const laborPctTone = (v) => v > 0 && v <= 22 ? 'success' : v <= 30 ? 'warning' : v > 0 ? 'danger' : 'muted';

// ── Aggregator: collapse one or more store payloads → unified rows + totals ──
function aggregate(payloads /* [{store_key,label,weeks[],summaries[]}] */, filterDay = null) {
  // payload.weeks[i] => {departments, positions, weekdays, employees}
  // payload.summaries[i] => {week_start, rollup: [{PID,PNAM,FHRS,SHRS,AHRS,FCST,SCST,ACST,...}]}

  const stores = new Map();      // store_key → { label, hours, cost, shifts, sales, employees }
  const employees = new Map();   // (storeKey + '|' + employeeId) → row
  const positions = new Map();   // positionId → { id, name, color, hours, cost, depId, depName }
  const dayBuckets = new Map();  // busDate (YYYY-MM-DD) → { hours, cost, shifts }
  const positionMaster = new Map(); // pid → {name, color, depId}
  const deptMaster = new Map();     // depId → name

  let totalHours = 0, totalCost = 0, totalShifts = 0, totalEmployees = 0, totalSales = 0, totalDelCount = 0;
  let serverScheduledHours = 0, serverScheduledCost = 0, serverActualHours = 0, serverActualCost = 0, serverForecastHours = 0, serverForecastCost = 0;

  for (const p of payloads) {
    if (p.error) continue;
    const sk = p.store_key;
    const sStore = stores.get(sk) || {
      label: p.label || sk, hours: 0, cost: 0, shifts: 0, employees: new Set(), days: 0, sales: 0,
      del_count: 0, driver_hours: 0, driver_cost: 0,
      day_metrics: new Map(),       // date → { hours, cost, sales, del_count, shifts }
      position_metrics: new Map(),  // pid → { name, color, depId, hours, cost, shifts }
      dow_metrics: new Map(),       // dow (0=Sun..6=Sat) → { hours, cost, sales, days, del_count }
    };
    stores.set(sk, sStore);

    // Server-computed rollups from BO_PR_SBS_List_Get
    for (const w of (p.summaries || [])) {
      for (const r of (w.rollup || [])) {
        serverScheduledHours += Number(r.SHRS) || 0;
        serverScheduledCost  += Number(r.SCST) || 0;
        serverActualHours    += Number(r.AHRS) || 0;
        serverActualCost     += Number(r.ACST) || 0;
        serverForecastHours  += Number(r.FHRS) || 0;
        serverForecastCost   += Number(r.FCST) || 0;
      }
    }

    // Schedule data
    for (const w of (p.weeks || [])) {
      // Position master
      for (const pos of (w.positions || [])) {
        if (!positionMaster.has(pos.PositionID)) {
          positionMaster.set(pos.PositionID, { name: pos.PositionName, color: pos.Color, depId: pos.PosDepID });
        }
      }
      for (const dep of (w.departments || [])) {
        deptMaster.set(dep.PosDepID, dep.DepName);
      }

      for (const emp of (w.employees || [])) {
        if (emp.IsSuspended) continue;
        const empKey = `${sk}|${emp.EmployeeID}`;
        const empRow = employees.get(empKey) || {
          store_key: sk, store_label: p.label || sk,
          employee_id: emp.EmployeeID, employee_no: emp.EmployeeNo,
          name: `${emp.Name || ''} ${emp.LastName || ''}`.trim(),
          email: emp.Email || '',
          age: emp.age,
          hours: 0, cost: 0, shifts: 0,
          by_position: new Map(), // pid → {hours, cost}
        };
        const wageByPos = new Map();
        for (const ep of (emp.Positions || [])) wageByPos.set(ep.PositionID, Number(ep.Wage) || 0);

        for (const av of (emp.Available || [])) {
          for (const s of (av.Schedule || [])) {
            if (filterDay && (s.BUSDate || '').slice(0,10) !== filterDay) continue;
            const h = shiftHours(s);
            const w_age = wageByPos.get(s.PositionID) || 0;
            const cost = h * w_age;
            empRow.hours += h;
            empRow.cost  += cost;
            empRow.shifts += 1;
            const pp = empRow.by_position.get(s.PositionID) || { hours: 0, cost: 0 };
            pp.hours += h; pp.cost += cost;
            empRow.by_position.set(s.PositionID, pp);

            sStore.hours += h;
            sStore.cost  += cost;
            sStore.shifts += 1;
            sStore.employees.add(emp.EmployeeID);

            // Per-store position breakdown
            const pName = positionMaster.get(s.PositionID)?.name || `#${s.PositionID}`;
            const pColor = positionMaster.get(s.PositionID)?.color;
            const pDep = positionMaster.get(s.PositionID)?.depId;
            const spm = sStore.position_metrics.get(s.PositionID) || { name: pName, color: pColor, depId: pDep, hours: 0, cost: 0, shifts: 0 };
            spm.hours += h; spm.cost += cost; spm.shifts += 1;
            sStore.position_metrics.set(s.PositionID, spm);

            // Driver tracking
            if (/driver/i.test(pName)) {
              sStore.driver_hours += h;
              sStore.driver_cost  += cost;
            }

            // Per-store day metrics
            const dKey2 = s.BUSDate ? s.BUSDate.slice(0,10) : '';
            if (dKey2) {
              const dm = sStore.day_metrics.get(dKey2) || { hours: 0, cost: 0, sales: 0, del_count: 0, shifts: 0 };
              dm.hours += h; dm.cost += cost; dm.shifts += 1;
              sStore.day_metrics.set(dKey2, dm);

              // Per-store DoW hours/cost (sales added later in weekdays loop)
              const dowKey = isoToDate(dKey2).getDay();
              const dow = sStore.dow_metrics.get(dowKey) || { hours: 0, cost: 0, sales: 0, days: 0, del_count: 0 };
              dow.hours += h; dow.cost += cost;
              sStore.dow_metrics.set(dowKey, dow);
            }

            const pm = positions.get(s.PositionID) || { id: s.PositionID, name: positionMaster.get(s.PositionID)?.name || `#${s.PositionID}`, color: positionMaster.get(s.PositionID)?.color, depId: positionMaster.get(s.PositionID)?.depId, hours: 0, cost: 0, shifts: 0 };
            pm.hours += h; pm.cost += cost; pm.shifts += 1;
            positions.set(s.PositionID, pm);

            const dKey = s.BUSDate ? s.BUSDate.slice(0,10) : '';
            const dB = dayBuckets.get(dKey) || { hours: 0, cost: 0, shifts: 0, sales: 0 };
            dB.hours += h; dB.cost += cost; dB.shifts += 1;
            dayBuckets.set(dKey, dB);

            totalHours += h; totalCost += cost; totalShifts += 1;
          }
        }
        employees.set(empKey, empRow);
      }

      // Pull sales into day buckets AND store/total rollups
      // WeekDays[i].WeekDayNo: 1=Mon..6=Sat, 0=Sun
      // The week range is sd..sd+6 (Mon..Sun)
      const sdIso = (w.sd || '').slice(0,10);
      if (sdIso) {
        const monDate = isoToDate(sdIso);
        for (const wd of (w.weekdays || [])) {
          const sales = Number(wd.Sales) || 0;
          const delCount = Array.isArray(wd.DelCount) ? wd.DelCount.reduce((a,b) => a + (Number(b)||0), 0) : 0;
          const offset = wd.WeekDayNo === 0 ? 6 : (wd.WeekDayNo - 1);
          const d = new Date(monDate);
          d.setDate(d.getDate() + offset);
          const dKey = dateToIso(d);
          if (filterDay && dKey !== filterDay) continue;
          const dB = dayBuckets.get(dKey) || { hours: 0, cost: 0, shifts: 0, sales: 0, del_count: 0 };
          dB.sales     += sales;
          dB.del_count += delCount;
          dayBuckets.set(dKey, dB);

          sStore.sales     += sales;
          sStore.del_count += delCount;
          totalSales       += sales;
          totalDelCount    += delCount;

          // Per-store day sales + delCount
          const sdm = sStore.day_metrics.get(dKey) || { hours: 0, cost: 0, sales: 0, del_count: 0, shifts: 0 };
          sdm.sales     += sales;
          sdm.del_count += delCount;
          sStore.day_metrics.set(dKey, sdm);

          // Per-store DoW rollup
          const dowKey = d.getDay(); // 0=Sun..6=Sat
          const dow = sStore.dow_metrics.get(dowKey) || { hours: 0, cost: 0, sales: 0, days: 0, del_count: 0 };
          dow.sales     += sales;
          dow.del_count += delCount;
          dow.days      += 1;
          sStore.dow_metrics.set(dowKey, dow);
        }
      }
    }
  }

  // Materialize aggregates
  const storeRows = Array.from(stores.entries()).map(([sk, s]) => {
    // Per-store derived metrics
    const dayMetrics = Array.from(s.day_metrics.entries())
      .map(([date, v]) => ({
        date, ...v,
        splh:      v.hours > 0 ? v.sales / v.hours : 0,
        labor_pct: v.sales > 0 ? (v.cost / v.sales) * 100 : 0,
      }))
      .sort((a,b) => a.date < b.date ? -1 : 1);

    const posMetrics = Array.from(s.position_metrics.entries())
      .map(([id, v]) => ({
        id, ...v,
        splh:      v.hours > 0 ? s.sales / v.hours : 0,
        labor_pct: s.sales > 0 ? (v.cost / s.sales) * 100 : 0,
      }))
      .sort((a,b) => b.hours - a.hours);

    const dowMetrics = Array.from(s.dow_metrics.entries())
      .map(([dow, v]) => ({
        dow, ...v,
        splh:      v.hours > 0 ? v.sales / v.hours : 0,
        labor_pct: v.sales > 0 ? (v.cost / v.sales) * 100 : 0,
      }));

    return {
      store_key: sk,
      label:     s.label,
      hours:     s.hours,
      cost:      s.cost,
      shifts:    s.shifts,
      employees: s.employees.size,
      sales:     s.sales,
      splh:      s.hours > 0 ? s.sales / s.hours : 0,
      labor_pct: s.sales > 0 ? (s.cost  / s.sales) * 100 : 0,
      del_count: s.del_count,
      driver_hours: s.driver_hours,
      driver_cost:  s.driver_cost,
      deliveries_per_driver_hr: s.driver_hours > 0 ? s.del_count / s.driver_hours : 0,
      day_metrics: dayMetrics,
      position_metrics: posMetrics,
      dow_metrics: dowMetrics,
    };
  }).sort((a,b) => b.sales - a.sales);

  const employeeRows = Array.from(employees.values()).map(e => ({
    ...e,
    by_position: Object.fromEntries(e.by_position),
  })).sort((a,b) => b.hours - a.hours);
  totalEmployees = employeeRows.length;

  const positionRows = Array.from(positions.values()).sort((a,b) => b.hours - a.hours).map(p => ({
    ...p,
    dep_name:  deptMaster.get(p.depId) || '',
    splh:      p.hours > 0 ? totalSales / p.hours : 0,
    labor_pct: totalSales > 0 ? (p.cost / totalSales) * 100 : 0,
  }));

  const dayRows = Array.from(dayBuckets.entries()).map(([date, v]) => ({ date, ...v }))
    .sort((a,b) => a.date < b.date ? -1 : 1);

  return {
    stores: storeRows,
    employees: employeeRows,
    positions: positionRows,
    days: dayRows,
    positionMaster: Object.fromEntries(positionMaster),
    totals: {
      hours: totalHours,
      cost: totalCost,
      shifts: totalShifts,
      employees: totalEmployees,
      stores: storeRows.length,
      sales: totalSales,
      splh:  totalHours > 0 ? totalSales / totalHours : 0,
      labor_pct: totalSales > 0 ? (totalCost / totalSales) * 100 : 0,
      del_count: totalDelCount,
      server_scheduled_hours: serverScheduledHours,
      server_scheduled_cost:  serverScheduledCost,
      server_actual_hours:    serverActualHours,
      server_actual_cost:     serverActualCost,
      server_forecast_hours:  serverForecastHours,
      server_forecast_cost:   serverForecastCost,
    },
  };
}

export function SchedulesTab({ currentStore, stores = [], log, isAuthError, onAuthRetry }) {
  const [activeSub, setActiveSub] = useState('summary');
  const [scope, setScope]         = useState('current'); // 'current'|'select'|'all'
  const [selected, setSelected]   = useState(new Set()); // store_keys when scope='select'

  // Date range — default to current week, snapped to Mon-Sun
  const [sdIso, setSdIso] = useState(() => mondayOf(todayIso()));
  const [edIso, setEdIso] = useState(() => sundayOf(todayIso()));
  const [filterDay, setFilterDay] = useState(''); // YYYY-MM-DD to restrict view
  const [dayDropOpen, setDayDropOpen] = useState(false);
  const dayDropRef = useRef(null);
  useEffect(() => {
    if (!dayDropOpen) return;
    const handler = (e) => { if (dayDropRef.current && !dayDropRef.current.contains(e.target)) setDayDropOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [dayDropOpen]);

  const [running, setRunning] = useState(false);
  const [error, setError]     = useState(null);
  const [payloads, setPayloads] = useState(null); // [{store_key,label,weeks,summaries,error?}]
  const [progress, setProgress] = useState({ completed: 0, total: 0, last: '' });

  // Toast
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const showToast = useCallback((kind, title, detail = '') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ kind, title, detail });
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const logRef = useRef(log);
  useEffect(() => { logRef.current = log; });

  // Snap range to weekly boundaries when changed
  const sdMon = mondayOf(sdIso);
  const edSun = sundayOf(edIso);
  const weekCount = (() => {
    const a = isoToDate(sdMon), b = isoToDate(edSun);
    return Math.floor((b - a) / (1000 * 60 * 60 * 24 * 7)) + 1;
  })();

  // Bulk progress subscription
  useEffect(() => {
    if (!running) return;
    const un = listen('schedule-bulk-progress', ev => {
      const p = ev.payload || {};
      setProgress({ completed: p.completed, total: p.total, last: `${p.label}: ${p.message}` });
      logRef.current?.(`[${p.completed}/${p.total}] ${p.label} (${p.store_key}): ${p.message}`, p.success ? 'info' : 'error');
    });
    return () => { un.then(fn => fn && fn()); };
  }, [running]);

  const run = async () => {
    setRunning(true); setError(null); setPayloads(null);
    setProgress({ completed: 0, total: 0, last: '' });
    try {
      if (scope === 'current') {
        if (!currentStore?.store_key) throw new Error('No store selected');
        const r = await invoke('pos_get_schedule', {
          storeKey: currentStore.store_key, sdIso: sdMon, edIso: edSun,
        });
        const label = `${currentStore.store_name || currentStore.store_key}${currentStore.city ? ` ${currentStore.city}` : ''}`;
        setPayloads([{ store_key: currentStore.store_key, label, weeks: r.weeks, summaries: r.summaries }]);
        logRef.current?.(`Loaded ${r.weeks.length} week(s) of schedules for ${label}`, 'success');
        showToast('success', 'Schedules loaded', `${r.weeks.length} week(s)`);
      } else {
        const pickList = scope === 'all'
          ? stores
          : stores.filter(s => selected.has(s.store_key));
        const list = pickList.filter(s => s.store_key).map(s => ({
          store_key: s.store_key,
          label: `${s.store_name || s.pos_store_number || s.store_key}${s.city ? ` ${s.city}` : ''}`,
        }));
        if (list.length === 0) throw new Error('No stores selected');
        logRef.current?.(`Bulk schedules: ${list.length} stores × ${weekCount} week(s)…`);
        const result = await invoke('pos_bulk_schedules', { stores: list, sdIso: sdMon, edIso: edSun });
        const entries = Object.values(result);
        setPayloads(entries);
        const errCount = entries.filter(e => e.error).length;
        showToast(errCount ? 'warn' : 'success', 'Bulk schedules loaded',
          `${entries.length - errCount} succeeded${errCount ? ` · ${errCount} failed` : ''}`);
      }
    } catch (e) {
      setError(String(e));
      logRef.current?.(`Schedules load failed: ${e}`, 'error');
      showToast('error', 'Load failed', String(e));
    } finally {
      setRunning(false);
    }
  };

  const view = useMemo(() => payloads ? aggregate(payloads, filterDay || null) : null, [payloads, filterDay]);

  // ── Comparison periods (Prior Period + 4-week Baseline) ──────────────────
  const [cmpPayloads, setCmpPayloads] = useState(null);     // { prior: [...], wk4: [...] }
  const [cmpLoading, setCmpLoading]   = useState(false);
  const [cmpProgress, setCmpProgress] = useState({ completed: 0, total: 0, last: '' });

  // Subscribe to bulk progress events while comparisons load (events are the same channel)
  useEffect(() => {
    if (!cmpLoading) return;
    const un = listen('schedule-bulk-progress', ev => {
      const p = ev.payload || {};
      setCmpProgress({ completed: p.completed, total: p.total, last: `${p.label}: ${p.message}` });
    });
    return () => { un.then(fn => fn && fn()); };
  }, [cmpLoading]);

  function periodLengthDays(sd, ed) {
    return Math.round((isoToDate(ed) - isoToDate(sd)) / 86400000) + 1;
  }
  function shiftPeriod(sd, ed, daysBack) {
    const sdD = isoToDate(sd); sdD.setDate(sdD.getDate() - daysBack);
    const edD = isoToDate(ed); edD.setDate(edD.getDate() - daysBack);
    return { sd: dateToIso(sdD), ed: dateToIso(edD) };
  }

  const pullComparisons = async () => {
    if (cmpLoading || !view) return;
    setCmpLoading(true); setCmpProgress({ completed: 0, total: 0, last: '' });
    try {
      const len = periodLengthDays(sdMon, edSun);
      const prior = shiftPeriod(sdMon, edSun, len);
      // 4-week baseline: 28 days immediately prior to current start, snapped to weeks
      const wk4Start = (() => { const d = isoToDate(sdMon); d.setDate(d.getDate() - 28); return dateToIso(d); })();
      const wk4End   = (() => { const d = isoToDate(sdMon); d.setDate(d.getDate() - 1);  return dateToIso(d); })();
      const skipWk4 = len === 28 && prior.sd === wk4Start && prior.ed === wk4End;

      const storeList = view.stores.map(s => ({ store_key: s.store_key, label: s.label }));
      if (storeList.length === 0) throw new Error('No stores in current view');

      const fetchRange = async (sd, ed) => {
        if (storeList.length === 1) {
          const r = await invoke('pos_get_schedule', { storeKey: storeList[0].store_key, sdIso: sd, edIso: ed });
          return [{ store_key: storeList[0].store_key, label: storeList[0].label, weeks: r.weeks, summaries: r.summaries }];
        }
        const r = await invoke('pos_bulk_schedules', { stores: storeList, sdIso: sd, edIso: ed });
        return Object.values(r);
      };

      logRef.current?.(`Pulling comparisons: prior period (${prior.sd}→${prior.ed})${skipWk4 ? '' : ` + 4-week baseline (${wk4Start}→${wk4End})`}`);
      const priorRes = await fetchRange(prior.sd, prior.ed);
      const wk4Res   = skipWk4 ? priorRes : await fetchRange(wk4Start, wk4End);
      setCmpPayloads({ prior: priorRes, wk4: wk4Res, prior_range: prior, wk4_range: { sd: wk4Start, ed: wk4End } });
      showToast('success', 'Comparisons loaded', `Prior period + 4-week baseline ready`);
    } catch (e) {
      logRef.current?.(`Comparison load failed: ${e}`, 'error');
      showToast('error', 'Comparisons failed', String(e));
    } finally {
      setCmpLoading(false);
    }
  };

  // Derived: aggregate the two comparison periods (filterDay does NOT apply to baselines)
  const cmpView = useMemo(() => {
    if (!cmpPayloads) return null;
    const priorAgg = aggregate(cmpPayloads.prior, null);
    const wk4Agg   = aggregate(cmpPayloads.wk4, null);
    // 4wk baseline is "per week", so divide totals by 4 where additive
    return { prior: priorAgg, wk4: wk4Agg, prior_range: cmpPayloads.prior_range, wk4_range: cmpPayloads.wk4_range };
  }, [cmpPayloads]);

  // Clear comparisons when the primary range changes (they become stale)
  useEffect(() => { setCmpPayloads(null); }, [sdMon, edSun]);

  // Helpers used by exports/UI to read comparison values for a given store
  function lookupCmp(storeKey) {
    if (!cmpView) return null;
    const prior = cmpView.prior.stores.find(s => s.store_key === storeKey);
    const wk4   = cmpView.wk4.stores.find(s => s.store_key === storeKey);
    return { prior, wk4 };
  }

  // Exports
  const anyDriverData = view ? view.stores.some(s => (s.driver_hours || 0) > 0 || (s.del_count || 0) > 0) : false;

  const exportSummary = (format) => {
    if (!view) return;
    const headers = ['Store', 'Sales', 'Hours', 'Cost', 'SPLH', 'Labor %', 'Shifts', 'Employees'];
    if (anyDriverData) headers.push('Driver Hrs', 'Driver $', 'Deliveries', '$/Delivery', 'Del/Driver Hr', 'Driver % of Labor');
    if (cmpView) headers.push(
      'Prior Sales', 'Δ Sales %', 'Prior Labor %', 'Δ Labor pp',
      'Prior SPLH', 'Δ SPLH %',
      '4wk Avg Sales/wk', '4wk Avg Labor %', '4wk Avg SPLH',
    );

    const rows = view.stores.map(s => {
      const row = [
        s.label, s.sales.toFixed(2), s.hours.toFixed(2), s.cost.toFixed(2),
        s.splh.toFixed(2), s.labor_pct.toFixed(2), s.shifts, s.employees,
      ];
      if (anyDriverData) {
        const cpd  = s.del_count > 0 ? s.driver_cost / s.del_count : 0;
        const dpdh = s.driver_hours > 0 ? s.del_count / s.driver_hours : 0;
        const drvPct = s.cost > 0 ? (s.driver_cost / s.cost) * 100 : 0;
        row.push(
          (s.driver_hours || 0).toFixed(2), (s.driver_cost || 0).toFixed(2), s.del_count || 0,
          cpd.toFixed(2), dpdh.toFixed(2), drvPct.toFixed(1),
        );
      }
      if (cmpView) {
        const c = lookupCmp(s.store_key);
        const p = c?.prior;
        const w = c?.wk4;
        const wk4WeekCount = 4;
        const dSalesPct  = p && p.sales > 0 ? ((s.sales - p.sales) / p.sales) * 100 : 0;
        const dLaborPP   = p ? (s.labor_pct - p.labor_pct) : 0;
        const dSplhPct   = p && p.splh > 0 ? ((s.splh - p.splh) / p.splh) * 100 : 0;
        const wk4Sales   = w ? w.sales / wk4WeekCount : 0;
        row.push(
          (p?.sales || 0).toFixed(2), dSalesPct.toFixed(1),
          (p?.labor_pct || 0).toFixed(2), dLaborPP.toFixed(2),
          (p?.splh || 0).toFixed(2), dSplhPct.toFixed(1),
          wk4Sales.toFixed(2), (w?.labor_pct || 0).toFixed(2), (w?.splh || 0).toFixed(2),
        );
      }
      return row;
    });
    const base = `schedules_summary_${sdMon}_${edSun}`;
    if (format === 'csv') downloadBlob(new Blob([rowsToCsv(headers, rows)], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    else downloadXlsx(headers, rows, `${base}.xlsx`, 'Summary');
    showToast('success', 'Export complete', `${base}.${format}`);
  };
  const exportPositions = (format) => {
    if (!view) return;
    const headers = ['Position', 'Department', 'Hours', 'Cost', 'SPLH', 'Labor %', 'Shifts', '% of Hours'];
    const rows = view.positions.map(p => [
      p.name, p.dep_name || `#${p.depId}`,
      p.hours.toFixed(2), p.cost.toFixed(2),
      p.splh.toFixed(2), p.labor_pct.toFixed(2),
      p.shifts,
      view.totals.hours > 0 ? ((p.hours / view.totals.hours) * 100).toFixed(2) : '0',
    ]);
    const base = `schedules_positions_${sdMon}_${edSun}${filterDay ? `_${filterDay}` : ''}`;
    if (format === 'csv') downloadBlob(new Blob([rowsToCsv(headers, rows)], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    else downloadXlsx(headers, rows, `${base}.xlsx`, 'Positions');
    showToast('success', 'Export complete', `${base}.${format}`);
  };
  const exportEmployees = (format) => {
    if (!view) return;
    const headers = ['Store', 'Employee No', 'Name', 'Email', 'Hours', 'Cost', 'Shifts'];
    const rows = view.employees.map(e => [e.store_label, e.employee_no, e.name, e.email, e.hours.toFixed(2), e.cost.toFixed(2), e.shifts]);
    const base = `schedules_employees_${sdMon}_${edSun}`;
    if (format === 'csv') downloadBlob(new Blob([rowsToCsv(headers, rows)], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    else downloadXlsx(headers, rows, `${base}.xlsx`, 'Employees');
    showToast('success', 'Export complete', `${base}.${format}`);
  };
  const exportShifts = (format) => {
    if (!view || !payloads) return;
    const headers = ['Store', 'Date', 'Employee No', 'Name', 'Position', 'Start', 'End', 'Hours', 'Wage', 'Cost', 'Published'];
    const rows = [];
    for (const p of (payloads || [])) {
      for (const w of (p.weeks || [])) {
        const posById = {}; for (const pos of (w.positions||[])) posById[pos.PositionID] = pos;
        for (const emp of (w.employees || [])) {
          const wageByPos = {}; for (const ep of (emp.Positions||[])) wageByPos[ep.PositionID] = Number(ep.Wage) || 0;
          for (const av of (emp.Available || [])) {
            for (const s of (av.Schedule || [])) {
              if (filterDay && (s.BUSDate || '').slice(0,10) !== filterDay) continue;
              const h = shiftHours(s);
              const wage = wageByPos[s.PositionID] || 0;
              rows.push([
                p.label, (s.BUSDate || '').slice(0,10),
                emp.EmployeeNo, `${emp.Name||''} ${emp.LastName||''}`.trim(),
                posById[s.PositionID]?.PositionName || `#${s.PositionID}`,
                fmtMin(s.StartDayMinute), fmtMin(s.EndDayMinute),
                h.toFixed(2), wage.toFixed(2), (h*wage).toFixed(2),
                s.Published ? 'yes' : 'no',
              ]);
            }
          }
        }
      }
    }
    const base = `schedules_shifts_${sdMon}_${edSun}${filterDay ? `_${filterDay}` : ''}`;
    if (format === 'csv') downloadBlob(new Blob([rowsToCsv(headers, rows)], {type:'text/csv;charset=utf-8'}), `${base}.csv`);
    else downloadXlsx(headers, rows, `${base}.xlsx`, 'Shifts');
    showToast('success', 'Export complete', `${base}.${format}`);
  };

  // ── Multi-sheet workbook export ──────────────────────────────────────────
  // Bundles Summary (with optional comparisons), Labor% Heatmap, SPLH Heatmap,
  // Position Mix %, Driver Stats, Risks (approaching OT), and a README.
  const exportWorkbook = () => {
    if (!view) return;
    const wb = XLSX.utils.book_new();
    const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mon..Sun (s.dow_metrics uses 0=Sun..6=Sat)
    const DOW_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

    // ── Sheet 1: Summary ──
    const sumHeaders = ['Store', 'Sales', 'Hours', 'Cost', 'SPLH', 'Labor %', 'Shifts', 'Employees'];
    if (anyDriverData) sumHeaders.push('Driver Hrs', 'Driver $', 'Deliveries', '$/Delivery', 'Del/Driver Hr', 'Driver % of Labor');
    if (cmpView) sumHeaders.push(
      'Prior Sales', 'Δ Sales %', 'Prior Labor %', 'Δ Labor pp',
      'Prior SPLH', 'Δ SPLH %', '4wk Avg Sales/wk', '4wk Avg Labor %', '4wk Avg SPLH',
    );
    const sumRows = view.stores.map(s => {
      const row = [
        s.label, +s.sales.toFixed(2), +s.hours.toFixed(2), +s.cost.toFixed(2),
        +s.splh.toFixed(2), +s.labor_pct.toFixed(2), s.shifts, s.employees,
      ];
      if (anyDriverData) {
        const cpd  = s.del_count > 0 ? s.driver_cost / s.del_count : 0;
        const dpdh = s.driver_hours > 0 ? s.del_count / s.driver_hours : 0;
        const drvPct = s.cost > 0 ? (s.driver_cost / s.cost) * 100 : 0;
        row.push(+((s.driver_hours||0).toFixed(2)), +((s.driver_cost||0).toFixed(2)), s.del_count || 0,
          +cpd.toFixed(2), +dpdh.toFixed(2), +drvPct.toFixed(1));
      }
      if (cmpView) {
        const c = lookupCmp(s.store_key); const p = c?.prior; const w = c?.wk4;
        const dSalesPct = p && p.sales > 0 ? ((s.sales - p.sales) / p.sales) * 100 : 0;
        const dLaborPP  = p ? (s.labor_pct - p.labor_pct) : 0;
        const dSplhPct  = p && p.splh > 0 ? ((s.splh - p.splh) / p.splh) * 100 : 0;
        const wk4Sales  = w ? w.sales / 4 : 0;
        row.push(
          +((p?.sales || 0).toFixed(2)), +dSalesPct.toFixed(1),
          +((p?.labor_pct || 0).toFixed(2)), +dLaborPP.toFixed(2),
          +((p?.splh || 0).toFixed(2)), +dSplhPct.toFixed(1),
          +wk4Sales.toFixed(2), +((w?.labor_pct || 0).toFixed(2)), +((w?.splh || 0).toFixed(2)),
        );
      }
      return row;
    });
    // Chain totals row
    const tot = view.totals;
    const totRow = ['ALL STORES', +tot.sales.toFixed(2), +tot.hours.toFixed(2), +tot.cost.toFixed(2),
      +tot.splh.toFixed(2), +tot.labor_pct.toFixed(2), tot.shifts, tot.employees];
    while (totRow.length < sumHeaders.length) totRow.push('');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([sumHeaders, ...sumRows, [], totRow]), 'Summary');

    // ── Sheet 2: Labor % Heatmap (rows = stores, cols = DoW) ──
    const lhHeaders = ['Store', ...DOW_LABELS, 'Week Avg %'];
    const lhRows = view.stores.map(s => {
      const cells = [s.label];
      for (const dow of DOW_ORDER) {
        const d = (s.dow_metrics || []).find(x => x.dow === dow);
        cells.push(d && d.sales > 0 ? +d.labor_pct.toFixed(2) : '');
      }
      cells.push(+s.labor_pct.toFixed(2));
      return cells;
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([lhHeaders, ...lhRows]), 'Labor% Heatmap');

    // ── Sheet 3: SPLH Heatmap (rows = stores, cols = DoW) ──
    const shHeaders = ['Store', ...DOW_LABELS, 'Week Avg $'];
    const shRows = view.stores.map(s => {
      const cells = [s.label];
      for (const dow of DOW_ORDER) {
        const d = (s.dow_metrics || []).find(x => x.dow === dow);
        cells.push(d && d.hours > 0 ? +d.splh.toFixed(2) : '');
      }
      cells.push(+s.splh.toFixed(2));
      return cells;
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([shHeaders, ...shRows]), 'SPLH Heatmap');

    // ── Sheet 4: Position Mix % (rows = position, cols = stores; values = % of that store's labor $) ──
    const allPositions = new Set();
    view.stores.forEach(s => (s.position_metrics || []).forEach(p => p.cost > 0 && allPositions.add(p.name)));
    const posList = Array.from(allPositions).sort();
    const pmHeaders = ['Position', 'Chain Avg %', ...view.stores.map(s => s.label)];
    const pmRows = posList.map(pname => {
      const perStore = view.stores.map(s => {
        const p = (s.position_metrics || []).find(x => x.name === pname);
        return p && s.cost > 0 ? (p.cost / s.cost) * 100 : null;
      });
      const present = perStore.filter(v => v != null);
      const avg = present.length > 0 ? present.reduce((a,b) => a+b, 0) / present.length : 0;
      return [pname, +avg.toFixed(2), ...perStore.map(v => v == null ? '' : +v.toFixed(2))];
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([pmHeaders, ...pmRows]), 'Position Mix %');

    // ── Sheet 5: Driver Stats (only if any driver data) ──
    if (anyDriverData) {
      const dsHeaders = ['Store', 'Driver Hrs', 'Driver $', 'Deliveries', '$/Delivery', 'Del/Driver Hr', 'Driver % of Labor'];
      const dsRows = view.stores
        .filter(s => (s.driver_hours || 0) > 0 || (s.del_count || 0) > 0)
        .map(s => {
          const cpd  = s.del_count > 0 ? s.driver_cost / s.del_count : 0;
          const dpdh = s.driver_hours > 0 ? s.del_count / s.driver_hours : 0;
          const drvPct = s.cost > 0 ? (s.driver_cost / s.cost) * 100 : 0;
          return [s.label, +(s.driver_hours).toFixed(2), +(s.driver_cost).toFixed(2), s.del_count || 0,
            +cpd.toFixed(2), +dpdh.toFixed(2), +drvPct.toFixed(1)];
        });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([dsHeaders, ...dsRows]), 'Driver Stats');
    }

    // ── Sheet 6: Risks (approaching/over OT) ──
    const rkHeaders = ['Store', 'Employee No', 'Name', 'Hours', 'Cost', 'Risk'];
    const rkRows = (view.employees || [])
      .filter(e => e.hours > 36)
      .sort((a,b) => b.hours - a.hours)
      .map(e => [e.store_label, e.employee_no, e.name, +e.hours.toFixed(2), +e.cost.toFixed(2),
        e.hours >= 40 ? 'OVERTIME' : 'OT RISK']);
    if (rkRows.length === 0) rkRows.push(['(no employees scheduled above 36 hrs)', '', '', '', '', '']);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([rkHeaders, ...rkRows]), 'Risks');

    // ── Sheet 7: Shifts (raw, only when single-day or small data set to avoid bloat) ──
    // Always include — power users want it. Reuse exportShifts logic inline.
    const shRawHeaders = ['Store', 'Date', 'Employee No', 'Name', 'Position', 'Start', 'End', 'Hours', 'Wage', 'Cost', 'Published'];
    const shRawRows = [];
    for (const p of (payloads || [])) {
      for (const w of (p.weeks || [])) {
        const posById = {}; for (const pos of (w.positions || [])) posById[pos.PositionID] = pos;
        for (const emp of (w.employees || [])) {
          const wageByPos = {}; for (const ep of (emp.Positions || [])) wageByPos[ep.PositionID] = Number(ep.Wage) || 0;
          for (const av of (emp.Available || [])) {
            for (const s of (av.Schedule || [])) {
              if (filterDay && (s.BUSDate || '').slice(0,10) !== filterDay) continue;
              const h = shiftHours(s); const wage = wageByPos[s.PositionID] || 0;
              shRawRows.push([
                p.label, (s.BUSDate || '').slice(0,10), emp.EmployeeNo,
                `${emp.Name||''} ${emp.LastName||''}`.trim(),
                posById[s.PositionID]?.PositionName || `#${s.PositionID}`,
                fmtMin(s.StartDayMinute), fmtMin(s.EndDayMinute),
                +h.toFixed(2), +wage.toFixed(2), +(h*wage).toFixed(2),
                s.Published ? 'yes' : 'no',
              ]);
            }
          }
        }
      }
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([shRawHeaders, ...shRawRows]), 'Shifts (raw)');

    // ── Sheet 0: README (added last so it gets sheet index 0 via book_set_sheet) ──
    const readme = [
      ['Ahiyakawo — Schedules Workbook'],
      [],
      [`Period`, `${sdMon} → ${edSun}`],
      [`Stores`, view.stores.length],
      [`Generated`, new Date().toLocaleString()],
      [`Filter day`, filterDay || '(all days in range)'],
      cmpView ? [`Comparisons`, `Prior period ${cmpView.prior_range.sd}→${cmpView.prior_range.ed}; 4-week baseline ${cmpView.wk4_range.sd}→${cmpView.wk4_range.ed}`] : [`Comparisons`, '(not loaded)'],
      [],
      ['Sheets'],
      ['Summary',            'Per-store totals + driver stats + WoW/4wk deltas (if comparisons loaded). "ALL STORES" row at bottom is chain rollup.'],
      ['Labor% Heatmap',     'Mon–Sun labor % per store. In Excel: select B2 to the last data cell → Home → Conditional Formatting → Color Scales → choose Red-White-Green reversed (high=red).'],
      ['SPLH Heatmap',       'Mon–Sun SPLH per store. Apply Color Scales as green-white-red (high=green).'],
      ['Position Mix %',     'Share of each store\'s labor $ allocated to each position. Chain Avg column lets you spot stores far above/below the chain mix.'],
      anyDriverData ? ['Driver Stats',  'Driver utilization metrics. Watch $/Delivery (target ~$4–6) and Del/Driver Hr (target ≥1.5).'] : null,
      ['Risks',              'Employees scheduled close to or over 40 hrs. OVERTIME = ≥40, OT RISK = 36–39.99.'],
      ['Shifts (raw)',       'Every individual scheduled shift in the range. Use for ad-hoc pivots.'],
      [],
      ['Conventions'],
      ['SPLH',               'Sales per Labor Hour = Sales ÷ Hours'],
      ['Labor %',            'Cost ÷ Sales × 100'],
      ['Driver % of Labor',  'Driver $ ÷ Total Labor $ × 100'],
      ['$/Delivery',         'Driver $ ÷ Deliveries (lower is better, within reason)'],
    ].filter(Boolean);
    const wsR = XLSX.utils.aoa_to_sheet(readme);
    XLSX.utils.book_append_sheet(wb, wsR, 'README');
    // Move README to first position
    wb.SheetNames = ['README', ...wb.SheetNames.filter(n => n !== 'README')];

    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const name = `schedules_workbook_${sdMon}_${edSun}${filterDay ? `_${filterDay}` : ''}.xlsx`;
    downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
    showToast('success', 'Workbook export complete', name);
  };

  const setQuickRange = (kind) => {
    const today = todayIso();
    if (kind === 'this_week') {
      setSdIso(mondayOf(today)); setEdIso(sundayOf(today));
    } else if (kind === 'last_week') {
      const sd = mondayOf(today);
      const sdD = isoToDate(sd); sdD.setDate(sdD.getDate() - 7);
      const ed = new Date(sdD); ed.setDate(ed.getDate() + 6);
      setSdIso(dateToIso(sdD)); setEdIso(dateToIso(ed));
    } else if (kind === 'this_month') {
      const d = isoToDate(today);
      const first = new Date(d.getFullYear(), d.getMonth(), 1);
      const last  = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      setSdIso(dateToIso(first)); setEdIso(dateToIso(last));
    } else if (kind === 'last_4w') {
      const sd = mondayOf(today);
      const sdD = isoToDate(sd); sdD.setDate(sdD.getDate() - 21);
      setSdIso(dateToIso(sdD)); setEdIso(sundayOf(today));
    }
  };

  const dayOptions = view ? view.days.map(d => d.date) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>

      {/* Controls */}
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '12px', alignItems: 'start' }}>
        {/* Left column: scope */}
        <div>
          <label style={SM_LABEL}>Scope</label>
          <div style={{ display: 'flex', gap: '4px', background: T.surface, padding: '3px', borderRadius: '8px', border: SM_BORDER, width: 'fit-content' }}>
            {SCOPES.map(([k,label]) => (
              <button key={k} onClick={() => setScope(k)} {...HOVER_BTN}
                style={{ ...SM_BTN, padding: '5px 12px', background: scope===k ? T.accent : 'transparent', color: scope===k ? '#05181A' : T.muted }}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Right column: date range */}
        <div>
          <label style={SM_LABEL}>Range (week-snapped Mon–Sun)</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <PauseDatePicker value={sdIso} onChange={setSdIso} />
            <span style={{ color: T.muted }}>→</span>
            <PauseDatePicker value={edIso} onChange={setEdIso} />
            <span style={{ color: T.dim, fontSize: '0.74rem', marginLeft: '6px' }}>
              {sdMon} → {edSun} · {weekCount} wk
            </span>
            <div style={{ display: 'flex', gap: '4px', marginLeft: '12px', flexWrap: 'wrap' }}>
              {[['this_week','This week'],['last_week','Last week'],['last_4w','Last 4 wk'],['this_month','This month']].map(([k,l]) => (
                <button key={k} onClick={() => setQuickRange(k)} {...HOVER_BTN}
                  style={{ ...SM_BTN, padding: '4px 10px', fontSize: '0.74rem', background: T.card2, color: T.muted, border: SM_BORDER }}>
                  {l}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Store picker (when scope === 'select') */}
      {scope === 'select' && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '10px', padding: '10px 12px', maxHeight: '180px', overflow: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
            <span style={{ color: T.muted, fontSize: '0.76rem' }}>{selected.size}/{stores.length} stores selected</span>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button onClick={() => setSelected(new Set(stores.map(s => s.store_key)))} {...HOVER_BTN} style={{ ...SM_BTN, fontSize: '0.72rem', padding: '3px 8px', background: T.card2, color: T.muted, border: SM_BORDER }}>All</button>
              <button onClick={() => setSelected(new Set())} {...HOVER_BTN} style={{ ...SM_BTN, fontSize: '0.72rem', padding: '3px 8px', background: T.card2, color: T.muted, border: SM_BORDER }}>None</button>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '4px' }}>
            {stores.filter(s => s.store_key).map(s => {
              const isSel = selected.has(s.store_key);
              return (
                <label key={s.store_key} style={{ cursor: 'pointer', fontSize: '0.78rem', color: isSel ? T.text : T.muted, display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <input type="checkbox" checked={isSel}
                    onChange={() => {
                      const n = new Set(selected);
                      if (isSel) n.delete(s.store_key); else n.add(s.store_key);
                      setSelected(n);
                    }}
                  />
                  <span>{s.store_name}{s.city ? ` · ${s.city}` : ''}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Action row */}
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={run} disabled={running} {...HOVER_BTN}
          style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `0.5px solid ${T.accent}` }}>
          {running ? 'Loading…' : 'Load Schedules'}
        </button>

        {view && (
          <button onClick={pullComparisons} disabled={cmpLoading} {...HOVER_BTN}
            title="Pull prior period and 4-week baseline so exports can include WoW / 4wk Avg deltas"
            style={{
              ...SM_BTN, padding: '6px 12px', fontSize: '0.78rem',
              background: cmpView ? T.greenSubtle : T.card2,
              color: cmpView ? T.green : T.muted,
              border: `0.5px solid ${cmpView ? T.green : T.border}`,
            }}>
            {cmpLoading ? 'Loading…' : (cmpView ? '✓ Comparisons loaded · Refresh' : '+ Add WoW + 4wk comparisons')}
          </button>
        )}
        {view && dayOptions.length > 0 && (
          <>
            <label style={{ color: T.muted, fontSize: '0.78rem', marginLeft: '12px' }}>Filter day:</label>
            <div ref={dayDropRef} style={{ position: 'relative', minWidth: '180px' }}>
              <button type="button" onClick={() => setDayDropOpen(o => !o)} {...HOVER_BTN}
                style={{
                  ...SM_BTN, width: '100%', padding: '5px 10px', fontSize: '0.78rem',
                  background: SM_INPUT_BG, color: T.text, border: `0.5px solid ${dayDropOpen ? T.borderHi : T.border}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left',
                }}>
                <span>{filterDay || 'All days in range'}</span>
                <span style={{ color: T.muted, fontSize: '0.7rem', marginLeft: '8px' }}>{dayDropOpen ? '▲' : '▼'}</span>
              </button>
              {dayDropOpen && (
                <div style={{
                  position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 200,
                  background: T.surface, border: `1px solid ${T.borderHi}`, borderRadius: '8px',
                  maxHeight: '240px', overflowY: 'auto', boxShadow: '0 8px 28px rgba(0,0,0,0.7)',
                }}>
                  <div
                    onMouseDown={e => { e.preventDefault(); setFilterDay(''); setDayDropOpen(false); }}
                    style={{
                      padding: '6px 10px', cursor: 'pointer', fontSize: '0.78rem',
                      color: !filterDay ? T.accent : T.text, fontWeight: !filterDay ? 700 : 400,
                      borderBottom: `0.5px solid ${T.border}`,
                      background: !filterDay ? T.glow : 'transparent',
                    }}
                    onMouseEnter={e => { if (filterDay) e.currentTarget.style.background = T.hover; }}
                    onMouseLeave={e => { if (filterDay) e.currentTarget.style.background = 'transparent'; }}
                  >
                    All days in range
                  </div>
                  {dayOptions.map(d => {
                    const active = d === filterDay;
                    const dow = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][isoToDate(d).getDay()];
                    return (
                      <div key={d}
                        onMouseDown={e => { e.preventDefault(); setFilterDay(d); setDayDropOpen(false); }}
                        style={{
                          padding: '6px 10px', cursor: 'pointer', fontSize: '0.78rem',
                          color: active ? T.accent : T.text, fontWeight: active ? 700 : 400,
                          background: active ? T.glow : 'transparent',
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        }}
                        onMouseEnter={e => { if (!active) e.currentTarget.style.background = T.hover; }}
                        onMouseLeave={e => { if (!active) e.currentTarget.style.background = 'transparent'; }}
                      >
                        <span>{d}</span>
                        <span style={{ color: T.muted, fontSize: '0.72rem' }}>{dow}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ ...SM_LABEL, marginBottom: 0, marginRight: '4px' }}>Export</span>
          <ExportMenu label="Summary"   disabled={!view} onCsv={() => exportSummary('csv')}   onXlsx={() => exportSummary('xlsx')}   tone={T.accent} />
          <ExportMenu label="Positions" disabled={!view} onCsv={() => exportPositions('csv')} onXlsx={() => exportPositions('xlsx')} tone={T.green} />
          <ExportMenu label="Employees" disabled={!view} onCsv={() => exportEmployees('csv')} onXlsx={() => exportEmployees('xlsx')} tone={T.soft} />
          <ExportMenu label="Shifts"    disabled={!view} onCsv={() => exportShifts('csv')}    onXlsx={() => exportShifts('xlsx')}    tone={T.amber} />
          <button onClick={exportWorkbook} disabled={!view} {...HOVER_BTN}
            title="Multi-sheet XLSX: Summary + heatmaps + position mix + driver stats + risks"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: '6px',
              background: T.glow, border: `0.5px solid ${T.accent}`, borderRadius: '7px',
              padding: '4px 12px', fontSize: '0.76rem', fontWeight: 700, color: T.accent,
              cursor: view ? 'pointer' : 'default', opacity: view ? 1 : 0.5,
            }}>
            ⤓ Workbook .xlsx
          </button>
        </div>
      </div>

      {/* Progress */}
      {running && progress.total > 0 && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '8px', padding: '10px 12px' }}>
          <div style={{ fontSize: '0.78rem', color: T.muted, display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
            <span>Fetching stores</span>
            <span>{progress.completed}/{progress.total} ({Math.round((progress.completed/progress.total)*100)}%)</span>
          </div>
          <div style={{ height: '6px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${(progress.completed/progress.total)*100}%`, background: `linear-gradient(90deg, ${T.accent}, ${T.soft})`, transition: 'width 0.3s' }} />
          </div>
          <div style={{ fontSize: '0.72rem', color: T.dim, marginTop: '4px' }}>{progress.last}</div>
        </div>
      )}

      {/* Comparison fetch progress */}
      {cmpLoading && cmpProgress.total > 0 && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '8px', padding: '10px 12px' }}>
          <div style={{ fontSize: '0.78rem', color: T.muted, display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
            <span>Pulling prior period + 4-week baseline</span>
            <span>{cmpProgress.completed}/{cmpProgress.total} ({Math.round((cmpProgress.completed/cmpProgress.total)*100)}%)</span>
          </div>
          <div style={{ height: '6px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${(cmpProgress.completed/cmpProgress.total)*100}%`, background: `linear-gradient(90deg, ${T.green}, ${T.soft})`, transition: 'width 0.3s' }} />
          </div>
          <div style={{ fontSize: '0.72rem', color: T.dim, marginTop: '4px' }}>{cmpProgress.last}</div>
        </div>
      )}

      {error && (
        <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '10px 12px', color: T.rose }}>{error}</div>
      )}

      {/* Sub-tab bar (only after data loaded) */}
      {view && (
        <>
          <div style={{ display: 'flex', gap: '0', borderBottom: `0.5px solid ${T.border}`, width: '100%' }}>
            {SUB_TABS.map(([k,label]) => {
              const active = activeSub === k;
              return (
                <button key={k} onClick={() => setActiveSub(k)}
                  onMouseEnter={e => { if (!active) e.currentTarget.style.color = T.text; }}
                  onMouseLeave={e => { if (!active) e.currentTarget.style.color = T.muted; }}
                  style={{
                    background: 'transparent', border: 'none', cursor: 'pointer',
                    padding: '8px 14px 10px', fontSize: '0.8rem', fontWeight: active ? 700 : 500,
                    color: active ? T.accent : T.muted,
                    borderBottom: active ? `2px solid ${T.accent}` : '2px solid transparent',
                    marginBottom: '-1px',
                    transition: 'color 0.15s',
                  }}>
                  {label}
                </button>
              );
            })}
          </div>

          {/* Stat cards — 4-col grid (wraps to 2 rows at 8 cards) */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }}>
            <StatCard label="Stores"    value={view.totals.stores}    tone="info"    icon="◆" />
            <StatCard label="Employees" value={view.totals.employees} tone="accent"  icon="◉" />
            <StatCard label="Shifts"    value={view.totals.shifts}    tone="warning" icon="▢" />
            <StatCard label="Hours (computed)" value={view.totals.hours.toFixed(1)} tone="accent" icon="⏱"
              sub={view.totals.server_scheduled_hours ? `Server SHRS: ${view.totals.server_scheduled_hours.toFixed(1)}` : ''} />
            <StatCard label="Labor $ (computed)" value={`$${view.totals.cost.toFixed(2)}`} tone="success" icon="$"
              sub={view.totals.server_scheduled_cost ? `Server SCST: $${view.totals.server_scheduled_cost.toFixed(2)}` : ''} />
            {view.totals.server_actual_hours > 0 && (
              <StatCard label="Actual Hrs (server)" value={view.totals.server_actual_hours.toFixed(1)} tone="warning" icon="⏰"
                sub={`$${view.totals.server_actual_cost.toFixed(2)}`} />
            )}
            <StatCard label="Sales $" value={`$${view.totals.sales.toFixed(2)}`} tone="success" icon="◎" />
            <StatCard label="$ / Labor Hr (SPLH)" value={`$${view.totals.splh.toFixed(2)}`} tone={splhTone(view.totals.splh)} icon="↗"
              sub="Sales ÷ scheduled hours" />
            <StatCard label="Labor % of Sales" value={`${view.totals.labor_pct.toFixed(1)}%`} tone={laborPctTone(view.totals.labor_pct)} icon="%"
              sub="Cost ÷ sales × 100" />
          </div>

          {activeSub === 'summary'  && view.stores.length > 1 && <StoreSummary view={view} />}
          {activeSub === 'summary'  && view.stores.length <= 1 && (
            <div style={{ color: T.dim, fontSize: '0.78rem', fontStyle: 'italic', padding: '20px', textAlign: 'center', border: `0.5px dashed ${T.border}`, borderRadius: '10px' }}>
              Per-store breakdown appears when more than one store is loaded.
            </div>
          )}
          {activeSub === 'insights' && <Insights view={view} sdMon={sdMon} edSun={edSun} showToast={showToast} log={logRef} payloads={payloads} />}
          {activeSub === 'employee' && <ByEmployee view={view} />}
          {activeSub === 'day'      && <ByDay view={view} />}
          {activeSub === 'position' && <ByPosition view={view} />}
        </>
      )}

      {/* Toast */}
      {toast && (
        <div onClick={() => setToast(null)}
          style={{
            position: 'fixed', bottom: '24px', right: '24px', zIndex: 11000,
            background: T.card2,
            border: `1px solid ${toast.kind === 'error' ? T.roseBorder : T.borderHi}`,
            borderLeft: `4px solid ${toast.kind === 'error' ? T.rose : toast.kind === 'warn' ? T.amber : T.green}`,
            borderRadius: '10px', padding: '12px 16px', minWidth: '280px', maxWidth: '420px',
            boxShadow: '0 12px 36px rgba(0,0,0,0.6)', cursor: 'pointer',
          }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{
              width: '20px', height: '20px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: toast.kind === 'error' ? T.roseSubtle : toast.kind === 'warn' ? T.amberSubtle : T.greenSubtle,
              color: toast.kind === 'error' ? T.rose : toast.kind === 'warn' ? T.amber : T.green, fontWeight: 700, fontSize: '0.85rem',
            }}>{toast.kind === 'error' ? '✗' : toast.kind === 'warn' ? '!' : '✓'}</span>
            <span style={{ color: T.text, fontWeight: 700, fontSize: '0.88rem' }}>{toast.title}</span>
          </div>
          {toast.detail && <div style={{ color: T.muted, fontSize: '0.76rem', paddingLeft: '28px', marginTop: '2px' }}>{toast.detail}</div>}
        </div>
      )}
    </div>
  );
}

// ── Multi-store charts (lightweight inline SVG, no deps) ─────────────────────

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a,b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m-1] + s[m]) / 2;
}

function ChartCard({ title, subtitle, right, children }) {
  return (
    <div style={{ background: T.card, border: SM_BORDER, borderRadius: '12px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <span style={{ color: T.text, fontSize: '0.82rem', fontWeight: 700 }}>{title}</span>
          {subtitle && <span style={{ color: T.muted, fontSize: '0.7rem' }}>{subtitle}</span>}
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

// Compact HTML-based distribution panel. Shows headline stats + dense bars.
// items: [{label, value}], betterDirection: 'low' | 'high' (which direction is better).
// Bars use min..max scale so even tightly-clustered values reveal differentiation.
function DistPanel({ items, target, format, colorFn, betterDirection = 'low', defaultShown = 8 }) {
  const [expanded, setExpanded] = useState(false);
  if (!items.length) return null;
  const values = items.map(i => i.value);
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  // Pad scale so smallest bar isn't 0%
  const span = (maxV - minV) || 1;
  const padded = { lo: minV - span * 0.08, hi: maxV + span * 0.02 };
  const scale = padded.hi - padded.lo;
  const med = median(values);
  const compliant = items.filter(i => betterDirection === 'low' ? i.value <= target : i.value >= target);
  const compliantPct = Math.round((compliant.length / items.length) * 100);
  const compliantColor = compliantPct === 100 ? T.green : compliantPct >= 80 ? T.amber : T.rose;

  // Sort so "needs attention" appears on top: worst-direction first
  const sorted = [...items].sort((a, b) =>
    betterDirection === 'low' ? b.value - a.value : a.value - b.value
  );
  const visible = expanded ? sorted : sorted.slice(0, defaultShown);
  const hidden  = sorted.length - visible.length;

  // Distribution strip (every store as a tick)
  const stripW = 100; // relative units
  const targetX = scale > 0 ? Math.max(0, Math.min(100, ((target - padded.lo) / scale) * stripW)) : 50;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {/* Stat strip */}
      <div style={{ display: 'flex', gap: '14px', alignItems: 'center', fontSize: '0.7rem', color: T.muted, flexWrap: 'wrap' }}>
        <span><span style={{ color: T.dim }}>n=</span><span style={{ color: T.text, fontWeight: 700 }}>{items.length}</span></span>
        <span><span style={{ color: T.dim }}>median</span> <span style={{ color: T.text, fontWeight: 700, fontFamily: 'monospace' }}>{format(med)}</span></span>
        <span><span style={{ color: T.dim }}>range</span> <span style={{ color: T.text, fontWeight: 700, fontFamily: 'monospace' }}>{format(minV)}–{format(maxV)}</span></span>
        <span style={{ marginLeft: 'auto' }}>
          <span style={{ color: T.dim }}>{betterDirection === 'low' ? '≤' : '≥'} target </span>
          <span style={{ color: compliantColor, fontWeight: 700 }}>{compliantPct}%</span>
        </span>
      </div>

      {/* Distribution strip — every store as a tick + target marker */}
      <div style={{ position: 'relative', height: '16px' }}>
        <div style={{ position: 'absolute', left: 0, right: 0, top: '7px', height: '2px', background: T.card2, borderRadius: '2px' }} />
        {/* Target marker */}
        <div style={{ position: 'absolute', left: `${targetX}%`, top: '0', bottom: '0', width: '1px', background: T.amber, opacity: 0.7 }} title={`Target ${format(target)}`} />
        <div style={{ position: 'absolute', left: `${targetX}%`, top: '0', transform: 'translateX(-50%)', color: T.amber, fontSize: '0.6rem', fontWeight: 700, fontFamily: 'monospace' }}>▾</div>
        {/* Ticks per store */}
        {items.map((it, i) => {
          const x = scale > 0 ? ((it.value - padded.lo) / scale) * 100 : 50;
          return (
            <div key={i}
              title={`${it.label}: ${format(it.value)}`}
              style={{
                position: 'absolute', left: `${x}%`, top: '4px',
                transform: 'translateX(-50%)', width: '3px', height: '8px',
                background: colorFn(it.value), borderRadius: '1px', opacity: 0.85, cursor: 'pointer',
              }} />
          );
        })}
      </div>

      {/* Compact bar list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
        {visible.map((it, i) => {
          const pct = scale > 0 ? Math.max(2, ((it.value - padded.lo) / scale) * 100) : 50;
          const color = colorFn(it.value);
          return (
            <div key={i} style={{
              display: 'grid', gridTemplateColumns: '110px 1fr 54px',
              gap: '8px', alignItems: 'center', fontSize: '0.7rem',
            }}>
              <span style={{ color: T.muted, fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={it.label}>
                {it.label}
              </span>
              <div style={{ background: T.card2, height: '10px', borderRadius: '3px', overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: '3px', transition: 'width 0.3s' }} />
              </div>
              <span style={{ color: T.text, fontFamily: 'monospace', textAlign: 'right', fontWeight: 700 }}>
                {format(it.value)}
              </span>
            </div>
          );
        })}
      </div>

      {/* Expand toggle */}
      {hidden > 0 && (
        <button onClick={() => setExpanded(true)} {...HOVER_BTN}
          style={{ background: 'transparent', border: 'none', color: T.muted, fontSize: '0.7rem', cursor: 'pointer', padding: '4px', textAlign: 'center' }}>
          Show all {sorted.length} ↓
        </button>
      )}
      {expanded && sorted.length > defaultShown && (
        <button onClick={() => setExpanded(false)} {...HOVER_BTN}
          style={{ background: 'transparent', border: 'none', color: T.muted, fontSize: '0.7rem', cursor: 'pointer', padding: '4px', textAlign: 'center' }}>
          Collapse ↑
        </button>
      )}
    </div>
  );
}

function MultiStoreCharts({ view }) {
  const stores = view.stores;
  // Color helpers
  const laborColor = (v) => v <= 18 ? T.green : v <= 25 ? T.amber : T.rose;
  const splhColor  = (v) => v >= 70 ? T.green : v >= 45 ? T.amber : T.rose;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '14px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '12px' }}>
        <ChartCard title="Labor %" subtitle="Lower is better. ▾ = 22% target. Worst stores listed first.">
          <DistPanel
            items={stores.map(s => ({ label: s.label, value: s.labor_pct }))}
            target={22}
            format={v => v.toFixed(1) + '%'}
            colorFn={laborColor}
            betterDirection="low"
          />
        </ChartCard>
        <ChartCard title="SPLH" subtitle="Higher is better. ▾ = $70 target. Worst stores listed first.">
          <DistPanel
            items={stores.map(s => ({ label: s.label, value: s.splh }))}
            target={70}
            format={v => '$' + v.toFixed(0)}
            colorFn={splhColor}
            betterDirection="high"
          />
        </ChartCard>
      </div>
    </div>
  );
}

function StoreSummary({ view }) {
  const maxSales = view.stores[0]?.sales || 1;
  return (
    <>
    {view.stores.length > 1 && <MultiStoreCharts view={view} />}
    <SectionCard title="By Store" accent={T.accent} count={view.stores.length}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
        <thead>
          <tr>
            {['Store','Sales','Hours','Cost','SPLH','Labor %','Shifts','Emp'].map((h,i) => (
              <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i>=1 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.stores.map((s, idx) => {
            const rowBg = idx % 2 ? T.surface : 'transparent';
            return (
              <tr key={s.store_key} style={{ background: rowBg }}
                onMouseEnter={e => e.currentTarget.style.background = T.hover}
                onMouseLeave={e => e.currentTarget.style.background = rowBg}
              >
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text }}>
                  <div style={{ fontWeight: 600 }}>{s.label}</div>
                  <div style={{ height:'3px', background: T.card2, borderRadius:'999px', marginTop:'4px', overflow:'hidden' }}>
                    <div style={{ height:'100%', width: `${maxSales ? (s.sales/maxSales)*100 : 0}%`, background:`linear-gradient(90deg, ${T.green}, ${T.accent})` }} />
                  </div>
                </td>
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <span style={{ color: T.text, fontWeight: 700 }}>${s.sales.toFixed(0)}</span>
                </td>
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text, textAlign:'right', fontWeight: 600 }}>{s.hours.toFixed(1)}</td>
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <span style={{ color: T.green, fontWeight: 700 }}>${s.cost.toFixed(0)}</span>
                </td>
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone={splhTone(s.splh)} mono>${s.splh.toFixed(0)}</Pill>
                </td>
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone={laborPctTone(s.labor_pct)} mono>{s.labor_pct.toFixed(1)}%</Pill>
                </td>
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone="warning" mono>{s.shifts}</Pill>
                </td>
                <td style={{ padding:'6px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone="info" mono>{s.employees}</Pill>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </SectionCard>
    </>
  );
}

function ByEmployee({ view }) {
  const [search, setSearch] = useState('');
  const filtered = view.employees.filter(e => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (e.name||'').toLowerCase().includes(q) || (e.employee_no||'').includes(q) || (e.store_label||'').toLowerCase().includes(q);
  });
  return (
    <SectionCard
      title="By Employee" accent={T.soft} count={filtered.length}
      right={
        <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search name / no / store…"
          style={{ background: SM_INPUT_BG, border: SM_BORDER, borderRadius:'7px', color: T.text, padding:'5px 10px', fontSize:'0.78rem', minWidth: '220px' }} />
      }
    >
      <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
          <thead>
            <tr>
              {['Store','Emp No','Name','Hours','Cost','Shifts'].map((h,i) => (
                <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i>=3 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((e, idx) => {
              const rowBg = idx % 2 ? T.surface : 'transparent';
              return (
                <tr key={`${e.store_key}|${e.employee_id}`} style={{ background: rowBg }}
                  onMouseEnter={ev => ev.currentTarget.style.background = T.hover}
                  onMouseLeave={ev => ev.currentTarget.style.background = rowBg}
                >
                  <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}` }}>
                    <Pill tone="muted">{e.store_label}</Pill>
                  </td>
                  <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.dim, fontFamily: 'monospace' }}>{e.employee_no}</td>
                  <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text, fontWeight: 600 }}>{e.name}</td>
                  <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text, textAlign:'right' }}>{e.hours.toFixed(2)}</td>
                  <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                    <span style={{ color: T.green, fontWeight: 700 }}>${e.cost.toFixed(2)}</span>
                  </td>
                  <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                    <Pill tone="warning" mono>{e.shifts}</Pill>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
}

function ByDay({ view }) {
  const max = Math.max(...view.days.map(d => d.hours), 1);
  const dowTones = { Sun: 'danger', Sat: 'warning', Mon: 'accent', Tue: 'accent', Wed: 'accent', Thu: 'accent', Fri: 'success' };
  return (
    <SectionCard title="By Day" accent={T.amber} count={view.days.length}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
        <thead>
          <tr>
            {['Date','DoW','Hours','Cost','Shifts','Sales','$/Lab Hr'].map((h,i) => (
              <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i>=2 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.days.map((d, idx) => {
            const dow = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][isoToDate(d.date).getDay()];
            const salesPerHr = d.hours > 0 ? (d.sales / d.hours) : 0;
            const sphTone = salesPerHr >= 50 ? 'success' : salesPerHr >= 25 ? 'warning' : salesPerHr > 0 ? 'danger' : 'muted';
            const rowBg = idx % 2 ? T.surface : 'transparent';
            return (
              <tr key={d.date} style={{ background: rowBg }}
                onMouseEnter={e => e.currentTarget.style.background = T.hover}
                onMouseLeave={e => e.currentTarget.style.background = rowBg}
              >
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text }}>
                  <div style={{ fontWeight: 600, fontFamily: 'monospace' }}>{d.date}</div>
                  <div style={{ height:'3px', background: T.card2, borderRadius:'999px', marginTop:'4px', overflow:'hidden' }}>
                    <div style={{ height:'100%', width: `${(d.hours/max)*100}%`, background:`linear-gradient(90deg, ${T.accent}, ${T.soft})` }} />
                  </div>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}` }}>
                  <Pill tone={dowTones[dow] || 'muted'}>{dow}</Pill>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text, textAlign:'right', fontWeight: 600 }}>{d.hours.toFixed(1)}</td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <span style={{ color: T.green, fontWeight: 700 }}>${d.cost.toFixed(2)}</span>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone="warning" mono>{d.shifts}</Pill>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text, textAlign:'right' }}>${d.sales.toFixed(2)}</td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone={sphTone} mono>${salesPerHr.toFixed(2)}</Pill>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </SectionCard>
  );
}

function ByPosition({ view }) {
  const max = view.positions[0]?.hours || 1;
  return (
    <SectionCard title="By Position" accent={T.green} count={view.positions.length}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
        <thead>
          <tr>
            {['Position','Dept','Hours','Cost','SPLH','Labor %','Shifts','% of hrs'].map((h,i) => (
              <th key={i} style={{ position:'sticky', top:0, background: T.card2, padding:'7px 10px', textAlign: i>=2 ? 'right' : 'left', borderBottom: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 700, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.positions.map((p, idx) => {
            const pct = view.totals.hours > 0 ? (p.hours/view.totals.hours)*100 : 0;
            const rowBg = idx % 2 ? T.surface : 'transparent';
            return (
              <tr key={p.id} style={{ background: rowBg }}
                onMouseEnter={e => e.currentTarget.style.background = T.hover}
                onMouseLeave={e => e.currentTarget.style.background = rowBg}
              >
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text }}>
                  <div style={{ display:'flex', alignItems:'center', gap:'8px' }}>
                    <span style={{ width:'12px', height:'12px', borderRadius:'4px', background: p.color || T.dim, border: `0.5px solid ${T.border}`, boxShadow: `0 0 0 2px ${p.color ? p.color + '20' : 'transparent'}` }} />
                    <span style={{ fontWeight: 600 }}>{p.name}</span>
                  </div>
                  <div style={{ height:'4px', background: T.card2, borderRadius:'999px', marginTop:'4px', overflow:'hidden' }}>
                    <div style={{ height:'100%', width: `${max ? (p.hours/max)*100 : 0}%`, background: p.color || T.accent }} />
                  </div>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}` }}>
                  <Pill tone="muted">{p.dep_name || `#${p.depId}`}</Pill>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.text, textAlign:'right', fontWeight: 600 }}>{p.hours.toFixed(1)}</td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <span style={{ color: T.green, fontWeight: 700 }}>${p.cost.toFixed(0)}</span>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone={splhTone(p.splh)} mono>${p.splh.toFixed(0)}</Pill>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone={laborPctTone(p.labor_pct)} mono>{p.labor_pct.toFixed(1)}%</Pill>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, textAlign:'right' }}>
                  <Pill tone="warning" mono>{p.shifts}</Pill>
                </td>
                <td style={{ padding:'5px 10px', borderBottom:`0.5px solid ${T.border}`, color: T.muted, textAlign:'right' }}>{pct.toFixed(1)}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </SectionCard>
  );
}

function SectionCard({ title, accent, count, right, children }) {
  return (
    <div style={{
      background: T.card, border: SM_BORDER, borderRadius: '12px', overflow: 'hidden',
      boxShadow: '0 1px 0 rgba(255,255,255,0.02) inset',
    }}>
      <div style={{
        padding: '10px 14px', borderBottom: SM_BORDER,
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px',
        background: `linear-gradient(180deg, ${accent}10 0%, transparent 100%)`,
        borderLeft: `3px solid ${accent || T.accent}`,
      }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
          <span style={{ color: T.text, fontWeight: 700, fontSize: '0.9rem' }}>{title}</span>
          {count != null && <Pill tone="muted">{count}</Pill>}
        </div>
        {right}
      </div>
      <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
        {children}
      </div>
    </div>
  );
}

function StatCard({ label, value, sub, tone = 'neutral', icon }) {
  const tones = {
    neutral: { bar: T.dim,    accent: T.text,  glow: 'transparent' },
    accent:  { bar: T.accent, accent: T.accent, glow: T.glow },
    success: { bar: T.green,  accent: T.green, glow: T.greenSubtle },
    warning: { bar: T.amber,  accent: T.amber, glow: T.amberSubtle },
    info:    { bar: T.soft,   accent: T.soft,  glow: T.hover },
  };
  const t = tones[tone] || tones.neutral;
  return (
    <div style={{
      background: T.card, border: SM_BORDER, borderRadius: '10px',
      padding: '11px 14px', position: 'relative', overflow: 'hidden',
      transition: 'transform 0.15s, border-color 0.15s',
    }}
      onMouseEnter={e => { e.currentTarget.style.borderColor = T.borderHi; }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = ''; }}
    >
      <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '3px', background: t.bar }} />
      <div style={{ position: 'absolute', right: '-30px', top: '-30px', width: '90px', height: '90px', borderRadius: '50%', background: t.glow, pointerEvents: 'none' }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', position: 'relative' }}>
        <span style={{ color: T.muted, fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.07em', fontWeight: 700 }}>{label}</span>
        {icon && <span style={{ color: t.accent, fontSize: '0.85rem' }}>{icon}</span>}
      </div>
      <div style={{ color: t.accent, fontWeight: 700, fontSize: '1.55rem', marginTop: '4px', lineHeight: 1.1, position: 'relative' }}>{value}</div>
      {sub && <div style={{ color: T.muted, fontSize: '0.72rem', marginTop: '2px', position: 'relative' }}>{sub}</div>}
    </div>
  );
}

function Pill({ children, tone = 'neutral', mono = false }) {
  const palette = ({
    neutral: { bg: T.card2, fg: T.text, br: T.border },
    accent:  { bg: T.glow,  fg: T.accent, br: T.accent },
    info:    { bg: T.hover, fg: T.soft,   br: T.soft   },
    success: { bg: T.greenSubtle, fg: T.green, br: T.green },
    warning: { bg: T.amberSubtle, fg: T.amber, br: T.amber },
    danger:  { bg: T.roseSubtle, fg: T.rose,  br: T.rose  },
    muted:   { bg: T.card2, fg: T.muted, br: T.border },
  })[tone] || { bg: T.card2, fg: T.text, br: T.border };
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      padding: '2px 8px', borderRadius: '999px', fontSize: '0.72rem',
      fontWeight: 600, fontFamily: mono ? 'monospace' : 'inherit',
      background: palette.bg, color: palette.fg,
      border: `0.5px solid ${palette.br}`,
      whiteSpace: 'nowrap',
    }}>{children}</span>
  );
}

function rowsToCsv(headers, rows) {
  return [headers.map(csvEscape).join(','), ...rows.map(r => r.map(csvEscape).join(','))].join('\n');
}
function downloadXlsx(headers, rows, name, sheet) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  XLSX.utils.book_append_sheet(wb, ws, sheet || 'Sheet1');
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  downloadBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
}

function ExportMenu({ label, disabled, onCsv, onXlsx, tone }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div ref={ref} style={{ position: 'relative', opacity: disabled ? 0.5 : 1 }}>
      <button onClick={() => !disabled && setOpen(o => !o)} disabled={disabled} {...HOVER_BTN}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: '6px',
          background: T.card2, border: SM_BORDER, borderRadius: '7px',
          padding: '4px 10px', fontSize: '0.74rem', fontWeight: 600,
          color: tone || T.text, cursor: disabled ? 'default' : 'pointer',
        }}>
        <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: tone || T.muted }} />
        {label}
        <span style={{ color: T.muted, fontSize: '0.65rem' }}>{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 200,
          background: T.surface, border: `0.5px solid ${T.borderHi}`, borderRadius: '8px',
          minWidth: '110px', boxShadow: '0 6px 22px rgba(0,0,0,0.6)', padding: '4px',
        }}>
          <button onClick={() => { onCsv(); setOpen(false); }} {...HOVER_BTN}
            style={{ display: 'block', width: '100%', background: 'transparent', border: 'none', color: T.text,
              padding: '6px 10px', fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer', textAlign: 'left', borderRadius: '4px' }}>
            CSV
          </button>
          <button onClick={() => { onXlsx(); setOpen(false); }} {...HOVER_BTN}
            style={{ display: 'block', width: '100%', background: 'transparent', border: 'none', color: T.text,
              padding: '6px 10px', fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer', textAlign: 'left', borderRadius: '4px' }}>
            XLSX
          </button>
        </div>
      )}
    </div>
  );
}

// ── Insights ────────────────────────────────────────────────────────────────

const DOW_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

function Insights({ view, sdMon, edSun, showToast, log, payloads }) {
  // Adjustable thresholds (persisted)
  const [splhTarget, setSplhTarget] = useState(() => Number(localStorage.getItem('sched.thr.splh')) || 50);
  const [laborPctMax, setLaborPctMax] = useState(() => Number(localStorage.getItem('sched.thr.labor_pct')) || 25);
  const [driverDpHrMin, setDriverDpHrMin] = useState(() => Number(localStorage.getItem('sched.thr.driver')) || 1.5);
  useEffect(() => { localStorage.setItem('sched.thr.splh', String(splhTarget)); }, [splhTarget]);
  useEffect(() => { localStorage.setItem('sched.thr.labor_pct', String(laborPctMax)); }, [laborPctMax]);
  useEffect(() => { localStorage.setItem('sched.thr.driver', String(driverDpHrMin)); }, [driverDpHrMin]);

  // Deep dive: per-day orders for delivery $
  const [deepData, setDeepData] = useState(null); // { [store_key]: { label, days: {...}, by_type: {...} } }
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepProgress, setDeepProgress] = useState({ completed: 0, total: 0, last: '' });

  useEffect(() => {
    if (!deepLoading) return;
    const un = listen('orders-summary-progress', ev => {
      const p = ev.payload || {};
      setDeepProgress({ completed: p.completed, total: p.total, last: `${p.label}: ${p.message}` });
    });
    return () => { un.then(fn => fn && fn()); };
  }, [deepLoading]);

  const runDeepDive = async () => {
    if (deepLoading || !view) return;
    const stores = view.stores.map(s => ({ store_key: s.store_key, label: s.label }));
    if (!stores.length) return;
    setDeepLoading(true); setDeepProgress({ completed: 0, total: 0, last: '' });
    log.current?.(`Deep dive: pulling orders for ${stores.length} store(s)…`);
    try {
      const r = await invoke('pos_bulk_orders_summary', { stores, sdIso: sdMon, edIso: edSun });
      setDeepData(r);
      showToast('success', 'Deep dive complete', `${Object.keys(r).length} store(s)`);
    } catch (e) {
      showToast('error', 'Deep dive failed', String(e));
      log.current?.(`Deep dive failed: ${e}`, 'error');
    } finally { setDeepLoading(false); }
  };

  // Compute insights per store
  const storeInsights = useMemo(() => {
    if (!view) return [];
    return view.stores.map(s => {
      const issues = [];

      // 1. Bad SPLH days
      const badDays = (s.day_metrics || []).filter(d => d.sales > 0 && d.splh < splhTarget);
      if (badDays.length > 0) {
        const totalShortfall = badDays.reduce((acc, d) => acc + ((splhTarget - d.splh) * d.hours), 0);
        const worst = badDays.slice().sort((a,b) => a.splh - b.splh)[0];
        issues.push({
          severity: badDays.length >= 3 ? 'critical' : 'warning',
          title: `${badDays.length} day(s) below SPLH target ($${splhTarget})`,
          detail: `Worst: ${worst.date} at $${worst.splh.toFixed(0)} ($${(splhTarget - worst.splh).toFixed(0)} short). Estimated opportunity: $${totalShortfall.toFixed(0)} of unallocated sales coverage.`,
          days: badDays.map(d => ({ date: d.date, splh: d.splh, hours: d.hours, sales: d.sales })),
          impact: totalShortfall,
          kind: 'splh',
        });
      }

      // 2. High labor % days
      const highLaborDays = (s.day_metrics || []).filter(d => d.sales > 0 && d.labor_pct > laborPctMax);
      if (highLaborDays.length > 0) {
        const worst = highLaborDays.slice().sort((a,b) => b.labor_pct - a.labor_pct)[0];
        const overspend = highLaborDays.reduce((acc, d) => {
          const targetCost = (laborPctMax / 100) * d.sales;
          return acc + Math.max(0, d.cost - targetCost);
        }, 0);
        issues.push({
          severity: highLaborDays.length >= 3 ? 'critical' : 'warning',
          title: `${highLaborDays.length} day(s) over Labor % cap (${laborPctMax}%)`,
          detail: `Worst: ${worst.date} at ${worst.labor_pct.toFixed(1)}%. Total overspend vs target: $${overspend.toFixed(0)}.`,
          days: highLaborDays.map(d => ({ date: d.date, labor_pct: d.labor_pct, cost: d.cost, sales: d.sales })),
          impact: overspend,
          kind: 'labor_pct',
        });
      }

      // 3. Driver inefficiency
      if (s.driver_hours > 0) {
        const dpHr = s.deliveries_per_driver_hr;
        // Delivery $ from deep dive (if available)
        const dStore = deepData && deepData[s.store_key];
        const deliverySales = dStore?.by_type?.Delivery?.total || 0;
        const deliveryCount = dStore?.by_type?.Delivery?.count || s.del_count;
        if (dpHr < driverDpHrMin) {
          const detail = deliverySales > 0
            ? `${dpHr.toFixed(2)} deliveries/driver-hr (target ${driverDpHrMin.toFixed(1)}). Delivery sales $${deliverySales.toFixed(0)} vs driver cost $${s.driver_cost.toFixed(0)} = ${((s.driver_cost / Math.max(1, deliverySales)) * 100).toFixed(1)}% labor of delivery $. ${deliveryCount} deliveries · ${s.driver_hours.toFixed(1)} driver hrs.`
            : `${dpHr.toFixed(2)} deliveries/driver-hr (target ${driverDpHrMin.toFixed(1)}). Driver cost $${s.driver_cost.toFixed(0)} for ${s.del_count} deliveries · ${s.driver_hours.toFixed(1)} driver hrs. Run Deep Dive for delivery $.`;
          issues.push({
            severity: dpHr < driverDpHrMin * 0.6 ? 'critical' : 'warning',
            title: 'Drivers underutilized',
            detail,
            impact: s.driver_cost * 0.3, // rough — assume 30% reducible
            kind: 'driver',
          });
        } else if (deliverySales > 0 && s.driver_cost / deliverySales > 0.25) {
          // High driver labor % of delivery $
          issues.push({
            severity: 'warning',
            title: 'Delivery labor % too high',
            detail: `Driver cost $${s.driver_cost.toFixed(0)} is ${((s.driver_cost / deliverySales) * 100).toFixed(1)}% of $${deliverySales.toFixed(0)} delivery sales. Consider rebalancing dispatch.`,
            impact: s.driver_cost - (0.20 * deliverySales),
            kind: 'driver_pct',
          });
        }
      }

      // 4. Position outlier — any position consuming >40% of store labor
      for (const p of (s.position_metrics || [])) {
        if (s.cost === 0) continue;
        const pctOfStoreLabor = (p.cost / s.cost) * 100;
        if (p.cost > 0 && pctOfStoreLabor > 40) {
          issues.push({
            severity: 'info',
            title: `${p.name} concentrates ${pctOfStoreLabor.toFixed(0)}% of labor`,
            detail: `${p.hours.toFixed(1)} hrs · $${p.cost.toFixed(0)}. Verify staffing mix is intentional.`,
            kind: 'position_share',
          });
        }
      }

      // 5. DoW pattern — DoW with SPLH > 30% below store avg
      if (s.dow_metrics && s.splh > 0) {
        const storeAvg = s.splh;
        for (const d of s.dow_metrics) {
          if (d.hours === 0 || d.sales === 0) continue;
          const drop = ((storeAvg - d.splh) / storeAvg) * 100;
          if (drop > 30) {
            issues.push({
              severity: 'info',
              title: `${DOW_NAMES[d.dow]}: weak SPLH`,
              detail: `${d.splh.toFixed(0)} avg (${drop.toFixed(0)}% below store avg ${storeAvg.toFixed(0)}). Across ${d.days} day(s) of data.`,
              kind: 'dow',
            });
          }
        }
      }

      // Severity score for sorting
      const sevScore = issues.reduce((acc, i) => acc + (i.severity === 'critical' ? 10 : i.severity === 'warning' ? 5 : 1), 0);
      return { ...s, issues, sevScore };
    }).sort((a,b) => b.sevScore - a.sevScore);
  }, [view, splhTarget, laborPctMax, driverDpHrMin, deepData]);

  const flaggedCount = storeInsights.filter(s => s.issues.length > 0).length;
  const totalOpp = storeInsights.reduce((acc, s) => acc + s.issues.reduce((a,i) => a + (i.impact || 0), 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>

      {/* Threshold sliders */}
      <div style={{ background: T.card, border: SM_BORDER, borderRadius: '12px', padding: '14px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
        <ThresholdSlider label="$ / Labor Hr (target ≥)" value={splhTarget} setValue={setSplhTarget} min={20} max={150} step={5} unit="$" tone="accent" />
        <ThresholdSlider label="Labor % of Sales (target ≤)" value={laborPctMax} setValue={setLaborPctMax} min={10} max={40} step={1} unit="%" tone="warning" />
        <ThresholdSlider label="Deliveries / Driver Hr (target ≥)" value={driverDpHrMin} setValue={setDriverDpHrMin} min={0.5} max={4} step={0.1} unit="" tone="info" />
      </div>

      {/* Header strip */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <Pill tone={flaggedCount > 0 ? 'danger' : 'success'}>{flaggedCount} / {storeInsights.length} stores flagged</Pill>
        {totalOpp > 0 && <Pill tone="warning">~${totalOpp.toFixed(0)} potential opportunity</Pill>}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px', alignItems: 'center' }}>
          {deepData && <Pill tone="success">Order data loaded</Pill>}
          <button onClick={runDeepDive} disabled={deepLoading} {...HOVER_BTN}
            style={{ ...SM_BTN, background: T.glow, color: T.accent, border: `0.5px solid ${T.accent}` }}>
            {deepLoading ? 'Pulling orders…' : (deepData ? 'Refresh Deep Dive' : 'Deep Dive (pull orders for delivery $)')}
          </button>
        </div>
      </div>

      {deepLoading && deepProgress.total > 0 && (
        <div style={{ background: T.card, border: SM_BORDER, borderRadius: '8px', padding: '10px 12px' }}>
          <div style={{ fontSize: '0.78rem', color: T.muted, display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
            <span>Fetching orders per store-day</span>
            <span>{deepProgress.completed}/{deepProgress.total} ({Math.round((deepProgress.completed/deepProgress.total)*100)}%)</span>
          </div>
          <div style={{ height: '6px', background: T.card2, borderRadius: '999px', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${(deepProgress.completed/deepProgress.total)*100}%`, background: `linear-gradient(90deg, ${T.accent}, ${T.soft})`, transition: 'width 0.3s' }} />
          </div>
          <div style={{ fontSize: '0.72rem', color: T.dim, marginTop: '4px' }}>{deepProgress.last}</div>
        </div>
      )}

      {/* Per-store cards */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {storeInsights.map(s => <StoreInsightCard key={s.store_key} store={s} deepData={deepData} />)}
        {storeInsights.length === 0 && (
          <div style={{ color: T.muted, fontSize: '0.85rem', padding: '20px', textAlign: 'center' }}>No data loaded.</div>
        )}
      </div>
    </div>
  );
}

function ThresholdSlider({ label, value, setValue, min, max, step, unit, tone }) {
  const palette = { accent: T.accent, warning: T.amber, info: T.soft, success: T.green, danger: T.rose };
  const c = palette[tone] || T.accent;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span style={{ color: T.muted, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700 }}>{label}</span>
        <span style={{ color: c, fontSize: '1.05rem', fontWeight: 700, fontFamily: 'monospace' }}>{unit === '$' ? '$' : ''}{value}{unit === '%' ? '%' : ''}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={e => setValue(Number(e.target.value))}
        style={{ width: '100%', accentColor: c }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: T.dim }}>
        <span>{unit === '$' ? '$' : ''}{min}{unit === '%' ? '%' : ''}</span>
        <span>{unit === '$' ? '$' : ''}{max}{unit === '%' ? '%' : ''}</span>
      </div>
    </div>
  );
}

function StoreInsightCard({ store, deepData }) {
  const [open, setOpen] = useState(false);
  const sevColor = store.issues.some(i => i.severity === 'critical') ? T.rose
                 : store.issues.some(i => i.severity === 'warning') ? T.amber
                 : store.issues.length > 0 ? T.soft : T.green;
  const sevLabel = store.issues.length === 0 ? 'OK' : `${store.issues.length} issue${store.issues.length === 1 ? '' : 's'}`;

  const dStore = deepData && deepData[store.store_key];
  const deliverySales = dStore?.by_type?.Delivery?.total || 0;
  const deliveryCount = dStore?.by_type?.Delivery?.count || 0;

  return (
    <div style={{
      background: T.card, border: `1px solid ${store.issues.length > 0 ? T.border : T.border}`, borderRadius: '12px', overflow: 'hidden',
      borderLeft: `4px solid ${sevColor}`,
    }}>
      <div onClick={() => setOpen(o => !o)}
        style={{
          padding: '12px 14px', cursor: 'pointer',
          display: 'grid', gridTemplateColumns: '1fr auto auto auto auto auto auto', alignItems: 'center', gap: '12px',
        }}
      >
        <div>
          <div style={{ color: T.text, fontWeight: 700, fontSize: '0.92rem' }}>{store.label}</div>
          <div style={{ color: T.muted, fontSize: '0.72rem' }}>
            {store.hours.toFixed(0)}h · ${store.cost.toFixed(0)} cost · ${store.sales.toFixed(0)} sales · {store.del_count} del{store.driver_hours > 0 ? ` (${store.deliveries_per_driver_hr.toFixed(1)}/dr-hr)` : ''}
          </div>
        </div>
        <Pill tone={splhTone(store.splh)} mono>${store.splh.toFixed(0)} SPLH</Pill>
        <Pill tone={laborPctTone(store.labor_pct)} mono>{store.labor_pct.toFixed(1)}% Lab</Pill>
        {deliverySales > 0 && (
          <Pill tone="info" mono>${deliverySales.toFixed(0)} del-$</Pill>
        )}
        <Pill tone={store.issues.some(i => i.severity === 'critical') ? 'danger' : store.issues.some(i => i.severity === 'warning') ? 'warning' : store.issues.length > 0 ? 'info' : 'success'}>{sevLabel}</Pill>
        <span style={{ color: T.muted, fontSize: '0.75rem' }}>{open ? '▾' : '▸'}</span>
      </div>

      {open && (
        <div style={{ borderTop: SM_BORDER, background: T.surface, padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>

          {store.issues.length === 0 && (
            <div style={{ color: T.green, fontSize: '0.82rem' }}>No issues flagged against current thresholds.</div>
          )}

          {store.issues.map((iss, i) => (
            <div key={i} style={{
              background: T.card, border: `0.5px solid ${T.border}`, borderRadius: '8px', padding: '10px 12px',
              borderLeft: `3px solid ${iss.severity === 'critical' ? T.rose : iss.severity === 'warning' ? T.amber : T.soft}`,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                <span style={{ color: T.text, fontWeight: 700, fontSize: '0.84rem' }}>{iss.title}</span>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'baseline' }}>
                  {iss.impact > 0 && <Pill tone="warning" mono>~${iss.impact.toFixed(0)}</Pill>}
                  <Pill tone={iss.severity === 'critical' ? 'danger' : iss.severity === 'warning' ? 'warning' : 'info'}>{iss.severity}</Pill>
                </div>
              </div>
              <div style={{ color: T.muted, fontSize: '0.78rem', marginTop: '4px', lineHeight: 1.45 }}>{iss.detail}</div>
              {iss.days && iss.days.length > 0 && (
                <div style={{ display: 'flex', gap: '4px', marginTop: '6px', flexWrap: 'wrap' }}>
                  {iss.days.slice(0, 14).map((d, j) => (
                    <Pill key={j} tone={iss.kind === 'splh' ? 'danger' : 'warning'} mono>
                      {d.date} · {iss.kind === 'splh' ? `$${d.splh.toFixed(0)}` : `${d.labor_pct.toFixed(0)}%`}
                    </Pill>
                  ))}
                </div>
              )}
            </div>
          ))}

          {/* Order type breakdown when deep data available */}
          {dStore?.by_type && Object.keys(dStore.by_type).length > 0 && (
            <div style={{ background: T.card, border: `0.5px solid ${T.border}`, borderRadius: '8px', padding: '10px 12px' }}>
              <div style={{ color: T.muted, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700, marginBottom: '8px' }}>Sales by Order Type</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                <thead>
                  <tr>
                    {['Type','Count','Total','Avg','% of $'].map((h,i) => (
                      <th key={i} style={{ textAlign: i >= 1 ? 'right' : 'left', padding: '4px 8px', color: T.muted, fontWeight: 600, borderBottom: `0.5px solid ${T.border}` }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(dStore.by_type)
                    .map(([t, v]) => ({ t, count: v.count || 0, total: Number(v.total) || 0 }))
                    .sort((a,b) => b.total - a.total)
                    .map(({ t, count, total }) => {
                      const storeOrderTotal = Object.values(dStore.by_type).reduce((acc, v) => acc + (Number(v.total) || 0), 0);
                      const pct = storeOrderTotal > 0 ? (total / storeOrderTotal) * 100 : 0;
                      return (
                        <tr key={t}>
                          <td style={{ padding: '4px 8px', color: T.text }}>{t}</td>
                          <td style={{ padding: '4px 8px', color: T.muted, textAlign: 'right' }}>{count}</td>
                          <td style={{ padding: '4px 8px', color: T.green, textAlign: 'right', fontWeight: 700 }}>${total.toFixed(0)}</td>
                          <td style={{ padding: '4px 8px', color: T.muted, textAlign: 'right' }}>${count > 0 ? (total / count).toFixed(2) : '0.00'}</td>
                          <td style={{ padding: '4px 8px', color: T.muted, textAlign: 'right' }}>{pct.toFixed(1)}%</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}

          {!dStore && (
            <div style={{ color: T.dim, fontSize: '0.75rem', fontStyle: 'italic' }}>
              Run Deep Dive to load actual delivery $ from order data.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
