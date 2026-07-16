export function minToTimeStr(m) {
  if (m == null || m === '') return '--:--';
  const h = Math.floor(m / 60) % 24;
  const min = m % 60;
  const period = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(min).padStart(2, '0')} ${period}`;
}

export function minToInput(m) {
  if (m == null || m === '') return '00:00';
  const h = Math.floor(m / 60) % 24;
  const min = m % 60;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function inputToMin(t) {
  if (!t) return 0;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

export const THIRTY_MIN_OPTS = (() => {
  const opts = [];
  for (let m = 0; m < 1440; m += 30) {
    const h = Math.floor(m / 60), mn = m % 60;
    const ap = h < 12 ? 'AM' : 'PM';
    const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
    opts.push({ value: m, label: `${h12}:${String(mn).padStart(2,'0')} ${ap}` });
  }
  return opts;
})();

export function parseTimeInput(str) {
  str = (str || '').trim();
  let m = str.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
  if (m) {
    let h = parseInt(m[1]), mn = parseInt(m[2]);
    const ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h !== 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && mn >= 0 && mn <= 59) return h * 60 + mn;
  }
  m = str.match(/^(\d{3,4})$/);
  if (m) {
    const s = m[1].padStart(4, '0');
    const h = parseInt(s.slice(0,2)), mn = parseInt(s.slice(2));
    if (h >= 0 && h <= 23 && mn >= 0 && mn <= 59) return h * 60 + mn;
  }
  return null;
}

export function minutesToLabel(total) {
  const h = Math.floor((total || 0) / 60) % 24, mn = (total || 0) % 60;
  const ap = h < 12 ? 'AM' : 'PM', h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${String(mn).padStart(2,'0')} ${ap}`;
}
