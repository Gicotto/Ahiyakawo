import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-shell';
import { T } from '../constants/theme';

const LABELS = [
  { key: 'bug',     display: 'Bug' },
  { key: 'feature', display: 'Feature Request' },
  { key: 'other',   display: 'Other' },
];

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
  fontFamily: 'inherit',
};

export function FeedbackModal({ onClose }) {
  const [label, setLabel]         = useState('bug');
  const [title, setTitle]         = useState('');
  const [body, setBody]           = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult]       = useState(null);

  const canSubmit = title.trim() && !submitting;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setResult(null);
    try {
      const r = await invoke('submit_github_issue', {
        title: title.trim(),
        body: body.trim(),
        label,
      });
      setResult(r);
      if (r.success) {
        setTitle('');
        setBody('');
        setLabel('bug');
      }
    } catch (err) {
      setResult({ success: false, message: String(err?.message ?? err), issue_url: null });
    } finally {
      setSubmitting(false);
    }
  };

  const handleBackdrop = (e) => {
    if (e.target === e.currentTarget) onClose();
  };

  return (
    <div
      onClick={handleBackdrop}
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        background: 'rgba(0,0,0,0.65)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <div style={{
        background: T.surface,
        border: `1px solid ${T.border}`,
        borderRadius: '16px',
        padding: '32px',
        width: '420px',
        maxWidth: '92vw',
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
        boxShadow: '0 16px 48px rgba(0,0,0,0.6)',
      }}>
        <div>
          <h2 style={{ color: T.text, margin: '0 0 4px', fontSize: '1.05rem', fontWeight: 700 }}>
            Submit Feedback
          </h2>
          <p style={{ color: T.muted, margin: 0, fontSize: '0.8rem', lineHeight: 1.5 }}>
            Report a bug or request a feature. Submitted directly to GitHub Issues.
          </p>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Label picker */}
          <div>
            <label style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: T.muted, display: 'block', marginBottom: '8px' }}>
              Type
            </label>
            <div style={{ display: 'flex', gap: '8px' }}>
              {LABELS.map(l => (
                <button
                  key={l.key}
                  type="button"
                  onClick={() => setLabel(l.key)}
                  style={{
                    padding: '5px 14px', borderRadius: '6px', fontSize: '0.78rem', fontWeight: 600,
                    cursor: 'pointer', transition: 'all 0.15s',
                    background: label === l.key ? T.accent : T.card2,
                    border: `1px solid ${label === l.key ? T.accent : T.border}`,
                    color: label === l.key ? '#05181A' : T.navyHi,
                  }}
                >
                  {l.display}
                </button>
              ))}
            </div>
          </div>

          {/* Title */}
          <div>
            <label style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: T.muted, display: 'block', marginBottom: '4px' }}>
              Title
            </label>
            <input
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="Short summary"
              style={inputStyle}
              disabled={submitting}
            />
          </div>

          {/* Body */}
          <div>
            <label style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: T.muted, display: 'block', marginBottom: '4px' }}>
              Description
            </label>
            <textarea
              value={body}
              onChange={e => setBody(e.target.value)}
              placeholder="Steps to reproduce, expected vs actual behaviour, feature details…"
              rows={5}
              style={{ ...inputStyle, resize: 'vertical' }}
              disabled={submitting}
            />
          </div>

          {/* Result */}
          {result && (
            <div style={{
              background: result.success ? T.greenSubtle : T.roseSubtle,
              border: `0.5px solid ${result.success ? T.green : T.roseBorder}`,
              borderRadius: '8px', padding: '10px 12px',
              color: result.success ? T.green : T.rose,
              fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '8px',
            }}>
              {result.message}
              {result.success && result.issue_url && (
                <span
                  onClick={() => open(result.issue_url)}
                  style={{ color: T.accent, cursor: 'pointer', textDecoration: 'underline', whiteSpace: 'nowrap' }}
                >
                  View #{result.issue_number}
                </span>
              )}
            </div>
          )}

          {/* Actions */}
          <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={onClose}
              style={{ padding: '8px 18px', borderRadius: '8px', background: 'transparent', border: `1px solid ${T.border}`, color: T.muted, fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer' }}
            >
              {result?.success ? 'Close' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              style={{
                padding: '8px 22px', borderRadius: '8px',
                background: canSubmit ? T.accent : T.card2,
                border: 'none',
                color: canSubmit ? '#05181A' : T.muted,
                fontWeight: 700, fontSize: '0.82rem',
                cursor: canSubmit ? 'pointer' : 'not-allowed',
                transition: 'background 0.15s, color 0.15s',
                opacity: submitting ? 0.6 : 1,
              }}
            >
              {submitting ? 'Submitting…' : 'Submit Issue'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
