import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { T } from '../constants/theme';

/**
 * Modal shown when Cloud Oms (MOMS) credentials are not yet stored in the
 * OS keyring. The user enters their email and password once; subsequent
 * launches will silently read from the keyring.
 */
export function CloudOmsLoginModal({ onSaved, onCancel }) {
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (!onCancel) return;
    const handler = (e) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onCancel]);

  async function handleSave(e) {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError('Both email and password are required.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const r = await invoke('pos_save_moms_credentials', {
        username: username.trim(),
        password: password.trim(),
      });
      if (r.success) {
        onSaved(username.trim());
      } else {
        setError(r.message || 'Failed to save credentials.');
      }
    } catch (err) {
      setError(String(err));
    }
    setSaving(false);
  }

  const inputStyle = {
    width: '100%',
    background: T.card2,
    border: `1px solid ${T.border}`,
    borderRadius: '8px',
    color: T.text,
    padding: '10px 14px',
    fontSize: '0.87rem',
    boxSizing: 'border-box',
    outline: 'none',
  };

  return (
    /* Backdrop */
    <div
      onMouseDown={onCancel ? (e) => { if (e.target === e.currentTarget) onCancel(); } : undefined}
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        background: 'rgba(0,0,0,0.65)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
      <div style={{
        background: T.surface,
        border: `1px solid ${T.border}`,
        borderRadius: '16px',
        padding: '32px',
        width: '360px',
        maxWidth: '90vw',
        display: 'flex',
        flexDirection: 'column',
        gap: '18px',
        boxShadow: '0 16px 48px rgba(0,0,0,0.6)',
      }}>
        {/* Header */}
        <div>
          <h2 style={{ color: T.text, margin: '0 0 4px', fontSize: '1.05rem', fontWeight: 700 }}>
            Cloud Oms Login
          </h2>
          <p style={{ color: T.muted, margin: 0, fontSize: '0.8rem', lineHeight: 1.5 }}>
            Enter your <strong style={{ color: T.soft }}>cloud.example-oms.com</strong> credentials.
            They will be stored securely in the OS keyring and never asked again.
          </p>
        </div>

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <label style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: T.muted, display: 'block', marginBottom: '4px' }}>
              Email
            </label>
            <input
              type="email"
              autoComplete="username"
              value={username}
              onChange={e => setUsername(e.target.value)}
              placeholder="your@email.com"
              style={inputStyle}
              disabled={saving}
            />
          </div>

          <div>
            <label style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: T.muted, display: 'block', marginBottom: '4px' }}>
              Password
            </label>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="••••••••"
              style={inputStyle}
              disabled={saving}
            />
          </div>

          {error && (
            <div style={{ background: T.roseSubtle, border: `0.5px solid ${T.roseBorder}`, borderRadius: '8px', padding: '10px 12px', color: T.rose, fontSize: '0.8rem' }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={saving}
                style={{ padding: '8px 18px', borderRadius: '8px', background: 'transparent', border: `1px solid ${T.border}`, color: T.muted, fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer' }}
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving || !username.trim() || !password.trim()}
              style={{
                padding: '8px 22px', borderRadius: '8px',
                background: (saving || !username.trim() || !password.trim()) ? T.card2 : T.accent,
                border: 'none',
                color: (saving || !username.trim() || !password.trim()) ? T.muted : '#05181A',
                fontWeight: 700, fontSize: '0.82rem',
                cursor: (saving || !username.trim() || !password.trim()) ? 'not-allowed' : 'pointer',
                transition: 'background 0.15s, color 0.15s',
              }}
            >
              {saving ? 'Saving…' : 'Save & Continue'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
