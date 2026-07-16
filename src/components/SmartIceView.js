import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card } from './Card';
import { T } from '../constants/theme';
import { colorForKey } from '../constants/moduleColors';
import { ModuleHeader, EmptyState, Spinner, useToast, Toast } from './ModuleKit';

// 6-char uppercase alphanumeric, matching SmartICE's auto-generated codes (e.g. L8PJME).
function genCode() {
  const chars = 'ABCDEFGHIJKLMNPQRSTUVWXYZ0123456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export function SmartIceView({ addLog }) {
  const color = colorForKey('SmartIce');

  const [toast, showToast]            = useToast();
  const [credsReady, setCredsReady]   = useState(false);
  const [showCredModal, setShowCred]  = useState(false);
  const [username, setUsername]       = useState('');
  const [mUser, setMUser]             = useState('');
  const [mPass, setMPass]             = useState('');
  const [mErr, setMErr]               = useState(null);
  const [mSaving, setMSaving]         = useState(false);

  // Coupon form
  const [code, setCode]               = useState(genCode());
  const [description, setDescription] = useState('');
  const [notes, setNotes]             = useState('');
  const [productType, setProductType] = useState('ice_vend');
  const [redeems, setRedeems]         = useState('1');
  const [emails, setEmails]           = useState('');

  const [submitting, setSubmitting]   = useState(false);
  const [result, setResult]           = useState(null);

  const input = {
    background: T.card2, border: `0.5px solid ${T.border}`, borderRadius: '7px',
    color: T.text, height: '38px', padding: '0 10px', fontSize: '0.85rem', outline: 'none', width: '100%',
    boxSizing: 'border-box', colorScheme: 'dark',
  };
  // Selects sized to match inputs (drop the chunky native chrome, add a chevron).
  const select = {
    ...input, cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none',
    paddingRight: '28px',
    backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path d='M1 1l4 4 4-4' stroke='%237a8a99' stroke-width='1.5' fill='none' stroke-linecap='round'/></svg>")`,
    backgroundRepeat: 'no-repeat', backgroundPosition: 'right 10px center',
  };
  const label = { fontSize: '0.78rem', color: T.muted, marginBottom: '4px', margin: 0, fontWeight: 600 };
  // Subtle accent-on-focus for inputs/selects, restored on blur.
  const focusAccent = (e) => { e.target.style.borderColor = color; e.target.style.boxShadow = `0 0 0 3px ${color}22`; };
  const blurAccent  = (e) => { e.target.style.borderColor = T.border; e.target.style.boxShadow = 'none'; };
  // Primary action: filled with the module color.
  const primaryBtn = {
    padding: '8px 16px', borderRadius: '7px', background: color,
    border: `0.5px solid ${color}`, color: '#05181A', fontWeight: 700,
    fontSize: '0.82rem', cursor: 'pointer',
  };
  const ghostBtn = {
    padding: '8px 14px', borderRadius: '7px', background: T.card2,
    border: `0.5px solid ${T.border}`, color: T.muted, fontWeight: 600,
    fontSize: '0.8rem', cursor: 'pointer',
  };

  useEffect(() => {
    invoke('smartice_has_credentials').then(r => {
      if (r.has_credentials) { setCredsReady(true); setUsername(r.username || ''); }
      else setShowCred(true);
    }).catch(() => setShowCred(true));
  }, []);

  // Esc closes the credentials modal.
  useEffect(() => {
    if (!showCredModal) return;
    const h = (e) => { if (e.key === 'Escape') setShowCred(false); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [showCredModal]);

  const saveCreds = async () => {
    if (!mUser.trim() || !mPass.trim()) return;
    setMSaving(true); setMErr(null);
    try {
      const r = await invoke('smartice_save_credentials', { username: mUser.trim(), password: mPass });
      if (r.success) {
        setCredsReady(true); setUsername(mUser.trim()); setShowCred(false);
        setMUser(''); setMPass('');
        showToast('SmartICE credentials saved', 'success');
        addLog?.('SmartICE credentials saved', 'success');
      } else { setMErr(r.message); showToast('Failed to save SmartICE credentials', 'error'); }
    } catch (e) { setMErr(String(e)); showToast(`Failed to save credentials: ${String(e)}`, 'error'); }
    finally { setMSaving(false); }
  };

  const valid = code.trim() && description.trim() && emails.trim();

  const submit = async () => {
    if (!valid) return;
    setSubmitting(true); setResult(null);
    try {
      const r = await invoke('smartice_create_coupon', {
        form: {
          code: code.trim(),
          description: description.trim(),
          notes: notes.trim() || null,
          product_type: productType,
          redeems_per_customer_limit: String(redeems || '1'),
          customer_limit_type: 'unlimited',
          customer_limit: null,
          notification_emails: emails.trim(),
        },
      });
      setResult(r);
      showToast(r.success ? `Coupon ${code.trim()} created & sent` : `Coupon failed: ${r.message}`, r.success ? 'success' : 'error');
      addLog?.(r.success ? `SmartICE: ${r.message}` : `SmartICE: ${r.message}`, r.success ? 'success' : 'error');
      if (r.success) setCode(genCode()); // fresh code for the next one
    } catch (e) {
      setResult({ success: false, message: String(e) });
      showToast(`Coupon failed: ${String(e)}`, 'error');
      addLog?.(`SmartICE coupon failed: ${e}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ width: '100%', maxWidth: '820px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>

      {/* Credentials modal */}
      {showCredModal && (
        <div onMouseDown={e => { if (e.target === e.currentTarget) setShowCred(false); }}
          style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: '16px', padding: '32px', width: '380px', maxWidth: '92vw', display: 'flex', flexDirection: 'column', gap: '18px' }}>
            <div>
              <h2 style={{ color: T.text, margin: '0 0 4px', fontSize: '1.05rem', fontWeight: 700 }}>SmartICE Credentials</h2>
              <p style={{ color: T.muted, margin: 0, fontSize: '0.8rem', lineHeight: 1.5 }}>Your mysmartice.com login. Saved to the OS keyring.</p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div><p style={label}>Username</p>
                <input style={input} autoFocus value={mUser} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setMUser(e.target.value)} onKeyDown={e => e.key === 'Enter' && saveCreds()} /></div>
              <div><p style={label}>Password</p>
                <input style={input} type="password" value={mPass} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setMPass(e.target.value)} onKeyDown={e => e.key === 'Enter' && saveCreds()} /></div>
              {mErr && <span style={{ fontSize: '0.78rem', color: T.rose }}>{mErr}</span>}
              <button className="es-press" style={{ ...primaryBtn, justifyContent: 'center', opacity: (!mUser.trim() || !mPass.trim()) ? 0.5 : 1 }}
                onClick={saveCreds} disabled={mSaving || !mUser.trim() || !mPass.trim()}>
                {mSaving ? 'Saving…' : 'Save Credentials'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <ModuleHeader
        color={color}
        title="SmartICE Coupons"
        subtitle="Create & email organization-wide coupons via mysmartice.com"
        right={
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            {credsReady && <span style={{ fontSize: '0.78rem', color: T.muted }}>Signed in as <strong style={{ color: T.text }}>{username}</strong></span>}
            <button className="es-press" style={ghostBtn} onClick={() => setShowCred(true)}>Change login</button>
          </div>
        }
      />

      {/* Coupon form */}
      <div className="es-in" style={{ width: '100%' }}>
      <Card style={{ gap: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ width: '4px', height: '18px', borderRadius: '2px', background: color }} />
          <div>
            <label style={{ display: 'block', fontSize: '0.9rem', fontWeight: 700, color: T.text, marginBottom: '2px' }}>Create & Send Coupon</label>
            <span style={{ fontSize: '0.75rem', color: T.muted }}>Organization-wide · emailed to the recipients below</span>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
          <div>
            <p style={label}>Code</p>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input style={input} value={code} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setCode(e.target.value.toUpperCase())} />
              <button className="es-press" style={ghostBtn} onClick={() => setCode(genCode())} title="Generate a new code">↻</button>
            </div>
          </div>
          <div>
            <p style={label}>Product type</p>
            <select style={select} value={productType} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setProductType(e.target.value)}>
              <option value="ice_vend">Ice Vend</option>
            </select>
          </div>
        </div>

        <div>
          <p style={label}>Description</p>
          <input style={input} value={description} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setDescription(e.target.value)} placeholder="Shown to the customer" />
        </div>

        <div>
          <p style={label}>Notes (optional)</p>
          <input style={input} value={notes} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setNotes(e.target.value)} placeholder="Internal note" />
        </div>

        <div>
          <p style={label}>Redeems / customer</p>
          <input style={input} type="number" min="1" value={redeems} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setRedeems(e.target.value)} />
        </div>

        <div>
          <p style={label}>Send to emails (comma-separated)</p>
          <input style={input} value={emails} onFocus={focusAccent} onBlur={blurAccent} onChange={e => setEmails(e.target.value)} placeholder="someone@example.com, other@example.com" />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button className="es-press" style={{ ...primaryBtn, opacity: valid && !submitting ? 1 : 0.5, cursor: valid && !submitting ? 'pointer' : 'not-allowed' }}
            onClick={submit} disabled={!valid || submitting}>
            {submitting ? 'Sending…' : 'Create & Send Coupon'}
          </button>
          {submitting && <Spinner color={color} label="Creating coupon…" />}
        </div>

        {/* Result / idle area */}
        {!submitting && !result && (
          <EmptyState
            color={color}
            icon="🎟"
            title="No coupon sent yet"
            hint="Fill out the fields above, then hit Create & Send to email the coupon to your recipients."
          />
        )}
        {!submitting && result && (
          <div className="es-in" style={{
            display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 14px', borderRadius: '12px',
            background: result.success ? `${color}14` : T.roseSubtle,
            border: `0.5px solid ${result.success ? `${color}66` : T.roseBorder}`,
          }}>
            <span style={{ fontSize: '1rem', color: result.success ? color : T.rose }}>{result.success ? '✓' : '✕'}</span>
            <span style={{ fontSize: '0.84rem', color: result.success ? T.text : T.rose, fontWeight: 600 }}>{result.message}</span>
          </div>
        )}

        <span style={{ fontSize: '0.72rem', color: T.dim }}>
          Creating the coupon emails it immediately to the recipients. Double-check the code and emails before sending.
        </span>
      </Card>
      </div>
      <Toast toast={toast} />
    </div>
  );
}
