import React from 'react';
import { T } from '../constants/theme';

export function Card({ children, style = {} }) {
  const baseStyle = {
    background:    T.card,
    borderRadius:  '16px',
    padding:       '16px 18px',
    border:        `0.5px solid ${T.border}`,
    boxShadow:     `0 12px 30px rgba(8,14,24,0.7)`,
    display:       'flex',
    flexDirection: 'column',
    gap:           '14px',
    boxSizing:     'border-box',
    height:        '100%',
    overflow:      'visible',
    width:         '100%',
    maxWidth:      '100%',
  };
  return <div style={{ ...baseStyle, ...style }}>{children}</div>;
}

export function CardHeader({ title, subtitle, right }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
      <div>
        <label style={{ display: 'block', fontSize: '0.9rem', fontWeight: 600, color: T.text, marginBottom: '2px' }}>
          {title}
        </label>
        {subtitle && <span style={{ fontSize: '0.75rem', color: T.muted }}>{subtitle}</span>}
      </div>
      {right && <div>{right}</div>}
    </div>
  );
}
