/**
 * Theme token exports.
 *
 * T  — CSS var references. Use in inline styles wherever possible.
 *      Works for: color, background, border, box-shadow, etc.
 *
 * HEX — Raw hex values. Use only where CSS vars don't work:
 *        xterm.js themes, canvas drawing, rgba() alpha expressions, etc.
 */

export const T = {
  // Backgrounds
  bg:          'var(--bg)',
  surface:     'var(--surface)',
  card:        'var(--card)',
  card2:       'var(--card2)',

  // Accent
  accent:      'var(--accent)',
  soft:        'var(--soft)',
  glow:        'var(--glow)',

  // Text
  text:        'var(--text)',
  muted:       'var(--muted)',
  dim:         'var(--dim)',
  navyHi:      'var(--navy-hi)',

  // Status
  green:       'var(--green)',
  amber:       'var(--amber)',
  rose:        'var(--rose)',

  // Borders
  border:      'var(--border)',
  borderMed:   'var(--border-med)',
  borderHi:    'var(--border-hi)',

  // Status subtle (badge/alert backgrounds)
  roseSubtle:  'var(--rose-subtle)',
  roseBorder:  'var(--rose-border)',
  greenSubtle: 'var(--green-subtle)',
  amberSubtle: 'var(--amber-subtle)',
  dimSubtle:   'var(--dim-subtle)',

  // Hover / interactive backgrounds
  hover:       'var(--hover)',
  hoverMed:    'var(--hover-med)',
};

export const HEX = {
  bg:      '#080E18',
  surface: '#0F1826',
  card:    '#162035',
  card2:   '#1C2A42',
  accent:  '#00C4B4',
  soft:    '#4DD9CC',
  text:    '#D6EEF0',
  muted:   '#5A7A8A',
  dim:     '#2A3D50',
  navyHi:  '#A8C4D4',
  green:   '#3DCF8E',
  amber:   '#E8A838',
  rose:    '#E05C6A',
};
