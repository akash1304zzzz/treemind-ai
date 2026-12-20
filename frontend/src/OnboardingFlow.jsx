import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  Link2,
  FolderTree,
  MessageSquare,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  Share2,
} from 'lucide-react';

const ONBOARDING_STEPS = [
  {
    id: 'capture',
    badge: 'Step 1 of 4',
    title: 'Capture Any Link Instantly',
    subtitle:
      'Turn YouTube videos, Instagram Reels, GitHub repos, and web articles into clean, structured notes.',
    Icon: Link2,
    accent: '#0ea5e9',
    highlights: [
      { icon: Sparkles, text: 'Tap "+ Ingest Link" and paste any URL' },
      { icon: Share2, text: 'Or tap Share → TreeMind AI directly from YouTube, Chrome, or Instagram' },
    ],
  },
  {
    id: 'organize',
    badge: 'Step 2 of 4',
    title: 'AI Summaries & Knowledge Tree',
    subtitle:
      'Choose Quick Summary or Detailed Notes. TreeMind AI automatically tags and files every note into Folders.',
    Icon: FolderTree,
    accent: '#8b5cf6',
    highlights: [
      { icon: CheckCircle2, text: 'Auto-categorized into Main Folder & Sub-folder' },
      { icon: CheckCircle2, text: 'Switch between Grid and Calendar views anytime' },
    ],
  },
  {
    id: 'chat',
    badge: 'Step 3 of 4',
    title: 'Chat With Notes & Write Offline',
    subtitle:
      'Ask follow-up questions inside any saved summary, or write your own manual notes offline with 0 credits.',
    Icon: MessageSquare,
    accent: '#10b981',
    highlights: [
      { icon: CheckCircle2, text: 'Tap any note → AI Chat tab to ask deeper questions' },
      { icon: CheckCircle2, text: 'Use "Write Note" anytime offline (0 credits used)' },
    ],
  },
  {
    id: 'privacy',
    badge: 'Step 4 of 4',
    title: '100% Private & Local-First',
    subtitle:
      'No login or cloud account required. Your notes, folders, and optional PIN stay on your device.',
    Icon: ShieldCheck,
    accent: '#c084fc',
    highlights: [
      { icon: CheckCircle2, text: '20 free AI summaries included right out of the box' },
      { icon: CheckCircle2, text: 'Export or import your full JSON backup anytime in Profile' },
    ],
  },
];

export function LaunchScreen({ onDone }) {
  useEffect(() => {
    const timer = setTimeout(() => {
      onDone();
    }, 1350);
    return () => clearTimeout(timer);
  }, [onDone]);

  return (
    <div
      onClick={onDone}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'radial-gradient(circle at 50% 30%, #1e1b4b 0%, #090812 68%)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        color: '#f8fafc',
        cursor: 'pointer',
      }}
    >
      <div
        style={{
          width: 84,
          height: 84,
          borderRadius: 24,
          background: 'linear-gradient(135deg, #8b5cf6 0%, #0ea5e9 100%)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 16px 48px rgba(139, 92, 246, 0.45)',
          marginBottom: 22,
        }}
      >
        <Sparkles size={40} color="#ffffff" />
      </div>

      <h1
        style={{
          fontFamily: 'Outfit, sans-serif',
          fontSize: 30,
          fontWeight: 800,
          letterSpacing: '-0.02em',
          margin: 0,
          color: '#ffffff',
        }}
      >
        TreeMind AI
      </h1>
      <p
        style={{
          fontSize: 14,
          color: '#cbd5e1',
          marginTop: 8,
          textAlign: 'center',
          maxWidth: 280,
          lineHeight: 1.5,
        }}
      >
        Turn links, videos &amp; ideas into your private knowledge tree
      </p>

      <div
        style={{
          marginTop: 32,
          width: 140,
          height: 4,
          borderRadius: 999,
          background: 'rgba(255,255,255,0.12)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: '65%',
            height: '100%',
            borderRadius: 999,
            background: 'linear-gradient(90deg, #8b5cf6, #0ea5e9)',
          }}
        />
      </div>
      <span style={{ fontSize: 11, color: '#94a3b8', marginTop: 12 }}>
        Local-first • No login required
      </span>
    </div>
  );
}

export function OnboardingPage({ onComplete }) {
  const [stepIdx, setStepIdx] = useState(0);
  const step = ONBOARDING_STEPS[stepIdx];
  const isLast = stepIdx === ONBOARDING_STEPS.length - 1;
  const StepIcon = step.Icon;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9998,
        background: 'radial-gradient(ellipse at top, #171530 0%, #090812 72%)',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '28px 20px 28px',
        overflowY: 'auto',
      }}
    >
      {/* Top bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', maxWidth: 460, width: '100%', margin: '0 auto' }}>
        <span
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: '#c084fc',
            background: 'rgba(139, 92, 246, 0.16)',
            border: '1px solid rgba(139, 92, 246, 0.3)',
            padding: '5px 12px',
            borderRadius: 999,
          }}
        >
          {step.badge}
        </span>
        <button
          type="button"
          onClick={onComplete}
          style={{
            background: 'transparent',
            border: 'none',
            color: '#94a3b8',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            padding: '6px 10px',
          }}
        >
          Skip
        </button>
      </div>

      {/* Main Card */}
      <div
        style={{
          maxWidth: 460,
          width: '100%',
          margin: '20px auto',
          background: 'rgba(255, 255, 255, 0.04)',
          border: '1px solid rgba(255, 255, 255, 0.09)',
          borderRadius: 24,
          padding: '28px 22px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
        }}
      >
        <div
          style={{
            width: 72,
            height: 72,
            borderRadius: 20,
            background: `${step.accent}22`,
            border: `1px solid ${step.accent}55`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 20,
          }}
        >
          <StepIcon size={34} color={step.accent} />
        </div>

        <h2
          style={{
            fontFamily: 'Outfit, sans-serif',
            fontSize: 24,
            fontWeight: 800,
            margin: '0 0 10px',
            color: '#ffffff',
          }}
        >
          {step.title}
        </h2>

        <p
          style={{
            fontSize: 14.5,
            color: '#cbd5e1',
            lineHeight: 1.6,
            margin: '0 0 22px',
          }}
        >
          {step.subtitle}
        </p>

        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10, textAlign: 'left' }}>
          {step.highlights.map((item, idx) => {
            const HighlightIcon = item.icon;
            return (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '12px 14px',
                  borderRadius: 14,
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid rgba(255, 255, 255, 0.06)',
                }}
              >
                <HighlightIcon size={18} color={step.accent} style={{ flexShrink: 0, marginTop: 1 }} />
                <span style={{ fontSize: 13.5, color: '#e2e8f0', lineHeight: 1.45 }}>{item.text}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Dots + Navigation */}
      <div style={{ maxWidth: 460, width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
          {ONBOARDING_STEPS.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              aria-label={`Go to step ${idx + 1}`}
              onClick={() => setStepIdx(idx)}
              style={{
                width: idx === stepIdx ? 24 : 8,
                height: 8,
                borderRadius: 999,
                border: 'none',
                background: idx === stepIdx ? '#8b5cf6' : 'rgba(255,255,255,0.2)',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
            />
          ))}
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          {stepIdx > 0 && (
            <button
              type="button"
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              style={{
                padding: '14px 18px',
                borderRadius: 14,
                border: '1px solid rgba(255,255,255,0.14)',
                background: 'rgba(255,255,255,0.05)',
                color: '#e2e8f0',
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <ArrowLeft size={16} />
              <span>Back</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (isLast) onComplete();
              else setStepIdx((i) => i + 1);
            }}
            style={{
              flex: 1,
              padding: '14px 20px',
              borderRadius: 14,
              border: 'none',
              background: 'linear-gradient(135deg, #8b5cf6 0%, #0ea5e9 100%)',
              color: '#ffffff',
              fontSize: 15,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
            }}
          >
            <span>{isLast ? 'Start Using TreeMind AI' : 'Next'}</span>
            <ArrowRight size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}
