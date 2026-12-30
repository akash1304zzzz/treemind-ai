import React, { useState, useEffect, useCallback } from 'react';
import {
  Shield, Key, Copy, Download, Activity, CheckCircle, XCircle,
  RefreshCw, LogOut, Sparkles, AlertTriangle, Play, Eye, EyeOff, MessageSquare
} from 'lucide-react';
import { useUI, AutoScrollConsole } from './ui.jsx';

const PACKAGE_OPTIONS = [
  { value: 20, label: '20 Summaries', desc: 'Starter Pack' },
  { value: 50, label: '50 Summaries', desc: 'Standard Pack' },
  { value: 100, label: '100 Summaries', desc: 'Creator Pack' },
  { value: 250, label: '250 Summaries', desc: 'Power Pack' },
  { value: 'UNL', label: 'Unlimited', desc: 'Lifetime / Unlimited' },
];

function useWindowSize() {
  const [w, setW] = useState(typeof window !== 'undefined' ? window.innerWidth : 1024);
  useEffect(() => {
    const h = () => setW(window.innerWidth);
    window.addEventListener('resize', h);
    return () => window.removeEventListener('resize', h);
  }, []);
  return w;
}

export default function AdminView({ adminPassword, apiUrl, onLogout }) {
  const { toast } = useUI();
  const width = useWindowSize();
  const isMobile = width < 640;
  const isTablet = width < 1024;

  const [activeTab, setActiveTab] = useState('tokens');
  const [error, setError] = useState('');

  // Token Generator State
  const [selectedAmount, setSelectedAmount] = useState(50);
  const [adminSecret, setAdminSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [batchCount, setBatchCount] = useState(1);
  const [generating, setGenerating] = useState(false);
  const [generatedTokens, setGeneratedTokens] = useState([]);

  // Diagnostics State
  const [diagnostics, setDiagnostics] = useState(null);
  const [loadingDiag, setLoadingDiag] = useState(false);
  const [testUrl, setTestUrl] = useState('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  const [testingExtract, setTestingExtract] = useState(false);
  const [testLog, setTestLog] = useState('');

  // Feedback State
  const [feedbackItems, setFeedbackItems] = useState([]);
  const [loadingFeedback, setLoadingFeedback] = useState(false);

  const headers = {
    'x-admin-password': adminPassword,
    'Content-Type': 'application/json',
  };

  const adminFetch = useCallback(async (path, options = {}) => {
    const base = (apiUrl || '').replace(/\/$/, '');
    const res = await fetch(`${base}/api/admin${path}`, { headers, ...options });
    if (res.status === 401) throw new Error('Invalid admin password');
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).error || msg; } catch (_) {}
      throw new Error(msg);
    }
    return res.json();
  }, [adminPassword, apiUrl]);

  const loadDiagnostics = useCallback(async () => {
    setLoadingDiag(true);
    try {
      const data = await adminFetch('/diagnostics');
      setDiagnostics(data);
      setError('');
    } catch (e) {
      setDiagnostics(null);
      setError(e.message);
    } finally {
      setLoadingDiag(false);
    }
  }, [adminFetch]);

  const loadFeedback = useCallback(async () => {
    setLoadingFeedback(true);
    try {
      const data = await adminFetch('/feedback');
      setFeedbackItems(Array.isArray(data.items) ? data.items : []);
      setError('');
    } catch (e) {
      setFeedbackItems([]);
      setError(e.message);
    } finally {
      setLoadingFeedback(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    if (activeTab === 'diagnostics') {
      loadDiagnostics();
    } else if (activeTab === 'feedback') {
      loadFeedback();
    }
  }, [activeTab, loadDiagnostics, loadFeedback]);

  const handleGenerateTokens = async (e) => {
    e.preventDefault();
    const count = Math.max(1, Math.min(50, parseInt(batchCount, 10) || 1));
    setGenerating(true);
    setError('');
    try {
      if (count === 1) {
        const data = await adminFetch('/generate-token', {
          method: 'POST',
          body: JSON.stringify({
            amount: selectedAmount,
            secret: adminSecret || undefined,
            note: noteText || undefined,
          }),
        });
        setGeneratedTokens(data.token ? [data.token] : []);
        toast('Voucher token generated!', 'success');
      } else {
        const data = await adminFetch('/generate-batch', {
          method: 'POST',
          body: JSON.stringify({
            amount: selectedAmount,
            count,
            secret: adminSecret || undefined,
            note: noteText || undefined,
          }),
        });
        setGeneratedTokens(Array.isArray(data.tokens) ? data.tokens : []);
        toast(`Generated ${data.tokens?.length || count} voucher tokens!`, 'success');
      }
    } catch (e) {
      setError(e.message);
      toast('Generation failed: ' + e.message, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyToken = async (token) => {
    try {
      await navigator.clipboard.writeText(token);
      toast('Token copied to clipboard.', 'success');
    } catch {
      toast('Could not copy automatically. Please select and copy manually.', 'error');
    }
  };

  const handleCopyAll = async () => {
    if (generatedTokens.length === 0) return;
    try {
      await navigator.clipboard.writeText(generatedTokens.join('\n'));
      toast(`Copied all ${generatedTokens.length} tokens!`, 'success');
    } catch {
      toast('Failed to copy tokens.', 'error');
    }
  };

  const handleDownloadCSV = () => {
    if (generatedTokens.length === 0) return;
    const rows = [
      ['token', 'package', 'note', 'generated_at'].join(','),
      ...generatedTokens.map(t =>
        [`"${t}"`, `"${selectedAmount}"`, `"${(noteText || '').replace(/"/g, '""')}"`, `"${new Date().toISOString()}"`].join(',')
      ),
    ];
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `treemind-vouchers-${selectedAmount}-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast('CSV downloaded.', 'success');
  };

  const handleTestExtraction = async () => {
    if (!testUrl.trim()) return;
    setTestingExtract(true);
    setTestLog(`[Test] Sending test extraction request to ${apiUrl || 'local server'}...\n`);
    try {
      const base = (apiUrl || '').replace(/\/$/, '');
      const res = await fetch(`${base}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: testUrl.trim(), depth: 'Quick Summary' }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (line.startsWith('__METADATA__:')) {
            try {
              const meta = JSON.parse(line.substring(13));
              setTestLog(prev => prev + `\n[Result] success=${meta.success}${meta.note ? `, title="${meta.note.title}"` : ''}${meta.error ? `, error="${meta.error}"` : ''}\n`);
            } catch {
              setTestLog(prev => prev + line + '\n');
            }
          } else if (line.trim()) {
            setTestLog(prev => prev + line + '\n');
          }
        }
      }
      toast('Test extraction completed.', 'success');
    } catch (e) {
      setTestLog(prev => prev + `[Error] ${e.message}\n`);
      toast('Test failed: ' + e.message, 'error');
    } finally {
      setTestingExtract(false);
    }
  };

  const navItems = [
    { key: 'tokens', label: 'Generate Tokens', icon: <Key size={20} /> },
    { key: 'diagnostics', label: 'Diagnostics', icon: <Activity size={20} /> },
    { key: 'feedback', label: 'User Feedback', icon: <MessageSquare size={20} /> },
  ];

  return (
    <div style={{ display: 'flex', height: isMobile ? 'auto' : '100vh', minHeight: '100vh', background: 'var(--bg-deep)' }}>
      {/* ═══ SIDEBAR / BOTTOM TABS ═══ */}
      {!isMobile ? (
        <aside style={{
          width: isTablet ? 64 : 230, background: '#0f172a', color: '#94a3b8',
          display: 'flex', flexDirection: 'column', flexShrink: 0,
          transition: 'width 0.2s ease'
        }}>
          <div style={{ padding: isTablet ? '16px 12px' : '20px 20px 16px', display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid rgba(148,163,184,0.1)' }}>
            <div style={{ width: 32, height: 32, borderRadius: 8, background: '#8b5cf6', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Shield size={16} color="#fff" />
            </div>
            {!isTablet && (
              <div>
                <div style={{ color: '#fff', fontWeight: 700, fontSize: 15, fontFamily: 'Outfit' }}>TreeMind</div>
                <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>Voucher & Admin</div>
              </div>
            )}
          </div>

          <nav style={{ flex: 1, padding: '8px 0' }}>
            {navItems.map(item => (
              <button key={item.key} onClick={() => setActiveTab(item.key)}
                style={{
                  display: 'flex', alignItems: 'center', gap: isTablet ? 0 : 12,
                  padding: isTablet ? '12px 0' : '10px 20px', width: '100%', border: 'none',
                  background: activeTab === item.key ? 'rgba(139,92,246,0.15)' : 'transparent',
                  color: activeTab === item.key ? '#c084fc' : '#94a3b8',
                  cursor: 'pointer', fontSize: 14, fontWeight: activeTab === item.key ? 600 : 400,
                  transition: 'all 0.15s ease', borderLeft: activeTab === item.key ? '3px solid #8b5cf6' : '3px solid transparent',
                  justifyContent: isTablet ? 'center' : 'flex-start'
                }}>
                {item.icon}
                {!isTablet && <span>{item.label}</span>}
              </button>
            ))}
          </nav>

          <div style={{ padding: '12px 0', borderTop: '1px solid rgba(148,163,184,0.1)' }}>
            <button onClick={onLogout}
              style={{
                display: 'flex', alignItems: 'center', gap: isTablet ? 0 : 10,
                padding: isTablet ? '12px 0' : '10px 20px', width: '100%', border: 'none',
                background: 'transparent', color: '#64748b', cursor: 'pointer', fontSize: 13,
                justifyContent: isTablet ? 'center' : 'flex-start', transition: 'color 0.15s'
              }}
              onMouseEnter={e => e.currentTarget.style.color = '#94a3b8'}
              onMouseLeave={e => e.currentTarget.style.color = '#64748b'}>
              <LogOut size={18} />
              {!isTablet && <span>Back to App</span>}
            </button>
          </div>
        </aside>
      ) : (
        <nav style={{
          position: 'fixed', bottom: 0, left: 0, right: 0, height: 60,
          background: '#0f172a', display: 'flex', justifyContent: 'space-around', alignItems: 'center',
          zIndex: 100, borderTop: '1px solid rgba(148,163,184,0.1)',
          paddingBottom: 'env(safe-area-inset-bottom)'
        }}>
          {navItems.map(item => (
            <button key={item.key} onClick={() => setActiveTab(item.key)}
              style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
                border: 'none', background: 'none', cursor: 'pointer',
                color: activeTab === item.key ? '#c084fc' : '#64748b',
                fontSize: 10, fontWeight: activeTab === item.key ? 600 : 400,
                padding: '6px 4px', transition: 'color 0.15s'
              }}>
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}

      {/* ═══ MAIN CONTENT AREA ═══ */}
      <main style={{ flex: 1, overflow: 'auto', padding: isMobile ? '16px 16px 76px 16px' : '24px 32px', minWidth: 0 }}>
        {isMobile && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ width: 28, height: 28, borderRadius: 6, background: '#8b5cf6', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Shield size={14} color="#fff" />
              </div>
              <span style={{ fontWeight: 700, fontSize: 16, fontFamily: 'Outfit' }}>TreeMind Admin</span>
            </div>
            <button onClick={onLogout} style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'none', border: '1px solid var(--border-color)', borderRadius: 6, padding: '6px 10px', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 12 }}>
              <LogOut size={14} /> Exit
            </button>
          </div>
        )}

        {!isMobile && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
            <div>
              <h1 style={{ fontFamily: 'Outfit', fontSize: 24, fontWeight: 700, color: 'var(--text-primary)' }}>
                {navItems.find(n => n.key === activeTab)?.label || 'Admin'}
              </h1>
              <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>
                Stateless voucher generator & extraction engine diagnostics
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderRadius: 8, background: 'var(--bg-base)', border: '1px solid var(--border-color)' }}>
              <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#10b981' }} />
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Zero-DB Mode</span>
            </div>
          </div>
        )}

        {error && (
          <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 8, padding: '10px 14px', marginBottom: 16, color: '#ef4444', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} /> <span style={{ flex: 1 }}>{error}</span>
            <button onClick={() => setError('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444' }}><XCircle size={16} /></button>
          </div>
        )}

        <div style={{ maxWidth: isMobile ? '100%' : 900, margin: '0 auto' }}>
          {/* ═══ TAB 1: GENERATE TOKENS ═══ */}
          {activeTab === 'tokens' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <form onSubmit={handleGenerateTokens} className="admin-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 12, padding: isMobile ? 16 : 24 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                  <Sparkles size={18} color="#8b5cf6" />
                  <h3 style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>Create Package Voucher Code</h3>
                </div>

                {/* Package Size Selector */}
                <label style={labelStyle}>Package Size</label>
                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(5, 1fr)', gap: 10, marginBottom: 18 }}>
                  {PACKAGE_OPTIONS.map(opt => {
                    const active = selectedAmount === opt.value;
                    return (
                      <button
                        key={String(opt.value)}
                        type="button"
                        onClick={() => setSelectedAmount(opt.value)}
                        style={{
                          padding: '12px 10px',
                          borderRadius: 10,
                          border: active ? '2px solid #8b5cf6' : '1px solid var(--border-color)',
                          background: active ? 'rgba(139,92,246,0.14)' : 'var(--bg-deep)',
                          color: 'var(--text-primary)',
                          cursor: 'pointer',
                          textAlign: 'left',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 14, color: active ? '#c084fc' : 'var(--text-primary)' }}>
                          {opt.label}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{opt.desc}</div>
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 14, marginBottom: 14 }}>
                  {/* Admin Secret */}
                  <div>
                    <label style={labelStyle}>Signing Secret (optional, uses server TOKEN_SECRET if blank)</label>
                    <div style={{ position: 'relative' }}>
                      <input
                        type={showSecret ? 'text' : 'password'}
                        value={adminSecret}
                        onChange={e => setAdminSecret(e.target.value)}
                        placeholder="Leave blank for server default"
                        style={{ ...inputStyle, paddingRight: 38 }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret(s => !s)}
                        style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}
                      >
                        {showSecret ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </div>

                  {/* Batch Count */}
                  <div>
                    <label style={labelStyle}>Batch Count (1 – 50)</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={batchCount}
                      onChange={e => setBatchCount(e.target.value)}
                      style={inputStyle}
                    />
                  </div>
                </div>

                {/* Optional Note */}
                <div style={{ marginBottom: 18 }}>
                  <label style={labelStyle}>Note / Customer Reference (optional)</label>
                  <input
                    type="text"
                    value={noteText}
                    onChange={e => setNoteText(e.target.value)}
                    placeholder="e.g. Customer: John Doe / Order #1042"
                    style={inputStyle}
                  />
                </div>

                <button type="submit" disabled={generating} style={{ ...btnPrimary, width: isMobile ? '100%' : 'auto', justifyContent: 'center', opacity: generating ? 0.6 : 1 }}>
                  <Key size={15} /> {generating ? 'Generating...' : `Generate ${parseInt(batchCount, 10) > 1 ? `${batchCount} Tokens` : 'Token'}`}
                </button>
              </form>

              {/* Generated Output */}
              {generatedTokens.length > 0 && (
                <div className="admin-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 12, padding: isMobile ? 16 : 24 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 14 }}>
                    <h3 style={{ fontSize: 15, fontWeight: 600, margin: 0, color: 'var(--text-primary)' }}>
                      Generated Tokens ({generatedTokens.length})
                    </h3>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" onClick={handleCopyAll} style={btnSecondary}>
                        <Copy size={14} /> Copy All
                      </button>
                      <button type="button" onClick={handleDownloadCSV} style={btnSecondary}>
                        <Download size={14} /> Download CSV
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto' }}>
                    {generatedTokens.map((tok, idx) => (
                      <div key={idx} style={{
                        display: 'flex', alignItems: 'center', gap: 10,
                        background: 'var(--bg-deep)', border: '1px solid var(--border-color)',
                        borderRadius: 8, padding: '10px 12px'
                      }}>
                        <code style={{
                          flex: 1, fontFamily: 'monospace', fontSize: 12,
                          color: '#c084fc', wordBreak: 'break-all'
                        }}>
                          {tok}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopyToken(tok)}
                          style={{ ...btnSecondary, padding: '6px 10px', fontSize: 12, flexShrink: 0 }}
                        >
                          <Copy size={13} /> Copy
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ═══ TAB 2: DIAGNOSTICS ═══ */}
          {activeTab === 'diagnostics' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div className="admin-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 12, padding: isMobile ? 16 : 24 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <h3 style={{ fontSize: 16, fontWeight: 600, margin: 0, color: 'var(--text-primary)' }}>Server Health & API Keys</h3>
                  <button type="button" onClick={loadDiagnostics} disabled={loadingDiag} style={btnSecondary}>
                    <RefreshCw size={14} /> {loadingDiag ? 'Checking...' : 'Refresh'}
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
                  {[
                    { label: 'Backend Status', ok: Boolean(diagnostics), text: diagnostics ? 'Online' : 'Offline / Unreachable' },
                    { label: 'Gemini API Key', ok: diagnostics?.geminiKey === 'configured', text: diagnostics?.geminiKey === 'configured' ? 'Configured' : 'Not Set' },
                    { label: 'NVIDIA API Key', ok: diagnostics?.nvidiaKey === 'configured', text: diagnostics?.nvidiaKey === 'configured' ? 'Configured' : 'Not Set' },
                    { label: 'Apify Token', ok: diagnostics?.apifyToken === 'configured', text: diagnostics?.apifyToken === 'configured' ? 'Configured' : 'Not Set' },
                  ].map((item, i) => (
                    <div key={i} style={{
                      background: 'var(--bg-deep)', border: '1px solid var(--border-color)',
                      borderRadius: 10, padding: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                    }}>
                      <div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.label}</div>
                        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', marginTop: 2 }}>{item.text}</div>
                      </div>
                      {item.ok ? <CheckCircle size={20} color="#10b981" /> : <XCircle size={20} color="#ef4444" />}
                    </div>
                  ))}
                </div>

                {diagnostics?.serverTime && (
                  <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-muted)' }}>
                    Server Time: {new Date(diagnostics.serverTime).toLocaleString()}
                  </div>
                )}
              </div>

              {/* Test Extraction */}
              <div className="admin-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 12, padding: isMobile ? 16 : 24 }}>
                <h3 style={{ fontSize: 16, fontWeight: 600, marginBottom: 8, color: 'var(--text-primary)' }}>Test Stateless Extraction</h3>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 14 }}>
                  Sends a sample URL to <code>/api/extract</code> to verify scraper + LLM extraction without saving to any DB.
                </p>
                <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 10, marginBottom: 14 }}>
                  <input
                    type="url"
                    value={testUrl}
                    onChange={e => setTestUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=..."
                    style={{ ...inputStyle, flex: 1 }}
                  />
                  <button type="button" onClick={handleTestExtraction} disabled={testingExtract} style={{ ...btnPrimary, justifyContent: 'center', opacity: testingExtract ? 0.6 : 1 }}>
                    <Play size={14} /> {testingExtract ? 'Testing...' : 'Test Extraction'}
                  </button>
                </div>
                {testLog && (
                  <AutoScrollConsole text={testLog} style={{ maxHeight: 260 }} />
                )}
              </div>
            </div>
          )}

          {/* ─── TAB 3: USER FEEDBACK & FEATURE REQUESTS ─── */}
          {activeTab === 'feedback' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>User Feedback &amp; Feature Requests</h2>
                <button type="button" onClick={loadFeedback} disabled={loadingFeedback} style={btnSecondary}>
                  <RefreshCw size={14} /> {loadingFeedback ? 'Refreshing...' : 'Refresh'}
                </button>
              </div>

              {feedbackItems.length === 0 && !loadingFeedback ? (
                <div style={{ background: 'var(--bg-surface)', borderRadius: 12, padding: 28, textAlign: 'center', border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>
                  No feedback or feature requests submitted yet.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {feedbackItems.map((item) => (
                    <div key={item.id || item.receivedAt} style={{ background: 'var(--bg-surface)', borderRadius: 12, padding: 18, border: '1px solid var(--border-color)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                        <span style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          padding: '3px 10px',
                          borderRadius: 999,
                          background: item.category === 'feature' ? 'rgba(139, 92, 246, 0.14)' : 'rgba(59, 130, 246, 0.14)',
                          color: item.category === 'feature' ? '#a78bfa' : '#60a5fa',
                        }}>
                          {item.category === 'feature' ? 'Feature Request' : 'App Feedback / Bug'}
                        </span>
                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {item.receivedAt ? new Date(item.receivedAt).toLocaleString() : ''}
                          {item.appVersion ? ` • v${item.appVersion}` : ''}
                        </span>
                      </div>
                      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, whiteSpace: 'pre-wrap', color: 'var(--text-primary)' }}>
                        {item.message}
                      </p>
                      {item.email && (
                        <p style={{ margin: '8px 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                          Contact: {item.email}
                        </p>
                      )}
                      {item.screenshotDataUrl && (
                        <img
                          src={item.screenshotDataUrl}
                          alt="User feedback screenshot"
                          style={{ marginTop: 10, maxHeight: 200, borderRadius: 8, border: '1px solid var(--border-color)' }}
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

const labelStyle = { fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500, display: 'block', marginBottom: 6 };
const inputStyle = { width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-deep)', fontSize: 14, color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box' };
const btnPrimary = { padding: '10px 18px', borderRadius: 8, border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13, background: '#8b5cf6', color: '#fff' };
const btnSecondary = { padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border-color)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 500, fontSize: 13, background: 'var(--bg-deep)', color: 'var(--text-primary)' };
