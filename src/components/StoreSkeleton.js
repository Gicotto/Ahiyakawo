import React from 'react';
import { SM_BORDER } from '../constants/storeManagerStyles';
import { T } from '../constants/theme';

if (!document.getElementById('skel-style')) {
  const s = document.createElement('style');
  s.id = 'skel-style';
  s.textContent = '@keyframes skeleton-pulse { 0%,100%{opacity:.4} 50%{opacity:.9} }';
  document.head.appendChild(s);
}

const SKEL = { background: T.hover, borderRadius: '6px', animation: 'skeleton-pulse 1.4s ease-in-out infinite' };

export function SkeletonRow({ w = '100%', h = 14, mb = 8 }) {
  return <div style={{ ...SKEL, width: w, height: h, marginBottom: mb }} />;
}

export function StoreSkeleton({ tab }) {
  if (tab === 'hours') return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {[...Array(7)].map((_, i) => (
        <div key={i} style={{ background: T.card2, border: SM_BORDER, borderRadius: '10px', padding: '14px', display: 'flex', gap: '16px', alignItems: 'center' }}>
          <SkeletonRow w={80} h={12} mb={0} />
          <SkeletonRow w={60} h={28} mb={0} />
          <SkeletonRow w={60} h={28} mb={0} />
          <SkeletonRow w={60} h={28} mb={0} />
          <SkeletonRow w={60} h={28} mb={0} />
        </div>
      ))}
    </div>
  );
  if (tab === 'holiday') return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {[...Array(3)].map((_, i) => (
        <div key={i} style={{ background: T.card2, border: SM_BORDER, borderRadius: '10px', padding: '14px' }}>
          <SkeletonRow w="60%" h={13} />
          <SkeletonRow w="80%" h={13} />
        </div>
      ))}
    </div>
  );
  if (tab === 'items') return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <SkeletonRow w="40%" h={13} />
      {[...Array(5)].map((_, i) => (
        <div key={i} style={{ background: T.card2, border: SM_BORDER, borderRadius: '8px', padding: '10px', display: 'flex', gap: '12px', alignItems: 'center' }}>
          <SkeletonRow w={140} h={12} mb={0} />
          <SkeletonRow w={50} h={20} mb={0} />
          <SkeletonRow w={50} h={20} mb={0} />
        </div>
      ))}
    </div>
  );
  // avail (default)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {[...Array(2)].map((_, i) => (
        <div key={i} style={{ background: T.card2, border: SM_BORDER, borderRadius: '12px', padding: '16px 20px' }}>
          <SkeletonRow w="30%" h={12} />
          {[...Array(3)].map((_, j) => (
            <div key={j} style={{ display: 'flex', gap: '16px', marginBottom: '12px', alignItems: 'center' }}>
              <SkeletonRow w={120} h={12} mb={0} />
              <SkeletonRow w={80} h={20} mb={0} />
              <SkeletonRow w={100} h={20} mb={0} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
