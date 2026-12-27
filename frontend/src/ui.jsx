import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, Sparkles, Globe, Check, Loader2 } from 'lucide-react';

// ── Lightweight toast + confirm system ──

const UIContext = createContext(null);

export function UIProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idCounter = useRef(0);
  const [confirmState, setConfirmState] = useState(null); // { message, onConfirm, danger }

  const toast = useCallback((message, type = 'info') => {
    const id = ++idCounter.current;
    setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, type === 'error' ? 6000 : 3500);
  }, []);

  const confirmDialog = useCallback((message, { onConfirm, danger = false, confirmLabel = 'Confirm' } = {}) => {
    setConfirmState({ message, onConfirm, danger, confirmLabel });
  }, []);

  const closeConfirm = useCallback((result) => {
    setConfirmState((current) => {
      if (result && current?.onConfirm) current.onConfirm();
      return null;
    });
  }, []);

  return (
    <UIContext.Provider value={{ toast, confirmDialog }}>
      {children}

      {/* Toast stack */}
      <div
        role="region"
        aria-live="polite"
        style={{
          position: 'fixed',
          bottom: 24,
          right: 20,
          zIndex: 10000,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          maxWidth: 'min(380px, calc(100vw - 40px))',
        }}
      >
        {toasts.map((t) => {
          const isError = t.type === 'error';
          const isSuccess = t.type === 'success';
          return (
            <div
              key={t.id}
              style={{
                background: isError ? '#991b1b' : isSuccess ? '#065f46' : '#0f172a',
                color: '#ffffff',
                padding: '12px 16px',
                borderRadius: 12,
                border: '1px solid rgba(255,255,255,0.12)',
                boxShadow: '0 12px 30px rgba(15, 23, 42, 0.22)',
                fontSize: 13.5,
                lineHeight: 1.45,
                display: 'flex',
                alignItems: 'flex-start',
                gap: 10,
                animation: 'toastIn 0.25s cubic-bezier(0.16,1,0.3,1)',
              }}
            >
              <span style={{ flexShrink: 0, marginTop: 1, display: 'flex' }}>
                {isError ? (
                  <AlertTriangle size={16} />
                ) : isSuccess ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <Info size={16} />
                )}
              </span>
              <span style={{ whiteSpace: 'pre-wrap' }}>{t.message}</span>
            </div>
          );
        })}
      </div>

      {/* Confirm dialog */}
      {confirmState && (
        <div
          className="modal-overlay"
          onClick={() => closeConfirm(false)}
          style={{ zIndex: 10001 }}
        >
          <div
            className="glass-panel"
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-modal="true"
            style={{
              background: 'var(--bg-elevated)',
              borderRadius: 16,
              padding: '24px',
              width: 'min(410px, calc(100vw - 40px))',
              boxShadow: 'var(--shadow-lg)',
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
          >
            <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.55, color: 'var(--text-primary)', whiteSpace: 'pre-wrap' }}>
              {confirmState.message}
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="action-btn btn-secondary"
                onClick={() => closeConfirm(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="action-btn"
                onClick={() => closeConfirm(true)}
                style={{
                  background: confirmState.danger ? 'var(--color-danger)' : 'var(--accent-primary)',
                  color: '#fff',
                  border: 'none',
                }}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </UIContext.Provider>
  );
}

export function useUI() {
  const ctx = useContext(UIContext);
  if (!ctx) {
    return {
      toast: (msg) => console.log('[toast]', msg),
      confirmDialog: (msg, { onConfirm } = {}) => {
        if (window.confirm(msg) && onConfirm) onConfirm();
      },
    };
  }
  return ctx;
}

// Progress bar UI for queue processing (replaces terminal-style log console)
const QUEUE_STAGES = [
  { id: 'fetch', label: 'Fetch Source', Icon: Globe },
  { id: 'analyze', label: 'AI Synthesis', Icon: Sparkles },
  { id: 'save', label: 'Save Note', Icon: Check },
];

export function QueueProgressCard({ progress, compact = false }) {
  const total = Math.max(1, progress?.total || 1);
  const current = Math.min(total, Math.max(1, progress?.current || 1));
  const stageIndex = progress?.stageIndex ?? 0; // 0: fetch, 1: analyze, 2: save
  const percent = Math.min(
    100,
    Math.max(4, Math.round(progress?.percent ?? (((current - 1) + (stageIndex + 0.35) / 3) / total) * 100))
  );

  let hostname = '';
  if (progress?.currentUrl) {
    try {
      hostname = new URL(progress.currentUrl).hostname.replace(/^www\./, '');
    } catch {
      hostname = progress.currentUrl;
    }
  }

  return (
    <div className={`queue-progress-card ${compact ? 'compact' : ''}`}>
      <div className="queue-progress-top">
        <div className="queue-progress-title-row">
          <div className="queue-progress-spinner">
            <Loader2 size={16} className="animate-spin" />
          </div>
          <div>
            <div className="queue-progress-heading">
              Processing item {current} of {total}
            </div>
            <div className="queue-progress-sub">
              {progress?.statusText || 'Preparing extraction...'}
            </div>
          </div>
        </div>
        <span className="queue-progress-percent">{percent}%</span>
      </div>

      {/* Animated Progress Track */}
      <div
        className="queue-progress-track"
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="queue-progress-fill" style={{ width: `${percent}%` }} />
      </div>

      {/* Current URL */}
      {progress?.currentUrl && (
        <div className="queue-progress-url" title={progress.currentUrl}>
          <Globe size={13} style={{ flexShrink: 0, color: 'var(--accent-primary)' }} />
          <span className="queue-progress-host">{hostname}</span>
          <span className="queue-progress-raw">{progress.currentUrl}</span>
        </div>
      )}

      {/* Stage Pills */}
      {!compact && (
        <div className="queue-stage-row">
          {QUEUE_STAGES.map((stage, idx) => {
            const StageIcon = stage.Icon;
            const isDone = idx < stageIndex;
            const isActive = idx === stageIndex;
            return (
              <div
                key={stage.id}
                className={`queue-stage-pill ${isDone ? 'done' : isActive ? 'active' : ''}`}
              >
                <StageIcon size={13} />
                <span>{stage.label}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Batch Counters */}
      {(progress?.completedCount > 0 || progress?.failedCount > 0) && (
        <div className="queue-progress-counts">
          {progress.completedCount > 0 && (
            <span className="queue-count-badge success">
              <CheckCircle2 size={12} /> {progress.completedCount} saved
            </span>
          )}
          {progress.failedCount > 0 && (
            <span className="queue-count-badge error">
              <AlertTriangle size={12} /> {progress.failedCount} failed
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// Console/terminal box (retained for Admin diagnostics view)
export function AutoScrollConsole({ text, style }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={ref}
      style={{
        background: '#0b1120',
        color: '#86efac',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 12,
        lineHeight: 1.6,
        padding: 14,
        borderRadius: 10,
        margin: 0,
        overflow: 'auto',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        border: '1px solid rgba(255,255,255,0.06)',
        ...style,
      }}
    >
      {text}
    </pre>
  );
}
