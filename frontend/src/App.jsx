import React, { useState, useEffect, useMemo, useRef } from 'react';
import posthog from 'posthog-js';
import Fuse from 'fuse.js';
import { Capacitor } from '@capacitor/core';
import { SendIntent } from '@mindlib-capacitor/send-intent';
import { App as CapApp } from '@capacitor/app';
import CalendarView from './CalendarView';
import AdminView from './AdminView';
import { LaunchScreen, OnboardingPage } from './OnboardingFlow.jsx';
import { useUI, QueueProgressCard } from './ui.jsx';
import * as db from './services/storage.js';
import { parseToken, verifyToken } from './services/tokenService.js';
import * as playBilling from './services/playBilling.js';
import * as shareService from './services/shareNote.js';
import * as appUpdate from './services/appUpdate.js';
import {
  Folder,
  FolderOpen,
  Search,
  Plus,
  Play,
  Settings,
  Lock,
  X,
  ExternalLink,
  ChevronRight,
  RefreshCw,
  Sliders,
  Shield,
  FileText,
  Edit2,
  Home,
  Camera,
  Grid,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Calendar as CalendarIcon,
  Key,
  Download,
  Upload,
  Trash2,
  ShoppingBag,
  RotateCcw,
  WifiOff,
  AlertTriangle,
  GitBranch,
  Globe,
  StickyNote,
  Bookmark,
  Save,
  Share2,
  Copy,
  FileDown,
  HelpCircle,
  Wallet,
  Layers,
  Filter,
  MessageSquare
} from 'lucide-react';

const NOTE_REVIEW_OPTIONS = [
  { key: 'implemented', label: 'Implemented', className: 'flag-implemented' },
  { key: 'good', label: 'Good', className: 'flag-good' },
  { key: 'bad', label: 'Bad', className: 'flag-bad' },
  { key: 'noLongerNeeded', label: 'No Longer Needed', className: 'flag-noLongerNeeded' },
];

// Capacitor Android: app runs from local assets, needs explicit backend URL
const isCapacitor = Capacitor.isNativePlatform();
const CLOUD_URL = 'https://treemind-ai.vercel.app';
const WEB_APP_VERSION = 'v2.1.6 (Web)';
const PRIVACY_URL = isCapacitor ? `${CLOUD_URL}/privacy.html` : '/privacy.html';
const TERMS_URL = isCapacitor ? `${CLOUD_URL}/terms.html` : '/terms.html';
const PURCHASE_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSc_fMaEkCLeyzSC37D3JwazAQWEn90KiwuqulAFx8jtX3n2BA/viewform';

function base64ToBlob(base64, type = 'image/jpeg') {
  if (!base64) return null;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type });
  } catch (e) {
    console.warn('Failed to convert base64 to Blob:', e);
    return null;
  }
}

function detectSourceTypeFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return 'note';
  const lower = rawUrl.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'youtube';
  if (lower.includes('facebook.com') || lower.includes('fb.watch') || lower.includes('fb.com')) return 'facebook';
  if (lower.includes('instagram.com')) return 'instagram';
  if (lower.includes('github.com')) return 'github';
  if (/^https?:\/\//i.test(rawUrl.trim())) return 'web';
  return 'note';
}

function getNoteSourceInfo(note) {
  const type = note?.sourceType || detectSourceTypeFromUrl(note?.url || '');
  switch (type) {
    case 'youtube':
      return { type, label: 'YouTube', color: '#ba1a1a', Icon: Play, linkLabel: 'Open Video' };
    case 'facebook':
      return { type, label: 'Facebook', color: '#006591', Icon: FileText, linkLabel: 'Open Post' };
    case 'instagram':
      return { type, label: 'Instagram', color: '#db2777', Icon: Camera, linkLabel: 'Open Post' };
    case 'github':
      return { type, label: 'GitHub', color: '#0f172a', Icon: GitBranch, linkLabel: 'Open Repo' };
    case 'web':
      return { type, label: 'Web', color: '#0284c7', Icon: Globe, linkLabel: 'Open Link' };
    default:
      return { type: 'note', label: 'Note', color: '#0ea5e9', Icon: StickyNote, linkLabel: 'Open Link' };
  }
}

function extractBodyFromMarkdown(markdownContent = '') {
  return String(markdownContent)
    .replace(/^---[\s\S]*?---\n*/, '')
    .replace(/<!-- CHAT_HISTORY_JSON:[\s\S]*?-->/g, '')
    .trim();
}

function buildFrontmatter({ title, url, sourceType, dateFormatted, tags, categoryPath }) {
  const safeTitle = String(title || 'Untitled Note').replace(/"/g, '\\"');
  const lines = [
    '---',
    `title: "${safeTitle}"`,
    ...(url ? [`source: ${url}`] : []),
    `source_type: ${sourceType || 'note'}`,
    `date_processed: ${dateFormatted}`,
    `tags: ${JSON.stringify(tags || [])}`,
    `category: "${(categoryPath || ['General']).join(' / ')}"`,
    '---',
    '',
    '',
  ];
  return lines.join('\n');
}

function buildManualNoteRecord({ title, url = '', body = '', folder = '', tagsInput = '' }) {
  const cleanUrl = url.trim();
  const inferredTitle = title.trim() || (cleanUrl ? cleanUrl.replace(/^https?:\/\/(www\.)?/i, '').slice(0, 60) : 'Untitled Note');
  const categoryPath = folder
    ? folder.split('/').map(s => s.trim()).filter(Boolean).slice(0, 2)
    : ['General'];
  const finalPath = categoryPath.length > 0 ? categoryPath : ['General'];
  const tags = tagsInput
    ? tagsInput.split(',').map(t => t.trim()).filter(Boolean)
    : [];
  const sourceType = detectSourceTypeFromUrl(cleanUrl);
  const dateFormatted = new Date().toISOString().replace('T', ' ').substring(0, 16);
  const slug = inferredTitle.replace(/[^a-zA-Z0-9\s-]/g, '_').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'note';
  const noteId = `${slug}_${Math.floor(Date.now() / 1000)}_${Math.random().toString(36).slice(2, 6)}`;
  const cleanBody = body.trim() || (cleanUrl ? `Saved reference link: [${cleanUrl}](${cleanUrl})` : '');
  const snippetSource = cleanBody.replace(/[#*`>[\]]/g, '').replace(/\s+/g, ' ').trim();
  const snippet = snippetSource ? snippetSource.slice(0, 150) + (snippetSource.length > 150 ? '...' : '') : cleanUrl || 'Personal note';
  const markdownContent = buildFrontmatter({
    title: inferredTitle,
    url: cleanUrl,
    sourceType,
    dateFormatted,
    tags,
    categoryPath: finalPath,
  }) + cleanBody;

  return {
    id: noteId,
    title: inferredTitle,
    url: cleanUrl,
    sourceType,
    tags,
    categoryPath: finalPath,
    snippet,
    dateProcessed: dateFormatted,
    markdownContent,
    thumbnailUrl: '',
    displayUrl: '',
    filePath: `local/${finalPath.join('/')}/${noteId}.md`,
  };
}

// ── Admin Login Form (standalone page component) ──
function AdminLoginForm({ apiUrl, onSuccess, onBack }) {
  const [pwd, setPwd] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!pwd) return;
    setLoading(true); setError('');
    fetch(`${apiUrl}/api/admin/diagnostics`, { headers: { 'x-admin-password': pwd } })
      .then(r => {
        if (r.ok) onSuccess(pwd);
        else setError('Invalid admin password');
      })
      .catch(() => setError('Connection failed'))
      .finally(() => setLoading(false));
  };

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <input type="password" placeholder="Admin Password" value={pwd} onChange={e => setPwd(e.target.value)}
        required style={{
          width: '100%', padding: '12px 16px', borderRadius: 8, border: '1px solid var(--border-color)',
          background: 'var(--bg-deep)', fontSize: 14, outline: 'none', boxSizing: 'border-box',
          textAlign: 'center'
        }} />
      {error && <p style={{ color: '#ef4444', fontSize: 12, margin: 0 }}>{error}</p>}
      <button type="submit" className="action-btn" disabled={loading}
        style={{ width: '100%', justifyContent: 'center', opacity: loading ? 0.6 : 1 }}>
        {loading ? 'Verifying...' : <><Shield size={14} style={{ marginRight: 6 }} /> Enter Admin</>}
      </button>
      <button type="button" onClick={onBack}
        style={{
          background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)',
          fontSize: 13, padding: '4px 0', marginTop: 4
        }}>
        ← Back to App
      </button>
    </form>
  );
}

export default function App() {
  const { toast, confirmDialog } = useUI();

  // Local Device Lock State (optional local PIN, zero remote auth)
  const [savedLocalPin, setSavedLocalPin] = useState('');
  const [isUnlocked, setIsUnlocked] = useState(true);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');

  // App Data State
  const [notes, setNotes] = useState([]);
  const [queue, setQueue] = useState([]);
  const [booting, setBooting] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeCategory, setActiveCategory] = useState(null); // { root: string, sub: string | null }
  const [dashboardView, setDashboardView] = useState('grid'); // 'grid' or 'calendar'
  const [selectedDate, setSelectedDate] = useState(null);
  const [expandedCategories, setExpandedCategories] = useState({}); // { [root]: boolean }
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'implemented' | 'not_implemented' | 'good' | 'bad' | 'no_longer_needed' | custom key
  const [customFilters, setCustomFilters] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('treemind_custom_filters') || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const [showAddFilterModal, setShowAddFilterModal] = useState(false);
  const [newFilterLabel, setNewFilterLabel] = useState('');
  const allReviewOptions = useMemo(() => [...NOTE_REVIEW_OPTIONS, ...customFilters], [customFilters]);
  const [forcedUpdateInfo, setForcedUpdateInfo] = useState(null);
  const [feedbackCategory, setFeedbackCategory] = useState('feedback');
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [feedbackEmail, setFeedbackEmail] = useState('');
  const [feedbackScreenshot, setFeedbackScreenshot] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackSent, setFeedbackSent] = useState(false);
  const feedbackFileRef = useRef(null);
  
  // Profile & Credit Balance State
  const [profileName, setProfileName] = useState(() => localStorage.getItem('tm_profile_name') || '');
  const [profilePlatforms, setProfilePlatforms] = useState(() => {
    try {
      const saved = localStorage.getItem('tm_profile_platforms');
      return saved ? JSON.parse(saved) : { youtube: true, instagram: true, tiktok: true };
    } catch {
      return { youtube: true, instagram: true, tiktok: true };
    }
  });
  const [profileSavedFlash, setProfileSavedFlash] = useState(false);

  const [creditBalance, setCreditBalance] = useState({
    total: 20,
    used: 0,
    remaining: 20,
    freeLimit: 20,
    freeUsed: 0,
    purchasedCredits: 0,
    isUnlimited: false,
  });
  const [redeemCode, setRedeemCode] = useState('');
  const [redeemingToken, setRedeemingToken] = useState(false);
  const [storeProducts, setStoreProducts] = useState(() =>
    playBilling.PLAY_PRODUCTS.map((p) => ({ ...p, priceString: p.fallbackPrice, storeLoaded: false }))
  );
  const [purchasingSku, setPurchasingSku] = useState('');
  const [restoringPurchases, setRestoringPurchases] = useState(false);
  const [showPromoCode, setShowPromoCode] = useState(false);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
  const [showLaunch, setShowLaunch] = useState(true);
  const [showOnboarding, setShowOnboarding] = useState(() => localStorage.getItem('treemind_onboarding_done') !== '1');
  const completeOnboarding = () => {
    localStorage.setItem('treemind_onboarding_done', '1');
    setShowOnboarding(false);
  };
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const importInputRef = useRef(null);
  
  // URL Input State
  const [newUrl, setNewUrl] = useState('');
  const [depth, setDepth] = useState('Detailed Notes');

  // Modal State
  const [selectedNote, setSelectedNote] = useState(null);
  const [noteContent, setNoteContent] = useState('');
  const [loadingNote, setLoadingNote] = useState(false);
  const [chatTab, setChatTab] = useState('details'); // 'details' | 'chat'
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingMessage, setSendingMessage] = useState(false);
  
  // Settings State (persisted on device in IndexedDB)
  const [showSettings, setShowSettings] = useState(false);
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [geminiKey, setGeminiKey] = useState('');
  const [geminiBackupKey, setGeminiBackupKey] = useState('');
  const [nvidiaKey, setNvidiaKey] = useState('');
  const [nvidiaBackupKey, setNvidiaBackupKey] = useState('');
  const [apifyToken, setApifyToken] = useState('');
  const [newLocalPin, setNewLocalPin] = useState('');
  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem('treemind_server_url') || '');
  const API_URL = useMemo(() => {
    if (serverUrl) return serverUrl.replace(/\/$/, '');
    if (isCapacitor) return CLOUD_URL;
    return ''; // In dev, Vite proxy forwards /api → backend
  }, [serverUrl]);


  const [settingsStatus, setSettingsStatus] = useState('');

  // Queue Processing Progress State (replaces terminal log console)
  const [showProgressModal, setShowProgressModal] = useState(false);
  const [queueProgress, setQueueProgress] = useState({
    total: 0,
    current: 0,
    currentUrl: '',
    stageIndex: 0,
    statusText: '',
    percent: 0,
    completedCount: 0,
    failedCount: 0,
  });
  const [isIngesting, setIsIngesting] = useState(false);
  const [isQueueing, setIsQueueing] = useState(false); // guards the queue-add button against double submits

  // Metadata Editor State
  const [isEditingMeta, setIsEditingMeta] = useState(false);
  const [editCategorySelect, setEditCategorySelect] = useState('');
  const [newMainCategory, setNewMainCategory] = useState('');
  const [newSubCategory, setNewSubCategory] = useState('');
  const [editTagsInput, setEditTagsInput] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
  const [mobileTab, setMobileTab] = useState('home'); // 'home', 'folders', 'queue', 'profile'
  const [showIngestForm, setShowIngestForm] = useState(false);
  const [showNoteComposer, setShowNoteComposer] = useState(false);
  const [useApifyForWeb, setUseApifyForWeb] = useState(false);
  const [ingestFolder, setIngestFolder] = useState('');
  const [newIngestFolder, setNewIngestFolder] = useState('');

  // Manual Note Composer State
  const [noteTitle, setNoteTitle] = useState('');
  const [noteUrl, setNoteUrl] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [noteFolder, setNoteFolder] = useState('');
  const [newNoteFolder, setNewNoteFolder] = useState('');
  const [noteTags, setNoteTags] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // In-place Note Content Editor State (inside Note Modal)
  const [isEditingContent, setIsEditingContent] = useState(false);
  const [editNoteTitle, setEditNoteTitle] = useState('');
  const [editNoteUrl, setEditNoteUrl] = useState('');
  const [editNoteBody, setEditNoteBody] = useState('');
  const [savingNoteContent, setSavingNoteContent] = useState(false);

  const [showShareModal, setShowShareModal] = useState(false);
  const [showNoteShareMenu, setShowNoteShareMenu] = useState(false);
  const [shareIncludeChat, setShareIncludeChat] = useState(false);
  const [sharedNoteView, setSharedNoteView] = useState(null);
  const [savingSharedNote, setSavingSharedNote] = useState(false);
  const [shareFolder, setShareFolder] = useState(''); // "" = Auto
  const [newShareFolder, setNewShareFolder] = useState('');
  const [shareUserNote, setShareUserNote] = useState('');
  const [urlQueued, setUrlQueued] = useState(false); // brief success flash after queuing
  const [showAllNotes, setShowAllNotes] = useState(false);
  const [editingCategoryPath, setEditingCategoryPath] = useState(null); // e.g. [root] or [root, sub]
  const [renameInputValue, setRenameInputValue] = useState('');
  const [appVersion, setAppVersion] = useState(() => (isCapacitor ? '' : WEB_APP_VERSION));
  
  const lastIntentUrlRef = useRef('');
  const thumbnailObjectUrlsRef = useRef(new Map());

  // Custom Share UI Accordion States
  const [isFolderSelectorOpen, setIsFolderSelectorOpen] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState({});

  // Admin Dashboard State — web-only route (#admin or ?admin=1), never shown in consumer Android UI
  // 'app' = normal local-first app, 'admin-login' = admin password page, 'admin' = admin dashboard
  const [viewMode, setViewMode] = useState(() => {
    if (!isCapacitor && typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (window.location.hash === '#admin' || params.get('admin') === '1') {
        return 'admin-login';
      }
    }
    return 'app';
  });
  const [adminPassword, setAdminPassword] = useState('');

  // Network connectivity status + web hash admin listener
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const onHashChange = () => {
      if (!isCapacitor && window.location.hash === '#admin') {
        setViewMode((prev) => (prev === 'admin' ? 'admin' : 'admin-login'));
      }
      if (window.location.hash.startsWith('#share=')) {
        shareService.decodeSharePayload(window.location.hash).then((decoded) => {
          if (decoded) setSharedNoteView(decoded);
        });
      }
    };
    window.addEventListener('hashchange', onHashChange);
    if (typeof window !== 'undefined' && window.location.hash.startsWith('#share=')) {
      shareService.decodeSharePayload(window.location.hash).then((decoded) => {
        if (decoded) setSharedNoteView(decoded);
      });
    }

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  // Load Google Play Billing products on Android
  useEffect(() => {
    if (isCapacitor) {
      playBilling.fetchStoreProducts().then(setStoreProducts).catch(() => {});
    }
  }, []);

  // Listen for Android Share Intents (e.g. from Instagram/YouTube)
  useEffect(() => {
    if (isCapacitor) {
      const handleIntent = async () => {
        try {
          const result = await SendIntent.checkSendIntentReceived();
          if (result) {
            // Instagram often shares text like "Check this out! https://..."
            // Or just a raw URL.
            const sharedText = result.text || result.url || result.title || '';
            const urlMatch = sharedText.match(/(https?:\/\/[^\s]+)/);
            const extractedUrl = (urlMatch && urlMatch[0]) ? urlMatch[0] : sharedText;

            if (!extractedUrl || extractedUrl === lastIntentUrlRef.current) return;
            lastIntentUrlRef.current = extractedUrl;

            setNewUrl(extractedUrl);
            setShowShareModal(true);
          }
        } catch (err) {
          console.error("Failed to check send intent", err);
        }
      };

      // Check initially when the app opens
      handleIntent();

      // Listen for intents if the app is already open in the background
      window.addEventListener('sendIntentReceived', handleIntent);
      
      const stateChangeListener = CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          handleIntent();
          appUpdate.checkForcedAppUpdate().then((res) => {
            if (res?.updateRequired) setForcedUpdateInfo(res);
          });
        }
      });

      appUpdate.checkForcedAppUpdate().then((res) => {
        if (res?.updateRequired) setForcedUpdateInfo(res);
      });

      CapApp.getInfo().then(info => {
        setAppVersion(`v${info.version} (Build ${info.build})`);
      });

      return () => {
        window.removeEventListener('sendIntentReceived', handleIntent);
        stateChangeListener.then(listener => listener.remove());
      };
    }
  }, []);

  // Boot local-first storage on mount (zero remote auth required)
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await db.initDB();
        const settings = await db.getAllSettings();
        if (!mounted) return;
        if (settings.geminiKey) setGeminiKey(settings.geminiKey);
        if (settings.geminiBackupKey) setGeminiBackupKey(settings.geminiBackupKey);
        if (settings.nvidiaKey) setNvidiaKey(settings.nvidiaKey);
        if (settings.nvidiaBackupKey) setNvidiaBackupKey(settings.nvidiaBackupKey);
        if (settings.apifyToken) setApifyToken(settings.apifyToken);
        if (settings.serverUrl) {
          setServerUrl(settings.serverUrl);
          localStorage.setItem('treemind_server_url', settings.serverUrl);
        }
        if (settings.profileName) setProfileName(settings.profileName);
        if (settings.profilePlatforms) setProfilePlatforms(settings.profilePlatforms);
        if (settings.localPin) {
          setSavedLocalPin(settings.localPin);
          setIsUnlocked(false);
        } else {
          setIsUnlocked(true);
        }
        await fetchData();
      } catch (e) {
        console.error('Boot initialization failed:', e);
        setBooting(false);
      }
    })();
    return () => {
      mounted = false;
      for (const objUrl of thumbnailObjectUrlsRef.current.values()) {
        try { URL.revokeObjectURL(objUrl); } catch (_) {}
      }
      thumbnailObjectUrlsRef.current.clear();
    };
  }, []);

  const handleUnlockPin = (e) => {
    e.preventDefault();
    if (pinInput === savedLocalPin) {
      setIsUnlocked(true);
      setPinError('');
      setPinInput('');
    } else {
      setPinError('Incorrect local PIN.');
    }
  };

  const handleLockVault = () => {
    if (!savedLocalPin) {
      toast('Set a Local Device PIN in Settings first to lock the vault.', 'info');
      setShowSettings(true);
      return;
    }
    setIsUnlocked(false);
    setPinInput('');
    setPinError('');
  };

  // Fetch Notes, Queue & Credits directly from local IndexedDB
  const fetchData = async () => {
    setRefreshing(true);
    try {
      const [notesData, queueData, balance] = await Promise.all([
        db.getNotes(),
        db.getAllQueueItems(),
        db.getCreditBalance(),
      ]);
      setNotes(notesData);
      setQueue(
        queueData.map((q) => ({
          ...q,
          processed: q.status === 'completed',
          failed: q.status === 'failed',
          addedTime: q.addedAt ? q.addedAt.replace('T', ' ').substring(0, 16) : '',
          processedTime: q.processedAt ? q.processedAt.replace('T', ' ').substring(0, 16) : '',
        }))
      );
      setCreditBalance(balance);
    } catch (e) {
      console.error('Error reading local IndexedDB data:', e);
    } finally {
      setRefreshing(false);
      setBooting(false);
    }
  };
  // Chatbot logic functions (local chat storage + stateless /api/chat LLM)
  const fetchChatHistory = async (noteId) => {
    try {
      const messages = await db.getChatHistory(noteId);
      setChatMessages(messages || []);
    } catch (e) {
      console.error('Failed to fetch local chat history:', e);
    }
  };

  const handleSendMessage = async (e) => {
    if (e) e.preventDefault();
    const text = chatInput.trim();
    if (!text || !selectedNote) return;

    const existingHistory = await db.getChatHistory(selectedNote.id);
    setChatMessages(prev => [...prev, { role: 'user', content: text }]);
    setChatInput('');
    setSendingMessage(true);

    try {
      const rawMarkdown = selectedNote.markdownContent || noteContent || '';
      const cleanBody = rawMarkdown
        .replace(/^---[\s\S]*?---\n*/, '')
        .replace(/<!-- CHAT_HISTORY_JSON:[\s\S]*?-->/g, '')
        .trim();

      const secHeaders = await playBilling.getRequestSecurityHeaders(API_URL);
      const res = await fetch(`${API_URL}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Bypass-Tunnel-Reminder': 'true',
          ...secHeaders,
        },
        body: JSON.stringify({
          noteSummary: cleanBody,
          message: text,
          history: existingHistory,
          geminiKey: geminiKey || undefined,
          geminiBackupKey: geminiBackupKey || undefined,
          nvidiaKey: nvidiaKey || undefined,
          nvidiaBackupKey: nvidiaBackupKey || undefined,
        })
      });

      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          await db.setChatHistory(selectedNote.id, data.messages || []);
          setChatMessages(data.messages || []);
        } else {
          toast(data.error || 'Failed to send message', 'error');
        }
      } else {
        const errText = await res.text();
        let parsedErr = errText;
        try {
          const errJson = JSON.parse(errText);
          parsedErr = errJson.error || errText;
        } catch (_) {}
        toast(parsedErr, 'error');
      }
    } catch (err) {
      toast('Network error: ' + err.message, 'error');
    } finally {
      setSendingMessage(false);
    }
  };

  const handleResetChat = async () => {
    if (!selectedNote) return;
    confirmDialog('Are you sure you want to reset and clear the chat history for this summary?', {
      danger: true,
      confirmLabel: 'Reset Chat',
      onConfirm: async () => {
        setSendingMessage(true);
        try {
          await db.clearChatHistory(selectedNote.id);
          setChatMessages([]);
          toast('Chat history cleared.', 'success');
        } catch (err) {
          toast('Failed to clear chat: ' + err.message, 'error');
        } finally {
          setSendingMessage(false);
        }
      }
    });
  };

  // Load specific note content directly from IndexedDB
  const loadNoteContent = async (note) => {
    setLoadingNote(true);
    setSelectedNote(note);
    setNoteContent('');
    setChatTab('details');
    setChatMessages([]);
    setChatInput('');
    fetchChatHistory(note.id);

    posthog.capture('note_viewed', { 
      noteId: note.id, 
      title: note.title, 
      categoryPath: note.categoryPath 
    });
    
    // Initialize metadata & content editor states
    setIsEditingMeta(false);
    setIsEditingContent(false);
    setShowNoteShareMenu(false);
    setShareIncludeChat(false);
    setEditCategorySelect(note.categoryPath ? note.categoryPath.join(' / ') : 'General');
    setEditTagsInput(note.tags ? note.tags.join(', ') : '');
    setNewMainCategory('');
    setNewSubCategory('');
    setEditNoteTitle(note.title || '');
    setEditNoteUrl(note.url || '');

    try {
      const freshNote = (await db.getNoteById(note.id)) || note;
      setSelectedNote(freshNote);
      const cleanContent = extractBodyFromMarkdown(freshNote.markdownContent || '');
      setNoteContent(cleanContent);
      setEditNoteTitle(freshNote.title || '');
      setEditNoteUrl(freshNote.url || '');
      setEditNoteBody(cleanContent);
    } catch (e) {
      setNoteContent('Error reading local note: ' + e.message);
    } finally {
      setLoadingNote(false);
    }
  };

  // Add URL to local IndexedDB Queue
  const handleAddToQueue = async (e, folderOverride = null) => {
    if (e) e.preventDefault();
    if (!newUrl || isQueueing) return;

    const latestBalance = await db.getCreditBalance();
    setCreditBalance(latestBalance);
    if (!latestBalance.isUnlimited && latestBalance.remaining <= 0) {
      toast('No summary credits remaining! Redeem a package token or check Credits & Backup.', 'error');
      return;
    }

    const resolvedFolder = folderOverride !== null
      ? folderOverride
      : (ingestFolder === '__create_new__' ? newIngestFolder.trim() : ingestFolder);

    setIsQueueing(true);
    try {
      const saved = await db.addToQueue({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        url: newUrl.trim(),
        depth,
        folder: resolvedFolder || '',
        userNote: shareUserNote || '',
        useApify: Boolean(useApifyForWeb),
        addedAt: new Date().toISOString(),
        status: 'pending',
      });

      if (saved) {
        setUrlQueued(true);
        posthog.capture('video_queued', { url: newUrl, depth });
        toast('URL added to local queue.', 'success');
        setTimeout(() => { setUrlQueued(false); setNewUrl(''); setShareUserNote(''); fetchData(); }, 1200);
      } else {
        toast('Failed to save URL to local queue.', 'error');
      }
    } catch (e) {
      toast('Error: ' + e.message, 'error');
    } finally {
      setIsQueueing(false);
    }
  };

  // Quick-save a URL (e.g. GitHub repo or article) directly as a local note without AI or credits
  const handleQuickSaveUrl = async (folderOverride = null) => {
    const trimmedUrl = newUrl.trim();
    if (!trimmedUrl) {
      toast('Please enter a URL to quick save.', 'error');
      return;
    }
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        toast('Only http:// and https:// URLs can be saved.', 'error');
        return;
      }
    } catch {
      toast('Please enter a valid URL (including https://).', 'error');
      return;
    }

    const resolvedFolder = folderOverride !== null
      ? folderOverride
      : (ingestFolder === '__create_new__' ? newIngestFolder.trim() : ingestFolder);

    setSavingNote(true);
    try {
      let defaultTitle = trimmedUrl.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
      if (trimmedUrl.toLowerCase().includes('github.com')) {
        const ghParts = new URL(trimmedUrl).pathname.split('/').filter(Boolean);
        if (ghParts.length >= 2) {
          defaultTitle = `${ghParts[0]}/${ghParts[1]}`;
        }
      }

      const body = shareUserNote.trim()
        ? `${shareUserNote.trim()}\n\nReference: [${trimmedUrl}](${trimmedUrl})`
        : `Saved link: [${trimmedUrl}](${trimmedUrl})`;

      const noteRecord = buildManualNoteRecord({
        title: defaultTitle,
        url: trimmedUrl,
        body,
        folder: resolvedFolder || (trimmedUrl.toLowerCase().includes('github.com') ? 'Development / GitHub' : 'Bookmarks'),
        tagsInput: trimmedUrl.toLowerCase().includes('github.com') ? 'github, repo' : 'bookmark',
      });

      const saved = await db.saveNote(noteRecord);
      if (saved) {
        toast('Saved link as note (0 credits used).', 'success');
        setNewUrl('');
        setShareUserNote('');
        setIngestFolder('');
        setNewIngestFolder('');
        setShowIngestForm(false);
        setShowShareModal(false);
        await fetchData();
      } else {
        toast('Failed to save note locally.', 'error');
      }
    } catch (err) {
      toast('Error saving note: ' + err.message, 'error');
    } finally {
      setSavingNote(false);
    }
  };

  // Save a standalone manual note (Write Note mode) directly to IndexedDB (0 credits)
  const handleSaveManualNote = async (e) => {
    e.preventDefault();
    if (!noteTitle.trim() && !noteBody.trim() && !noteUrl.trim()) {
      toast('Add a title, note content, or link before saving.', 'error');
      return;
    }

    const cleanUrl = noteUrl.trim();
    if (cleanUrl) {
      try {
        const parsed = new URL(cleanUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          toast('Reference link must start with http:// or https://.', 'error');
          return;
        }
      } catch {
        toast('Reference link is not a valid URL (include https://).', 'error');
        return;
      }
    }

    const resolvedFolder = noteFolder === '__create_new__' ? newNoteFolder.trim() : noteFolder;
    setSavingNote(true);
    try {
      const noteRecord = buildManualNoteRecord({
        title: noteTitle,
        url: cleanUrl,
        body: noteBody,
        folder: resolvedFolder,
        tagsInput: noteTags,
      });

      const saved = await db.saveNote(noteRecord);
      if (saved) {
        toast('Note saved locally on device!', 'success');
        setNoteTitle('');
        setNoteUrl('');
        setNoteBody('');
        setNoteFolder('');
        setNewNoteFolder('');
        setNoteTags('');
        setShowNoteComposer(false);
        await fetchData();
      } else {
        toast('Failed to save note locally.', 'error');
      }
    } catch (err) {
      toast('Error saving note: ' + err.message, 'error');
    } finally {
      setSavingNote(false);
    }
  };

  // Save in-place edits to an existing note's title, link, and markdown body
  const handleSaveNoteContent = async (e) => {
    e.preventDefault();
    if (!selectedNote) return;

    const cleanTitle = editNoteTitle.trim() || selectedNote.title || 'Untitled Note';
    const cleanUrl = editNoteUrl.trim();
    if (cleanUrl) {
      try {
        const parsed = new URL(cleanUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          toast('Source URL must start with http:// or https://.', 'error');
          return;
        }
      } catch {
        toast('Source URL must be a valid http(s) URL.', 'error');
        return;
      }
    }

    setSavingNoteContent(true);
    try {
      const nextSourceType = cleanUrl
        ? (selectedNote.sourceType && selectedNote.sourceType !== 'note' ? selectedNote.sourceType : detectSourceTypeFromUrl(cleanUrl))
        : 'note';
      const dateFormatted = selectedNote.dateProcessed || new Date().toISOString().replace('T', ' ').substring(0, 16);
      const nextMarkdown = buildFrontmatter({
        title: cleanTitle,
        url: cleanUrl,
        sourceType: nextSourceType,
        dateFormatted,
        tags: selectedNote.tags || [],
        categoryPath: selectedNote.categoryPath || ['General'],
      }) + editNoteBody;

      const snippetText = editNoteBody.replace(/[#*`>[\]]/g, '').replace(/\s+/g, ' ').trim();
      const nextSnippet = snippetText ? snippetText.slice(0, 150) + (snippetText.length > 150 ? '...' : '') : (cleanUrl || selectedNote.snippet || '');

      const updated = await db.updateNote(selectedNote.id, {
        title: cleanTitle,
        url: cleanUrl,
        sourceType: nextSourceType,
        markdownContent: nextMarkdown,
        snippet: nextSnippet,
      });

      if (updated) {
        setSelectedNote(updated);
        setNoteContent(editNoteBody);
        setIsEditingContent(false);
        toast('Note changes saved locally.', 'success');
        await fetchData();
      } else {
        toast('Failed to save note changes.', 'error');
      }
    } catch (err) {
      toast('Error saving changes: ' + err.message, 'error');
    } finally {
      setSavingNoteContent(false);
    }
  };

  const handleRemoveQueueItem = async (id) => {
    await db.removeFromQueue(id);
    await fetchData();
    toast('Removed item from queue.', 'success');
  };

  const handleRetryQueueItem = async (id) => {
    await db.retryQueueItem(id);
    await fetchData();
    toast('Item moved back to pending queue.', 'info');
  };

  const handlePurchaseProduct = async (productId) => {
    if (!isCapacitor) {
      toast('In-app purchases are available in the Android app on Google Play.', 'info');
      return;
    }
    setPurchasingSku(productId);
    try {
      const result = await playBilling.purchasePlayProduct(productId, API_URL);
      await fetchData();
      posthog.capture('iap_purchase_completed', { productId, amount: result.amount });
      const label = result.amount === 'UNL' ? 'Unlimited Summaries Pass' : `${result.amount} summary credits`;
      toast(`Purchase verified! Added ${label} to your device.`, 'success');
    } catch (err) {
      if (err?.code === 'USER_CANCELED') {
        toast('Purchase canceled.', 'info');
      } else {
        toast(err?.message || 'Purchase failed. Please try again.', 'error');
      }
    } finally {
      setPurchasingSku('');
    }
  };

  const handleRestorePurchases = async () => {
    if (!isCapacitor) return;
    setRestoringPurchases(true);
    try {
      const { restoredCount } = await playBilling.restorePlayPurchases(API_URL);
      await fetchData();
      if (restoredCount > 0) {
        toast(`Restored ${restoredCount} purchase${restoredCount > 1 ? 's' : ''}!`, 'success');
      } else {
        toast('No new active purchases found to restore.', 'info');
      }
    } catch (err) {
      toast(err?.message || 'Could not restore purchases.', 'error');
    } finally {
      setRestoringPurchases(false);
    }
  };

  // Trigger Stateless Extraction for Pending Local Queue Items
  const triggerIngestion = async () => {
    if (!isOnline) {
      toast('You appear to be offline. Connect to the internet to summarize links.', 'error');
      return;
    }

    const balance = await db.getCreditBalance();
    setCreditBalance(balance);
    if (!balance.isUnlimited && balance.remaining <= 0) {
      toast('No summary credits left! Upgrade or redeem a code in Credits & Backup to continue.', 'error');
      setMobileTab('profile');
      return;
    }

    const pendingItems = await db.getPendingQueueItems();
    if (pendingItems.length === 0) {
      toast('No pending URLs in your queue.', 'info');
      return;
    }

    const totalItems = pendingItems.length;
    setIsIngesting(true);
    setShowProgressModal(true);
    setQueueProgress({
      total: totalItems,
      current: 1,
      currentUrl: pendingItems[0].url,
      stageIndex: 0,
      statusText: 'Starting queue processing...',
      percent: 4,
      completedCount: 0,
      failedCount: 0,
    });
    posthog.capture('queue_ingestion_started');

    const existingCats = Array.from(
      new Set(
        notes
          .filter(n => n.categoryPath && n.categoryPath.length > 0)
          .map(n => n.categoryPath.join(' / '))
      )
    );

    let processedSuccess = 0;
    let processedFailed = 0;

    const updateProgressFromLine = (line, idx, url) => {
      let stageIndex = 0;
      let stageWeight = 0.2;
      let statusText = 'Fetching link & metadata...';

      if (line.includes('[LLM]') || line.includes('switching to backup API') || line.includes('next backup key')) {
        stageIndex = 1;
        stageWeight = 0.58;
        if (line.includes('switching to backup API') || line.includes('next backup key')) {
          statusText = 'Primary AI busy — switching to backup API...';
        } else if (line.includes('NVIDIA')) {
          statusText = 'Synthesizing note with NVIDIA backup AI...';
        } else {
          statusText = 'Analyzing content with AI...';
        }
      } else if (line.includes('Downloading thumbnail') || line.includes('Extraction complete') || line.includes('[Device]')) {
        stageIndex = 2;
        stageWeight = 0.88;
        statusText = 'Saving note & thumbnail to device...';
      } else if (line.includes('[Apify]') || line.includes('fallback scraper') || line.includes('GitHub repository') || line.includes('Generic webpage')) {
        stageIndex = 0;
        stageWeight = 0.32;
        statusText = 'Extracting source content...';
      } else {
        return;
      }

      const percent = Math.min(99, Math.max(5, Math.round(((idx + stageWeight) / totalItems) * 100)));
      setQueueProgress(prev => ({
        ...prev,
        total: totalItems,
        current: idx + 1,
        currentUrl: url,
        stageIndex,
        statusText,
        percent: Math.max(prev.percent, percent),
      }));
    };

    try {
      const secHeaders = await playBilling.getRequestSecurityHeaders(API_URL);

      for (let idx = 0; idx < pendingItems.length; idx++) {
        const item = pendingItems[idx];

        const currentBalance = await db.getCreditBalance();
        if (!currentBalance.isUnlimited && currentBalance.remaining <= 0) {
          toast('Credits exhausted! Get more credits in Credits & Backup to process remaining items.', 'error');
          break;
        }

        setQueueProgress({
          total: totalItems,
          current: idx + 1,
          currentUrl: item.url,
          stageIndex: 0,
          statusText: 'Fetching link & metadata...',
          percent: Math.max(5, Math.round(((idx + 0.12) / totalItems) * 100)),
          completedCount: processedSuccess,
          failedCount: processedFailed,
        });

        try {
          const res = await fetch(`${API_URL}/api/extract`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Bypass-Tunnel-Reminder': 'true',
              ...secHeaders,
            },
            body: JSON.stringify({
              url: item.url,
              depth: item.depth || 'Detailed Notes',
              existingCategories: existingCats,
              geminiKey: geminiKey || undefined,
              geminiBackupKey: geminiBackupKey || undefined,
              nvidiaKey: nvidiaKey || undefined,
              nvidiaBackupKey: nvidiaBackupKey || undefined,
              apifyToken: apifyToken || undefined,
              folder: item.folder || undefined,
              userNote: item.userNote || undefined,
              useApify: Boolean(item.useApify),
            })
          });

          if (!res.ok) {
            const errMsg = await res.text();
            let parsedErr = errMsg;
            try { parsedErr = JSON.parse(errMsg).error || errMsg; } catch (_) {}
            throw new Error(parsedErr || `HTTP ${res.status}`);
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let done = false;
          let buffer = '';
          let metadata = null;

          while (!done) {
            const { value, done: doneReading } = await reader.read();
            done = doneReading;

            if (value) {
              const textChunk = decoder.decode(value, { stream: !done });
              buffer += textChunk;

              const lines = buffer.split('\n');
              buffer = lines.pop();

              for (const line of lines) {
                if (line.startsWith('__METADATA__:')) {
                  try {
                    metadata = JSON.parse(line.substring(13));
                  } catch (e) {
                    console.error('Failed to parse metadata:', e);
                  }
                } else if (line.trim()) {
                  updateProgressFromLine(line, idx, item.url);
                }
              }
            }
          }

          if (buffer) {
            if (buffer.startsWith('__METADATA__:')) {
              try {
                metadata = JSON.parse(buffer.substring(13));
              } catch (_) {}
            } else if (buffer.trim()) {
              updateProgressFromLine(buffer, idx, item.url);
            }
          }

          if (metadata && metadata.success && metadata.note) {
            const extracted = metadata.note;
            const thumbnailBlob = extracted.thumbnailBase64 ? base64ToBlob(extracted.thumbnailBase64) : null;
            const { thumbnailBase64: _omit, ...restNote } = extracted;
            const noteToSave = {
              ...restNote,
              thumbnailBlob,
              thumbnailUrl: extracted.displayUrl || '',
              filePath: `local/${(extracted.categoryPath || ['General']).join('/')}/${extracted.id}.md`,
            };

            await db.saveNote(noteToSave);
            await db.useCredit();
            await db.markQueueItemCompleted(item.id);
            processedSuccess++;

            const catPathStr = (extracted.categoryPath || []).join(' / ');
            if (catPathStr && !existingCats.includes(catPathStr)) {
              existingCats.push(catPathStr);
            }

            setQueueProgress(prev => ({
              ...prev,
              stageIndex: 2,
              statusText: `Saved "${extracted.title}"`,
              percent: Math.round(((idx + 1) / totalItems) * 100),
              completedCount: processedSuccess,
              failedCount: processedFailed,
            }));
            await fetchData();
          } else {
            const err = metadata ? metadata.error : 'Unknown extraction error (the server may have timed out — try again)';
            await db.markQueueItemFailed(item.id, err);
            processedFailed++;
            setQueueProgress(prev => ({
              ...prev,
              percent: Math.round(((idx + 1) / totalItems) * 100),
              completedCount: processedSuccess,
              failedCount: processedFailed,
            }));
            toast(`Extraction failed: ${err}`, 'error');
            await fetchData();
          }
        } catch (itemErr) {
          await db.markQueueItemFailed(item.id, itemErr.message);
          processedFailed++;
          setQueueProgress(prev => ({
            ...prev,
            percent: Math.round(((idx + 1) / totalItems) * 100),
            completedCount: processedSuccess,
            failedCount: processedFailed,
          }));
          toast(`Failed: ${itemErr.message}`, 'error');
          await fetchData();
        }
      }

      if (processedSuccess > 0) {
        toast(`Saved ${processedSuccess} note${processedSuccess !== 1 ? 's' : ''} to your device!`, 'success');
      }
    } catch (e) {
      toast('Connection error during extraction: ' + e.message, 'error');
    } finally {
      setIsIngesting(false);
      setShowProgressModal(false);
      await fetchData();
    }
  };

  // Redeem Package Token
  const handleRedeemToken = async (e) => {
    if (e) e.preventDefault();
    const code = redeemCode.trim();
    if (!code) return;

    const parsed = parseToken(code);
    if (!parsed.valid) {
      toast(parsed.error || 'Invalid token format.', 'error');
      return;
    }

    setRedeemingToken(true);
    try {
      const alreadyUsed = await db.isTokenRedeemed(parsed.tokenId);
      if (alreadyUsed) {
        toast('This token has already been redeemed on this device.', 'error');
        return;
      }

      const verification = await verifyToken(code, undefined, { apiUrl: API_URL });
      if (!verification.valid) {
        toast(verification.error || 'Token verification failed.', 'error');
        return;
      }

      const added = await db.addCredits(verification.amount, verification.tokenId);
      if (!added) {
        toast('Could not apply credits (token may already be redeemed).', 'error');
        return;
      }

      const updatedBalance = await db.getCreditBalance();
      setCreditBalance(updatedBalance);
      setRedeemCode('');
      const label = verification.amount === Infinity ? 'Unlimited' : `${verification.amount} summaries`;
      toast(`Success! Unlocked ${label}.`, 'success');
    } catch (err) {
      toast('Verification error: ' + err.message, 'error');
    } finally {
      setRedeemingToken(false);
    }
  };

  // Export & Import Local Vault Data
  const handleExportData = async () => {
    try {
      const data = await db.exportAllData();
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `treemind-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Backup exported successfully!', 'success');
    } catch (e) {
      toast('Export failed: ' + e.message, 'error');
    }
  };

  const handleImportData = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const ok = await db.importData(parsed);
      if (ok) {
        await fetchData();
        toast('Backup imported to this device!', 'success');
      } else {
        toast('Invalid backup file.', 'error');
      }
    } catch (err) {
      toast('Import failed: ' + err.message, 'error');
    } finally {
      e.target.value = '';
    }
  };

  // Update Local Device Settings/API Keys
  const handleSaveSettings = async (e) => {
    if (e) e.preventDefault();
    setSettingsStatus('');
    
    let cleanedUrl = serverUrl ? serverUrl.trim().replace(/\/$/, '') : '';
    if (cleanedUrl && !/^https?:\/\//i.test(cleanedUrl)) {
      cleanedUrl = 'http://' + cleanedUrl;
    }
    const oldUrl = localStorage.getItem('treemind_server_url') || '';
    if (cleanedUrl) {
      localStorage.setItem('treemind_server_url', cleanedUrl);
    } else {
      localStorage.removeItem('treemind_server_url');
    }
    setServerUrl(cleanedUrl);

    try {
      await Promise.all([
        db.setSetting('serverUrl', cleanedUrl),
        db.setSetting('geminiKey', geminiKey.trim()),
        db.setSetting('geminiBackupKey', geminiBackupKey.trim()),
        db.setSetting('nvidiaKey', nvidiaKey.trim()),
        db.setSetting('nvidiaBackupKey', nvidiaBackupKey.trim()),
        db.setSetting('apifyToken', apifyToken.trim()),
        ...(newLocalPin.trim() ? [db.setSetting('localPin', newLocalPin.trim())] : []),
      ]);
      if (newLocalPin.trim()) {
        setSavedLocalPin(newLocalPin.trim());
        setNewLocalPin('');
      }
      setSettingsStatus('Settings saved locally on device!');
    } catch (err) {
      console.error('Failed to save settings locally:', err);
      setSettingsStatus('Failed to save settings: ' + err.message);
      return;
    }

    if (cleanedUrl !== oldUrl) {
      setSettingsStatus('Server URL changed. Reloading app...');
      setTimeout(() => window.location.reload(), 500);
    } else {
      setTimeout(() => {
        setShowSettings(false);
        setSettingsStatus('');
        fetchData();
      }, 1000);
    }
  };

  // Helper to extract nested categories & note counts
  const categoriesMap = useMemo(() => {
    const map = {};
    notes.forEach(note => {
      const path = note.categoryPath || ['General'];
      const root = path[0] || 'General';
      const sub = path[1] || null;
      if (!map[root]) {
        map[root] = new Set();
      }
      if (sub) {
        map[root].add(sub);
      }
    });
    return map;
  }, [notes]);

  const categoryCounts = useMemo(() => {
    const rootCounts = {};
    const subCounts = {};
    notes.forEach(note => {
      const path = note.categoryPath || ['General'];
      const root = path[0] || 'General';
      const sub = path[1] || null;
      rootCounts[root] = (rootCounts[root] || 0) + 1;
      if (sub) {
        const key = `${root}:::${sub}`;
        subCounts[key] = (subCounts[key] || 0) + 1;
      }
    });
    return { rootCounts, subCounts };
  }, [notes]);

  // Get list of unique existing category paths in tree.json
  const existingCategoryPaths = useMemo(() => {
    const paths = new Set();
    notes.forEach(note => {
      if (note.categoryPath && note.categoryPath.length > 0) {
        paths.add(note.categoryPath.join(' / '));
      }
    });
    return Array.from(paths);
  }, [notes]);

  const handleSaveMetadata = async () => {
    if (!selectedNote) return;
    setSavingMeta(true);
    
    let path = [];
    if (editCategorySelect === 'NEW_CATEGORY') {
      const main = newMainCategory.trim();
      const sub = newSubCategory.trim();
      if (!main) {
        toast('Please specify at least a Main Category name.', 'error');
        setSavingMeta(false);
        return;
      }
      path = sub ? [main, sub] : [main];
    } else {
      path = editCategorySelect.split(' / ').map(p => p.trim());
    }

    const tags = editTagsInput.split(',')
      .map(t => t.trim())
      .filter(t => t.length > 0);

    try {
      const updated = await db.updateNoteMetadata(selectedNote.id, {
        categoryPath: path,
        tags,
      });

      if (updated) {
        setSelectedNote(updated);
        setIsEditingMeta(false);
        toast('Note metadata saved locally.', 'success');
        await fetchData();
      } else {
        toast('Failed to update metadata.', 'error');
      }
    } catch (e) {
      toast('Error updating note: ' + e.message, 'error');
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteNote = async () => {
    if (!selectedNote) return;
    confirmDialog(`Are you sure you want to permanently delete "${selectedNote.title}"?`, {
      danger: true,
      confirmLabel: 'Delete Note',
      onConfirm: async () => {
        setDeletingNote(true);
        try {
          const ok = await db.deleteNote(selectedNote.id);
          await db.clearChatHistory(selectedNote.id);
          if (ok) {
            setSelectedNote(null);
            toast('Note deleted from device.', 'success');
            await fetchData();
          } else {
            toast('Error deleting note.', 'error');
          }
        } catch (e) {
          toast('Error deleting note: ' + e.message, 'error');
        } finally {
          setDeletingNote(false);
        }
      }
    });
  };

  // Category rename happens inline via submitRenameCategory (double-click on a category)

  const submitRenameCategory = async (oldPath, newName) => {
    const trimmed = newName.trim();
    if (!trimmed) {
      toast('Category name cannot be empty.', 'error');
      return;
    }
    if (trimmed === oldPath[oldPath.length - 1]) {
      setEditingCategoryPath(null);
      return; // no change
    }

    const newPath = [...oldPath];
    newPath[newPath.length - 1] = trimmed;

    try {
      const allNotes = await db.getNotes();
      for (const note of allNotes) {
        const cat = note.categoryPath || ['General'];
        const isMatch =
          oldPath.length === 1
            ? cat[0] === oldPath[0]
            : cat[0] === oldPath[0] && cat[1] === oldPath[1];
        if (isMatch) {
          const updatedCat = [...cat];
          updatedCat[oldPath.length - 1] = trimmed;
          await db.updateNoteMetadata(note.id, { categoryPath: updatedCat });
        }
      }

      if (activeCategory && activeCategory.root === oldPath[0]) {
        if (oldPath.length === 1) {
          setActiveCategory({ root: trimmed, sub: activeCategory.sub });
        } else if (oldPath.length === 2 && activeCategory.sub === oldPath[1]) {
          setActiveCategory({ root: activeCategory.root, sub: trimmed });
        }
      }
      await fetchData();
      toast('Category renamed.', 'success');
    } catch (e) {
      toast('Error renaming category: ' + e.message, 'error');
    } finally {
      setEditingCategoryPath(null);
    }
  };

  const toggleCategoryExpand = (root) => {
    setExpandedCategories(prev => ({
      ...prev,
      [root]: !prev[root]
    }));
  };

  // Fuzzy Search Index with Fuse.js
  const fuse = useMemo(() => {
    return new Fuse(notes, {
      keys: ['title', 'tags', 'snippet', 'url', 'markdownContent'],
      threshold: 0.3
    });
  }, [notes]);

  // Filter & Search
  const filteredNotes = useMemo(() => {
    let list = notes;

    // Apply category filter
    if (activeCategory) {
      list = list.filter(note => {
        const path = note.categoryPath || ['General'];
        if (activeCategory.sub) {
          return path[0] === activeCategory.root && path[1] === activeCategory.sub;
        }
        return path[0] === activeCategory.root;
      });
    }

    // Apply search query
    if (searchQuery.trim()) {
      const results = fuse.search(searchQuery);
      list = results.map(r => r.item);
    }

    // Apply review status filter
    if (statusFilter !== 'all') {
      list = list.filter(note => {
        const flags = note.reviewFlags || {};
        if (statusFilter === 'implemented') return Boolean(flags.implemented);
        if (statusFilter === 'not_implemented') return !flags.implemented;
        if (statusFilter === 'good') return Boolean(flags.good);
        if (statusFilter === 'bad') return Boolean(flags.bad);
        if (statusFilter === 'no_longer_needed') return Boolean(flags.noLongerNeeded);
        return Boolean(flags[statusFilter]);
      });
    }

    // Sort newest first (by dateProcessed)
    return list.sort((a, b) => {
      const dateA = a.dateProcessed || '';
      const dateB = b.dateProcessed || '';
      return dateB.localeCompare(dateA);
    });
  }, [notes, activeCategory, searchQuery, statusFilter, fuse]);

  const handleAddCustomFilter = (e) => {
    e?.preventDefault();
    const label = newFilterLabel.trim();
    if (!label) return;
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || `tag_${Date.now()}`;
    const key = `custom_${slug}`;
    if (!allReviewOptions.some((opt) => opt.key === key || opt.label.toLowerCase() === label.toLowerCase())) {
      const next = [...customFilters, { key, label, className: 'flag-implemented' }];
      setCustomFilters(next);
      localStorage.setItem('treemind_custom_filters', JSON.stringify(next));
      setStatusFilter(key);
    }
    setNewFilterLabel('');
    setShowAddFilterModal(false);
    toast(`Added filter "${label}"`, 'success');
  };

  const handleFeedbackScreenshot = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast('Please choose an image under 2 MB.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setFeedbackScreenshot(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitFeedback = async (e) => {
    e.preventDefault();
    if (!feedbackMessage.trim()) {
      toast('Please enter your feedback or feature request.', 'error');
      return;
    }
    setSubmittingFeedback(true);
    try {
      const res = await fetch(`${API_URL}/api/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: feedbackCategory,
          message: feedbackMessage.trim(),
          email: feedbackEmail.trim(),
          screenshotDataUrl: feedbackScreenshot || undefined,
          appVersion: appVersion || WEB_APP_VERSION,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setFeedbackSent(true);
      setFeedbackMessage('');
      setFeedbackScreenshot('');
      toast('Thank you! Feedback submitted.', 'success');
    } catch {
      const subject = encodeURIComponent(`TreeMind AI ${feedbackCategory === 'feature' ? 'Feature Request' : 'Feedback'}`);
      const body = encodeURIComponent(`${feedbackMessage.trim()}\n\nEmail: ${feedbackEmail.trim() || 'N/A'}\nVersion: ${appVersion || WEB_APP_VERSION}`);
      window.open(`mailto:admin@narayanit.com?subject=${subject}&body=${body}`, '_blank');
      setFeedbackSent(true);
      toast('Opened email client to send feedback.', 'success');
    } finally {
      setSubmittingFeedback(false);
    }
  };

  const handleToggleNoteFlag = async (note, flagKey) => {
    if (!note?.id) return;
    const prevFlags = note.reviewFlags || {};
    const nextVal = !prevFlags[flagKey];
    const nextFlags = {
      ...prevFlags,
      [flagKey]: nextVal,
      ...(flagKey === 'good' && nextVal ? { bad: false } : {}),
      ...(flagKey === 'bad' && nextVal ? { good: false } : {}),
    };

    // Optimistic state update
    setNotes(prev => prev.map(n => (n.id === note.id ? { ...n, reviewFlags: nextFlags } : n)));
    setSelectedNote(prev => (prev && prev.id === note.id ? { ...prev, reviewFlags: nextFlags } : prev));

    const updated = await db.updateNote(note.id, { reviewFlags: nextFlags });
    if (!updated) {
      toast('Failed to save note status.', 'error');
      await fetchData();
    }
  };

  const renderNoteReviewCheckboxes = (note, compact = false) => {
    const flags = note?.reviewFlags || {};
    return (
      <div
        className="note-review-strip"
        onClick={(e) => e.stopPropagation()}
        style={compact ? { marginBottom: 10 } : undefined}
      >
        {allReviewOptions.map((opt) => {
          const checked = Boolean(flags[opt.key]);
          return (
            <label
              key={opt.key}
              className={`note-flag-chip ${opt.className} ${checked ? 'checked' : ''}`}
              style={compact ? undefined : { padding: '4px 10px', fontSize: 12 }}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => handleToggleNoteFlag(note, opt.key)}
              />
              <span>{opt.label}</span>
            </label>
          );
        })}
      </div>
    );
  };

  const calendarFilteredNotes = useMemo(() => {
    if (dashboardView !== 'calendar' || !selectedDate) return filteredNotes;
    return filteredNotes.filter(note => {
      if (!note.dateProcessed) return false;
      const dateObj = new Date(note.dateProcessed);
      const dateString = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
      return dateString === selectedDate;
    });
  }, [filteredNotes, dashboardView, selectedDate]);

  // Render Markdown Helper
  const renderMarkdown = (md) => {
    if (!md) return null;

    const escaped = String(md)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const codeBlocks = [];
    const withCodeTokens = escaped.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre style="background:var(--bg-base); border:1px solid var(--border-color); padding:12px 14px; border-radius:6px; overflow-x:auto; font-family:monospace; font-size:0.86em; line-height:1.5; margin:12px 0; color:var(--text-primary);"><code>${code.trimEnd()}</code></pre>`);
      return `__CODE_BLOCK_${idx}__`;
    });

    const linkTokens = [];
    const withLinkTokens = withCodeTokens.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
      const idx = linkTokens.length;
      linkTokens.push(`<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-primary); text-decoration:underline; word-break:break-word;">${label}</a>`);
      return `__LINK_TOKEN_${idx}__`;
    });

    const withAutoLinks = withLinkTokens.replace(/(https?:\/\/[^\s<)]+)/g, (href) => {
      const idx = linkTokens.length;
      linkTokens.push(`<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-primary); text-decoration:underline; word-break:break-word;">${href}</a>`);
      return `__LINK_TOKEN_${idx}__`;
    });

    let formatted = withAutoLinks
      .replace(/^### (.*$)/gim, '<h3 style="color:var(--text-primary); margin:16px 0 8px 0; font-size:1.15rem; font-weight:600;">$1</h3>')
      .replace(/^## (.*$)/gim, '<h2 style="color:var(--text-primary); border-bottom:1px solid var(--border-color); padding-bottom:6px; margin:24px 0 12px 0; font-size:1.35rem; font-weight:600;">$1</h2>')
      .replace(/^# (.*$)/gim, '<h1 style="color:var(--text-primary); margin:28px 0 14px 0; font-size:1.6rem; font-weight:700;">$1</h1>')
      .replace(/\*\*(.*?)\*\*/g, '<strong style="color:var(--accent-primary); font-weight:600;">$1</strong>')
      .replace(/\*(.*?)\*/g, '<em style="color:var(--text-secondary);">$1</em>')
      .replace(/`([^`]+)`/g, '<code style="background:var(--bg-base); padding:2px 6px; border-radius:4px; font-family:monospace; font-size:0.9em; color:var(--accent-primary);">$1</code>')
      .replace(/^\s*-\s*\[\s*\]\s*(.*$)/gim, '<li style="list-style-type:none; margin-left:0; margin-bottom:6px;">⬜ $1</li>')
      .replace(/^\s*-\s*\[\s*[xX]\s*\]\s*(.*$)/gim, '<li style="list-style-type:none; margin-left:0; margin-bottom:6px; color:#9ca3af; text-decoration:line-through;">✅ $1</li>')
      .replace(/^\s*-\s*(.*$)/gim, '<li style="margin-left:18px; margin-bottom:6px;">$1</li>')
      .replace(/\n/g, '<br />');

    formatted = formatted
      .replace(/__LINK_TOKEN_(\d+)__/g, (_, i) => linkTokens[Number(i)] || '')
      .replace(/__CODE_BLOCK_(\d+)__/g, (_, i) => codeBlocks[Number(i)] || '');

    return (
      <div 
        className="markdown-body" 
        dangerouslySetInnerHTML={{ __html: formatted }} 
      />
    );
  };

  const getYoutubeEmbed = (url) => {
    if (!url || typeof url !== 'string') return null;
    let videoId = null;
    const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/;
    const match = url.match(regExp);
    if (match && match[2].length === 11) {
      videoId = match[2];
    }
    return videoId ? `https://www.youtube.com/embed/${videoId}` : null;
  };

  const getNoteThumbnailSrc = (note) => {
    if (!note) return '';
    if (typeof Blob !== 'undefined' && note.thumbnailBlob instanceof Blob) {
      const existing = thumbnailObjectUrlsRef.current.get(note.id);
      if (existing) return existing;
      const objUrl = URL.createObjectURL(note.thumbnailBlob);
      thumbnailObjectUrlsRef.current.set(note.id, objUrl);
      return objUrl;
    }
    return note.thumbnailUrl || note.displayUrl || '';
  };

  // Full-screen loader ONLY during initial IndexedDB boot
  if (booting) {
    return (
      <div className="lock-screen" style={{ color: 'var(--text-muted)' }}>
        <RefreshCw className="animate-spin" size={36} style={{ color: 'var(--accent-primary)' }} />
      </div>
    );
  }

  // ── Shared Note Public Reader View (#share=...) ──
  if (sharedNoteView) {
    const sharedSourceInfo = getNoteSourceInfo(sharedNoteView);
    const handleSaveSharedToVault = async () => {
      setSavingSharedNote(true);
      try {
        const record = buildManualNoteRecord({
          title: sharedNoteView.title,
          url: sharedNoteView.url || '',
          body: sharedNoteView.body || '',
          folder: (sharedNoteView.categoryPath || ['General']).join(' / '),
          tagsInput: (sharedNoteView.tags || []).join(', '),
        });
        if (sharedNoteView.sourceType) {
          record.sourceType = sharedNoteView.sourceType;
        }
        const saved = await db.saveNote(record);
        if (saved) {
          if (Array.isArray(sharedNoteView.chatMessages) && sharedNoteView.chatMessages.length > 0) {
            await db.setChatHistory(saved.id, sharedNoteView.chatMessages);
          }
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
          setSharedNoteView(null);
          await fetchData();
          toast('Saved shared note to your device!', 'success');
          loadNoteContent(saved);
        } else {
          toast('Failed to save shared note locally.', 'error');
        }
      } catch (err) {
        toast('Error saving shared note: ' + err.message, 'error');
      } finally {
        setSavingSharedNote(false);
      }
    };

    const handleCloseSharedView = () => {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setSharedNoteView(null);
    };

    return (
      <div style={{ minHeight: '100vh', background: 'var(--bg-deep)', padding: '24px 16px' }}>
        <div style={{ maxWidth: '820px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div className="logo-icon">
                <Sliders size={18} color="#fff" />
              </div>
              <div>
                <span style={{ fontWeight: 700, fontSize: 17, color: 'var(--text-primary)' }}>TreeMind AI</span>
                <p style={{ fontSize: 11.5, color: 'var(--text-muted)', margin: 0 }}>Shared Knowledge Page</p>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="action-btn"
                onClick={handleCloseSharedView}
                style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', padding: '10px 16px' }}
              >
                Open My Vault
              </button>
              <button
                type="button"
                className="action-btn"
                disabled={savingSharedNote}
                onClick={handleSaveSharedToVault}
                style={{ background: 'var(--accent-primary)', color: '#fff', padding: '10px 18px' }}
              >
                <Bookmark size={14} />
                <span>{savingSharedNote ? 'Saving...' : 'Save to My TreeMind'}</span>
              </button>
            </div>
          </div>

          <article className="glass-panel" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-color)', borderRadius: '12px', padding: '28px 32px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '12px' }}>
              <span className="tag-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: sharedSourceInfo.color }}>
                <sharedSourceInfo.Icon size={12} />
                <span>{sharedSourceInfo.label}</span>
              </span>
              <span className="tag-badge">{(sharedNoteView.categoryPath || ['General']).join(' / ')}</span>
              {sharedNoteView.dateProcessed && (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Saved: {sharedNoteView.dateProcessed}</span>
              )}
            </div>

            <h1 style={{ fontSize: '1.65rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '12px', lineHeight: 1.3 }}>
              {sharedNoteView.title}
            </h1>

            {sharedNoteView.url && (
              <div style={{ marginBottom: '18px' }}>
                <a
                  href={sharedNoteView.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'var(--accent-primary)', fontSize: 13.5, display: 'inline-flex', alignItems: 'center', gap: 6, wordBreak: 'break-all' }}
                >
                  <span>{sharedNoteView.url}</span>
                  <ExternalLink size={13} />
                </a>
              </div>
            )}

            {Array.isArray(sharedNoteView.tags) && sharedNoteView.tags.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '20px' }}>
                {sharedNoteView.tags.map((tag) => (
                  <span key={tag} className="tag-badge" style={{ fontSize: 11.5 }}>#{tag}</span>
                ))}
              </div>
            )}

            <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '20px' }}>
              {renderMarkdown(sharedNoteView.body || '(No content)')}
            </div>

            {Array.isArray(sharedNoteView.chatMessages) && sharedNoteView.chatMessages.length > 0 && (
              <div style={{ marginTop: '28px', borderTop: '1px solid var(--border-color)', paddingTop: '20px' }}>
                <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: '12px' }}>Chat Q&amp;A</h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {sharedNoteView.chatMessages.map((msg, idx) => (
                    <div key={idx} className={`chat-message ${msg.role}`}>
                      <span style={{ fontWeight: 600, fontSize: '11px', marginBottom: '4px', opacity: 0.8 }}>
                        {msg.role === 'user' ? 'You' : 'TreeMind AI'}
                      </span>
                      <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </article>
        </div>
      </div>
    );
  }

  // ── Admin Login Page (standalone) ──
  if (viewMode === 'admin-login') {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--bg-deep)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
        <div style={{ background: 'var(--bg-elevated)', borderRadius: 16, padding: '40px 36px', width: '100%', maxWidth: 400, boxShadow: 'var(--shadow-lg)', textAlign: 'center' }}>
          <div style={{ width: 48, height: 48, borderRadius: 12, background: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px auto' }}>
            <Shield size={24} color="#38bdf8" />
          </div>
          <h2 style={{ fontFamily: 'Outfit', fontSize: 20, fontWeight: 700, marginBottom: 4 }}>Admin Access</h2>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 24 }}>Enter the admin password to open Voucher Generator</p>
          <AdminLoginForm
            apiUrl={API_URL}
            onSuccess={(pwd) => { setAdminPassword(pwd); setViewMode('admin'); }}
            onBack={() => setViewMode('app')}
          />
        </div>
      </div>
    );
  }

  // ── Admin Dashboard Page (standalone) ──
  if (viewMode === 'admin') {
    return (
      <AdminView adminPassword={adminPassword} apiUrl={API_URL}
        onLogout={() => { setAdminPassword(''); setViewMode('app'); }} />
    );
  }

  // Optional Local Device PIN Lock Screen (only shown if user configured a local PIN)
  if (!isUnlocked && savedLocalPin) {
    return (
      <div className="app-container">
        <div className="ambient-blobs">
          <div className="blob-1"></div>
          <div className="blob-2"></div>
        </div>

        <div className="lock-screen">
          <div className="lock-container glass-panel">
            <div className="logo-icon" style={{ margin: '0 auto 16px auto' }}>
              <Lock size={20} color="#fff" />
            </div>
            <h2 style={{ fontFamily: 'Outfit', fontWeight: 600 }}>TreeMind AI</h2>
            <p style={{ color: '#9ca3af', fontSize: 13, marginTop: 8 }}>Enter your local device PIN to unlock</p>
            <form onSubmit={handleUnlockPin}>
              <input 
                type="password" 
                className="lock-input"
                placeholder="Device PIN"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                required
                autoFocus
                style={{ marginTop: 20, marginBottom: 16 }}
              />
              {pinError && <p style={{ color: '#ef4444', fontSize: 12, marginBottom: 16 }}>{pinError}</p>}
              <button type="submit" className="action-btn" style={{ width: '100%', justifyContent: 'center' }}>
                Unlock Device Vault
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-container">
      {/* Slim background-refresh progress bar (replaces the old full-screen spinner swap) */}
      {refreshing && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, height: 3, zIndex: 9999,
          background: 'linear-gradient(90deg, transparent, var(--accent-primary), transparent)',
          animation: 'refreshSweep 1s ease-in-out infinite'
        }} />
      )}

      {/* Share Target Modal */}
      {showShareModal && (
        <div className="fullscreen-overlay" style={{
          position: 'fixed', top: 0, left: 0, width: '100%', height: '100%',
          background: 'var(--bg-base)', zIndex: 9999, display: 'flex', flexDirection: 'column'
        }}>
          <div style={{ padding: '24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-color)' }}>
            <h2 style={{ fontSize: 20, fontFamily: 'Outfit', fontWeight: 700 }}>Save to TreeMind</h2>
            <button onClick={() => setShowShareModal(false)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)' }}>
              <X size={24} />
            </button>
          </div>
          
          <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '20px', overflowY: 'auto' }}>
            <div>
              <label style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginBottom: 8, fontWeight: 600 }}>SOURCE URL</label>
              <input type="url" className="url-input" value={newUrl} onChange={e => setNewUrl(e.target.value)} style={{ width: '100%' }} />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginBottom: 8, fontWeight: 600 }}>SELECT FOLDER</label>
              <button 
                className="depth-select" 
                style={{ width: '100%', textAlign: 'left', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: shareFolder === '__create_new__' ? 12 : 0 }} 
                onClick={() => setIsFolderSelectorOpen(!isFolderSelectorOpen)}
              >
                <span>{shareFolder === '' ? 'Auto-Categorize (AI)' : shareFolder === '__create_new__' ? '+ Create New Folder' : shareFolder}</span>
                <ChevronDown size={16} color="var(--text-muted)" />
              </button>

              {isFolderSelectorOpen && (
                <div style={{ marginTop: 8, background: 'rgba(0,0,0,0.15)', border: '1px solid var(--border-color)', borderRadius: 8, maxHeight: 280, overflowY: 'auto' }}>
                  
                  {/* Auto Categorize */}
                  <div 
                    style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-color)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10 }}
                    onClick={() => { setShareFolder(''); setIsFolderSelectorOpen(false); }}
                  >
                    <Sparkles size={16} color="var(--accent-primary)" />
                    <span style={{ fontWeight: shareFolder === '' ? 700 : 500, color: shareFolder === '' ? 'var(--accent-primary)' : 'var(--text-primary)' }}>Auto-Categorize (AI)</span>
                  </div>
                  
                  {/* Folder List */}
                  {Object.keys(categoriesMap).map(root => {
                    const subs = Array.from(categoriesMap[root]);
                    const isExpanded = expandedFolders[root];
                    return (
                      <div key={root} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        <div 
                          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', cursor: 'pointer', background: isExpanded ? 'rgba(255,255,255,0.03)' : 'transparent' }} 
                          onClick={() => {
                            if (subs.length > 0) {
                              setExpandedFolders(prev => ({ ...prev, [root]: !prev[root] }));
                            } else {
                              setShareFolder(root);
                              setIsFolderSelectorOpen(false);
                            }
                          }}
                        >
                          <div 
                            style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1 }} 
                            onClick={(e) => {
                              // If it has subs, clicking the text still selects the root folder itself!
                              e.stopPropagation();
                              setShareFolder(root);
                              setIsFolderSelectorOpen(false);
                            }}
                          >
                            <Folder size={16} color="var(--text-secondary)" />
                            <span style={{ fontWeight: shareFolder === root ? 700 : 500, color: shareFolder === root ? 'var(--accent-primary)' : 'var(--text-primary)' }}>{root}</span>
                          </div>
                          
                          {subs.length > 0 && (
                            <div style={{ padding: 4 }}>
                              {isExpanded ? <ChevronUp size={16} color="var(--text-muted)" /> : <ChevronDown size={16} color="var(--text-muted)" />}
                            </div>
                          )}
                        </div>
                        
                        {isExpanded && subs.length > 0 && (
                          <div style={{ background: 'rgba(0,0,0,0.2)', padding: '4px 0' }}>
                            {subs.map(sub => {
                              const fullPath = `${root} / ${sub}`;
                              return (
                                <div 
                                  key={sub}
                                  style={{ padding: '12px 16px 12px 42px', cursor: 'pointer', fontSize: 14, color: shareFolder === fullPath ? 'var(--accent-primary)' : 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 10, fontWeight: shareFolder === fullPath ? 600 : 400 }}
                                  onClick={() => { setShareFolder(fullPath); setIsFolderSelectorOpen(false); }}
                                >
                                  <FolderOpen size={14} color={shareFolder === fullPath ? "var(--accent-primary)" : "var(--text-muted)"} />
                                  <span>{sub}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  
                  {/* Create New Folder */}
                  <div 
                    style={{ padding: '14px 16px', cursor: 'pointer', color: 'var(--accent-primary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10 }}
                    onClick={() => { setShareFolder('__create_new__'); setIsFolderSelectorOpen(false); }}
                  >
                    <Plus size={16} />
                    <span>+ Create New Folder</span>
                  </div>
                </div>
              )}
              
              {shareFolder === '__create_new__' && (
                <input type="text" className="url-input" placeholder="e.g. Cooking / Recipes" value={newShareFolder} onChange={e => setNewShareFolder(e.target.value)} style={{ width: '100%' }} autoFocus />
              )}
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginBottom: 8, fontWeight: 600 }}>PROCESSING DEPTH</label>
              <select className="depth-select" style={{ width: '100%' }} value={depth} onChange={e => setDepth(e.target.value)}>
                <option value="Quick Summary">Quick Summary</option>
                <option value="Detailed Notes">Detailed Notes</option>
                <option value="Fine-Grained Study">Fine-Grained Study</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginBottom: 8, fontWeight: 600 }}>WHY ARE YOU SAVING THIS? <span style={{ fontWeight: 400, opacity: 0.7 }}>(Optional)</span></label>
              <textarea 
                className="url-input" 
                placeholder="e.g. Need this specific recipe for Thanksgiving..." 
                value={shareUserNote} 
                onChange={e => setShareUserNote(e.target.value)} 
                style={{ width: '100%', minHeight: '80px', resize: 'vertical' }} 
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 13, color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={useApifyForWeb}
                onChange={(e) => setUseApifyForWeb(e.target.checked)}
                style={{ accentColor: 'var(--accent-primary)', width: 16, height: 16 }}
              />
              <span>Use Apify for generic web scraping (optional — off by default; GitHub &amp; standard pages don&apos;t need it)</span>
            </label>

            <div style={{ display: 'flex', gap: 10, marginTop: '12px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="action-btn"
                disabled={savingNote || !newUrl.trim()}
                style={{
                  flex: 1,
                  minWidth: 140,
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-color)',
                  padding: '14px',
                  justifyContent: 'center',
                  fontSize: 14,
                  fontWeight: 600,
                }}
                onClick={() => {
                  const finalFolder = shareFolder === '__create_new__' ? newShareFolder : shareFolder;
                  handleQuickSaveUrl(finalFolder);
                }}
              >
                <Bookmark size={16} />
                <span>{savingNote ? 'Saving...' : 'Quick Save (No AI)'}</span>
              </button>

              <button 
                className="action-btn"
                disabled={isQueueing}
                style={{
                  flex: 1,
                  minWidth: 160,
                  background: urlQueued ? '#16a34a' : 'var(--accent-primary)',
                  color: '#fff',
                  padding: '14px',
                  justifyContent: 'center',
                  fontSize: 15,
                  fontWeight: 600,
                }}
                onClick={(e) => {
                  const finalFolder = shareFolder === '__create_new__' ? newShareFolder : shareFolder;
                  handleAddToQueue(e, finalFolder);
                  if (newUrl && !isQueueing) {
                    setTimeout(() => setShowShareModal(false), 2000); // Close after queuing
                  }
                }}
              >
                {urlQueued ? '✓ Added to Queue!' : isQueueing ? 'Queuing...' : 'Save & Ingest'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Forced Update Modal (Android Google Play) */}
      {forcedUpdateInfo && (
        <div className="modal-overlay" style={{ zIndex: 10050, background: 'rgba(9, 8, 18, 0.92)' }}>
          <div className="modal-content" style={{ maxWidth: 420, padding: 28, textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <h3 style={{ fontFamily: 'Outfit', fontSize: 21, fontWeight: 800 }}>Update Required</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13.5, lineHeight: 1.6 }}>
              A newer version of <strong>TreeMind AI</strong> is available on Google Play. Your saved notes, folders, and credits stay safe on your device—please update to continue.
            </p>
            <button
              type="button"
              className="action-btn btn-primary"
              style={{ justifyContent: 'center', padding: '13px 18px', fontSize: 14.5, fontWeight: 700 }}
              onClick={() => appUpdate.triggerPlayStoreUpdate()}
            >
              <ExternalLink size={16} />
              <span>Update Now on Google Play</span>
            </button>
          </div>
        </div>
      )}

      {/* Add Custom Filter Modal */}
      {showAddFilterModal && (
        <div className="modal-overlay" onClick={() => setShowAddFilterModal(false)}>
          <div className="modal-content" style={{ maxWidth: 380, padding: 24 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ fontFamily: 'Outfit', fontSize: 17, fontWeight: 700 }}>Add Custom Filter</h3>
              <button type="button" className="modal-close-btn" onClick={() => setShowAddFilterModal(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleAddCustomFilter} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                type="text"
                className="url-input"
                placeholder="e.g., Watch Later, High Priority..."
                value={newFilterLabel}
                onChange={(e) => setNewFilterLabel(e.target.value)}
                autoFocus
                maxLength={32}
              />
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                <button type="button" className="action-btn btn-secondary" onClick={() => setShowAddFilterModal(false)}>
                  Cancel
                </button>
                <button type="submit" className="action-btn btn-primary" disabled={!newFilterLabel.trim()}>
                  <Plus size={14} />
                  <span>Add Filter</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Launching Screen & First-Time Onboarding */}
      {showLaunch && <LaunchScreen onDone={() => setShowLaunch(false)} />}
      {!showLaunch && showOnboarding && <OnboardingPage onComplete={completeOnboarding} />}

      {/* Ambient background glowing blobs */}
      <div className="ambient-blobs">
        <div className="blob-1"></div>
        <div className="blob-2"></div>
      </div>

      {/* Sidebar Navigation */}
      <aside className={`sidebar ${mobileTab === 'folders' ? 'sidebar-mobile-active' : ''}`}>
        <div className="logo-container">
          <div className="logo-icon">
            <Sliders size={18} color="#fff" />
          </div>
          <div>
            <span className="logo-text">TreeMind AI</span>
            <div className="logo-subtitle">Knowledge Vault</div>
          </div>
        </div>

        {/* Mobile-only Folders page top header + Dashboard Strip (always visible at top, no scroll) */}
        <div className="folders-page-header">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div className="logo-icon" style={{ width: 32, height: 32 }}>
                <Sliders size={15} color="#fff" />
              </div>
              <div>
                <p style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 17, color: 'var(--text-primary)', lineHeight: 1.2 }}>Folders</p>
                <p style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 1 }}>Organize your knowledge tree</p>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={() => { setFeedbackSent(false); setShowFeedbackModal(true); }}
                aria-label="Send feedback or request a feature"
                title="Feedback & Feature Requests"
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-deep)',
                  color: 'var(--accent-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <MessageSquare size={16} />
              </button>
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                aria-label="Open settings"
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-deep)',
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <Settings size={16} />
              </button>
            </div>
          </div>

          <div className="folders-dashboard-strip">
            <div className="folders-dashboard-stats">
              <span className="folders-stat-pill">
                <FileText size={14} color="var(--accent-primary)" />
                <span>{notes.length} note{notes.length !== 1 ? 's' : ''}</span>
              </span>
              <span className="folders-stat-pill" style={{ color: 'var(--text-secondary)' }}>
                <Folder size={14} color="var(--color-success)" />
                <span>{Object.keys(categoriesMap).length} folder{Object.keys(categoriesMap).length !== 1 ? 's' : ''}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => { setActiveCategory(null); setMobileTab('home'); }}
              style={{
                background: 'var(--accent-soft)',
                color: 'var(--accent-primary)',
                border: '1px solid rgba(79, 70, 229, 0.2)',
                borderRadius: 999,
                padding: '5px 11px',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              Dashboard
            </button>
          </div>
        </div>

        <div className="nav-buttons-container">
          <button
            className={`cat-btn ${!activeCategory && mobileTab === 'home' ? 'active' : ''}`}
            onClick={() => { setActiveCategory(null); setMobileTab('home'); }}
          >
            <span className="cat-btn-left">
              <FileText size={16} />
              <span className="cat-btn-label">All Notes</span>
            </span>
            <span className="cat-count-pill">{notes.length}</span>
          </button>

          <div className="sidebar-section-label" style={{ marginTop: 10 }}>Categories</div>

          {Object.keys(categoriesMap).length === 0 ? (
            <p style={{ fontSize: 12.5, color: 'var(--text-muted)', padding: '10px 12px' }}>
              No folders yet. Ingest a link or write a note to organize by topic.
            </p>
          ) : (
            Object.keys(categoriesMap).map((root) => {
              const subs = Array.from(categoriesMap[root]);
              const isExpanded = !!expandedCategories[root];
              const isRootActive = activeCategory?.root === root && !activeCategory.sub;
              const isEditingRoot = editingCategoryPath && editingCategoryPath.length === 1 && editingCategoryPath[0] === root;
              const rootCount = categoryCounts.rootCounts[root] || 0;

              return (
                <div key={root} className="cat-group">
                  <div className="cat-row">
                    {isEditingRoot ? (
                      <input
                        type="text"
                        className="url-input"
                        style={{ flexGrow: 1, padding: '8px 12px', fontSize: '13.5px', minHeight: 38, background: 'var(--bg-elevated)', border: '1px solid var(--accent-primary)' }}
                        value={renameInputValue}
                        onChange={(e) => setRenameInputValue(e.target.value)}
                        onBlur={() => submitRenameCategory([root], renameInputValue)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            submitRenameCategory([root], renameInputValue);
                          } else if (e.key === 'Escape') {
                            setEditingCategoryPath(null);
                          }
                        }}
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <button
                        className={`cat-btn ${isRootActive ? 'active' : ''}`}
                        style={{ flexGrow: 1 }}
                        onClick={() => { setActiveCategory({ root, sub: null }); setMobileTab('home'); }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setEditingCategoryPath([root]);
                          setRenameInputValue(root);
                        }}
                        title="Double click to rename"
                      >
                        <span className="cat-btn-left">
                          <Folder size={15} />
                          <span className="cat-btn-label">{root}</span>
                        </span>
                        <span className="cat-count-pill">{rootCount}</span>
                      </button>
                    )}
                    {subs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleCategoryExpand(root)}
                        className="cat-expand-btn"
                        aria-label={`Toggle ${root} subfolders`}
                      >
                        <ChevronRight
                          size={14}
                          style={{
                            transform: isExpanded ? 'rotate(90deg)' : 'none',
                            transition: 'transform 0.2s'
                          }}
                        />
                      </button>
                    )}
                  </div>

                  {isExpanded && subs.length > 0 && (
                    <div className="sub-cat-container">
                      {subs.map((sub) => {
                        const isSubActive = activeCategory?.root === root && activeCategory?.sub === sub;
                        const isEditingSub = editingCategoryPath && editingCategoryPath.length === 2 && editingCategoryPath[0] === root && editingCategoryPath[1] === sub;
                        const subCount = categoryCounts.subCounts[`${root}:::${sub}`] || 0;

                        return (
                          <div key={sub} className="sub-cat-row">
                            {isEditingSub ? (
                              <input
                                type="text"
                                className="url-input"
                                style={{ flexGrow: 1, padding: '6px 10px', fontSize: '12.5px', minHeight: 34, background: 'var(--bg-elevated)', border: '1px solid var(--accent-primary)' }}
                                value={renameInputValue}
                                onChange={(e) => setRenameInputValue(e.target.value)}
                                onBlur={() => submitRenameCategory([root, sub], renameInputValue)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    submitRenameCategory([root, sub], renameInputValue);
                                  } else if (e.key === 'Escape') {
                                    setEditingCategoryPath(null);
                                  }
                                }}
                                autoFocus
                                onClick={(e) => e.stopPropagation()}
                              />
                            ) : (
                              <button
                                className={`sub-cat-btn ${isSubActive ? 'active' : ''}`}
                                style={{ flexGrow: 1 }}
                                onClick={() => { setActiveCategory({ root, sub }); setMobileTab('home'); }}
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  setEditingCategoryPath([root, sub]);
                                  setRenameInputValue(sub);
                                }}
                                title="Double click to rename"
                              >
                                <span className="cat-btn-left">
                                  <FolderOpen size={13} />
                                  <span className="cat-btn-label">{sub}</span>
                                </span>
                                <span className="cat-count-pill">{subCount}</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Sidebar Footer Controls */}
        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-credits-btn"
            onClick={() => { setActiveCategory(null); setMobileTab('profile'); }}
            title="Open Credits & Backup"
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '7px', fontWeight: 500 }}>
              <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: 'var(--color-success)', display: 'inline-block' }}></span>
              <span>On Device • Credits</span>
            </span>
            <strong style={{ color: 'var(--accent-primary)', fontVariantNumeric: 'tabular-nums' }}>
              {creditBalance.isUnlimited ? '∞' : `${creditBalance.remaining} left`}
            </strong>
          </button>
          <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
            <button
              type="button"
              className="action-btn btn-secondary"
              style={{ flexGrow: 1, padding: '9px 10px', fontSize: 13 }}
              onClick={() => { setFeedbackSent(false); setShowFeedbackModal(true); }}
              title="Send Feedback or Request a Feature"
            >
              <MessageSquare size={15} color="var(--accent-primary)" />
              <span>Feedback</span>
            </button>

            <button
              type="button"
              className="action-btn btn-secondary"
              style={{ flexGrow: 1, padding: '9px 10px', fontSize: 13 }}
              onClick={() => setShowSettings(true)}
            >
              <Settings size={15} />
              <span>Settings</span>
            </button>

            <button
              type="button"
              className="action-btn"
              style={{
                background: 'var(--color-danger-soft)',
                border: '1px solid rgba(220, 38, 38, 0.2)',
                color: 'var(--color-danger)',
                padding: '9px 12px'
              }}
              onClick={handleLockVault}
              title="Lock Device Vault"
              aria-label="Lock Device Vault"
            >
              <Lock size={15} />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Panel */}
      <main className={`main-dashboard ${mobileTab === 'folders' ? 'mobile-hide-main' : ''}`}>
        {!isOnline && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 16px',
            margin: '12px 16px 0',
            borderRadius: '10px',
            background: 'var(--color-warning-soft)',
            border: '1px solid rgba(217, 119, 6, 0.3)',
            color: '#92400e',
            fontSize: 12.5,
            fontWeight: 500
          }}>
            <WifiOff size={15} />
            <span>You are offline. Saved notes and thumbnails are still available on your device.</span>
          </div>
        )}
        {/* Header Search & Controls */}
        <header className="header-bar">
          <div>
            <h2 className="header-title">
              {mobileTab === 'queue' ? 'Processing Queue' :
               mobileTab === 'profile' ? 'Credits & Backup' :
               activeCategory
                ? `${activeCategory.root} ${activeCategory.sub ? `› ${activeCategory.sub}` : ''}`
                : 'Dashboard'}
            </h2>
            <p className="header-subtitle">
              {mobileTab === 'queue' ? `${queue.filter(q => !q.processed && !q.failed).length} pending • ${queue.filter(q => q.processed).length} completed` :
               mobileTab === 'profile' ? `Device-Only Vault • ${creditBalance.isUnlimited ? 'Unlimited' : `${creditBalance.remaining} credits left`}` :
               `${notes.length} note${notes.length !== 1 ? 's' : ''} saved on device`}
            </p>
          </div>

          <div className="header-controls">
            {mobileTab === 'home' && (
              <div className="search-container" style={{ flex: '1 1 200px', minWidth: 0 }}>
                <Search size={16} color="var(--text-muted)" strokeWidth={2.2} style={{ flexShrink: 0 }} />
                <input
                  type="text"
                  className="search-input"
                  placeholder="Search notes, tags, snippets..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
            )}

            {mobileTab === 'home' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div className={`status-filter-wrap ${statusFilter !== 'all' ? 'active' : ''}`} title="Filter by note status">
                  <Filter size={14} style={{ flexShrink: 0 }} />
                  <select
                    aria-label="Filter notes by status"
                    className="status-filter-select"
                    value={statusFilter}
                    onChange={(e) => {
                      if (e.target.value === '__add_custom__') {
                        setShowAddFilterModal(true);
                      } else {
                        setStatusFilter(e.target.value);
                      }
                    }}
                  >
                    <option value="all">All Status</option>
                    <option value="implemented">Implemented</option>
                    <option value="not_implemented">Not Implemented</option>
                    <option value="good">Good</option>
                    <option value="bad">Bad</option>
                    <option value="no_longer_needed">No Longer Needed</option>
                    {customFilters.map((cf) => (
                      <option key={cf.key} value={cf.key}>{cf.label}</option>
                    ))}
                    <option value="__add_custom__">+ Add Custom Filter...</option>
                  </select>
                </div>
                <button
                  type="button"
                  title="Add custom filter"
                  aria-label="Add custom filter"
                  onClick={() => setShowAddFilterModal(true)}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 8,
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--accent-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <Plus size={15} />
                </button>
              </div>
            )}

            {mobileTab === 'home' && (
              <div className="view-toggle-container">
                <button
                  type="button"
                  className={`view-toggle-btn ${dashboardView === 'grid' ? 'active' : ''}`}
                  onClick={() => setDashboardView('grid')}
                >
                  <Grid size={14} />
                  <span>Grid</span>
                </button>
                <button
                  type="button"
                  className={`view-toggle-btn ${dashboardView === 'calendar' ? 'active' : ''}`}
                  onClick={() => setDashboardView('calendar')}
                >
                  <CalendarIcon size={14} />
                  <span>Calendar</span>
                </button>
              </div>
            )}

            {mobileTab !== 'queue' && (
              <button
                type="button"
                className="action-btn btn-secondary"
                onClick={() => setMobileTab('queue')}
                style={{ padding: '8px 13px', minHeight: 38, fontSize: 12.5 }}
                title="Open Processing Queue"
              >
                <Layers size={14} color={isIngesting ? 'var(--accent-primary)' : 'currentColor'} />
                <span>Queue</span>
                {queue.filter(q => !q.processed && !q.failed).length > 0 && (
                  <span style={{
                    background: 'var(--accent-primary)',
                    color: '#fff',
                    borderRadius: 999,
                    padding: '1px 7px',
                    fontSize: 11,
                    fontWeight: 700,
                    fontVariantNumeric: 'tabular-nums',
                  }}>
                    {queue.filter(q => !q.processed && !q.failed).length}
                  </span>
                )}
              </button>
            )}
          </div>
        </header>

        {/* Minimized Live Progress Banner (shown if processing in background) */}
        {isIngesting && !showProgressModal && mobileTab !== 'queue' && (
          <div
            onClick={() => setShowProgressModal(true)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setShowProgressModal(true); }}
            style={{
              margin: '12px 32px 0',
              padding: '10px 16px',
              borderRadius: 12,
              background: 'var(--accent-soft)',
              border: '1px solid rgba(79, 70, 229, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
              <RefreshCw size={15} className="animate-spin" color="var(--accent-primary)" />
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {queueProgress.statusText || 'Processing queue...'} ({queueProgress.current}/{queueProgress.total})
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              <div style={{ width: 96, height: 6, borderRadius: 999, background: 'rgba(79, 70, 229, 0.16)', overflow: 'hidden' }}>
                <div style={{ width: `${queueProgress.percent}%`, height: '100%', background: 'var(--accent-primary)', transition: 'width 0.3s ease' }} />
              </div>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-primary)', fontVariantNumeric: 'tabular-nums' }}>
                {queueProgress.percent}%
              </span>
            </div>
          </div>
        )}

        {/* Action Hub & Drawers (Ingest Link / Write Note) */}
        {mobileTab === 'home' && (
          <div className="action-hub">
            {!showIngestForm && !showNoteComposer ? (
              <div className="action-hub-pills">
                <button
                  type="button"
                  onClick={() => { setShowIngestForm(true); setShowNoteComposer(false); }}
                  className="action-btn btn-primary"
                  style={{ borderRadius: 999, padding: '11px 22px', fontSize: 14 }}
                >
                  <Plus size={17} />
                  <span>Ingest Link</span>
                </button>

                <button
                  type="button"
                  onClick={() => { setShowNoteComposer(true); setShowIngestForm(false); }}
                  className="action-btn btn-secondary"
                  style={{ borderRadius: 999, padding: '11px 22px', fontSize: 14 }}
                >
                  <StickyNote size={16} />
                  <span>Write Note</span>
                </button>
              </div>
            ) : showIngestForm ? (
              <section className="paste-container glass-panel">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <span style={{ fontSize: '12px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)' }}>Ingest or Quick Save URL</span>
                  <button
                    type="button"
                    onClick={() => setShowIngestForm(false)}
                    aria-label="Close ingest form"
                    style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 4 }}
                  >
                    <X size={16} />
                  </button>
                </div>
                <form onSubmit={handleAddToQueue} style={{ display: 'flex', width: '100%', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', width: '100%', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      type="url"
                      className="url-input"
                      placeholder="Paste YouTube, Instagram, Facebook, GitHub repo, or any webpage URL..."
                      value={newUrl}
                      onChange={(e) => setNewUrl(e.target.value)}
                      required
                      style={{ minWidth: '220px' }}
                    />
                    <select
                      className="depth-select"
                      value={depth}
                      onChange={(e) => setDepth(e.target.value)}
                    >
                      <option value="Quick Summary">Quick Summary</option>
                      <option value="Detailed Notes">Detailed Notes</option>
                      <option value="Fine-Grained Study">Fine-Grained Study</option>
                    </select>
                    <select
                      className="depth-select"
                      value={ingestFolder}
                      onChange={(e) => setIngestFolder(e.target.value)}
                      title="Folder"
                    >
                      <option value="">Folder: Auto</option>
                      {existingCategoryPaths.map(path => (
                        <option key={path} value={path}>{path}</option>
                      ))}
                      <option value="__create_new__">+ New Folder</option>
                    </select>
                  </div>

                  {ingestFolder === '__create_new__' && (
                    <input
                      type="text"
                      className="url-input"
                      placeholder="New folder path (e.g. Development / GitHub)"
                      value={newIngestFolder}
                      onChange={(e) => setNewIngestFolder(e.target.value)}
                      style={{ width: '100%' }}
                    />
                  )}
                  
                  <div style={{ display: 'flex', width: '100%', gap: '10px', alignItems: 'center', marginTop: '4px', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="url-input"
                      placeholder="Optional note / context (saved with Quick Save or passed to AI)"
                      value={shareUserNote}
                      onChange={(e) => setShareUserNote(e.target.value)}
                      style={{ minWidth: '220px' }}
                    />
                    <button
                      type="button"
                      className="action-btn"
                      disabled={savingNote || !newUrl.trim()}
                      onClick={() => handleQuickSaveUrl(null)}
                      title="Save link & note immediately without AI or credits"
                      style={{
                        background: 'var(--bg-base)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-color)',
                        padding: '12px 16px',
                      }}
                    >
                      <Bookmark size={14} />
                      <span>{savingNote ? 'Saving...' : 'Quick Save (No AI)'}</span>
                    </button>
                    <button type="submit" className="action-btn" disabled={isQueueing}
                      style={{ minWidth: '140px', justifyContent: 'center', background: urlQueued ? '#16a34a' : 'var(--accent-primary)', color: '#fff', transition: 'background 0.3s', opacity: isQueueing ? 0.6 : 1 }}>
                      {urlQueued ? '✓ Queued!' : isQueueing ? 'Queuing...' : 'Add to Queue'}
                    </button>
                  </div>
                </form>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '12px', flexWrap: 'wrap', paddingTop: '4px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={useApifyForWeb}
                      onChange={(e) => setUseApifyForWeb(e.target.checked)}
                      style={{ accentColor: 'var(--accent-primary)', width: '15px', height: '15px' }}
                    />
                    <span>Use Apify for generic web scraping (optional — GitHub &amp; standard pages work without it)</span>
                  </label>
                  <button
                    type="button"
                    className="action-btn"
                    style={{
                      background: 'var(--accent-primary)',
                      border: 'none',
                      color: '#fff',
                      padding: '10px 24px',
                      borderRadius: '8px',
                      fontSize: '13px',
                    }}
                    onClick={triggerIngestion}
                    disabled={isIngesting}
                  >
                    <RefreshCw className={isIngesting ? 'animate-spin' : ''} size={14} />
                    <span>{isIngesting ? 'Processing...' : 'Process Queue'}</span>
                  </button>
                </div>
              </section>
            ) : (
              <section className="paste-container glass-panel">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <span style={{ fontSize: '12px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <StickyNote size={14} /> Write New Note (No AI • 0 Credits)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowNoteComposer(false)}
                    aria-label="Close note composer"
                    style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 4 }}
                  >
                    <X size={16} />
                  </button>
                </div>

                <form onSubmit={handleSaveManualNote} style={{ display: 'flex', flexDirection: 'column', width: '100%', gap: '12px' }}>
                  <div style={{ display: 'flex', width: '100%', gap: '12px', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="url-input"
                      placeholder="Note title (e.g. Useful GitHub Repos, Architecture Notes)..."
                      value={noteTitle}
                      onChange={(e) => setNoteTitle(e.target.value)}
                      style={{ flex: 1.5, minWidth: '220px' }}
                    />
                    <select
                      className="depth-select"
                      value={noteFolder}
                      onChange={(e) => setNoteFolder(e.target.value)}
                    >
                      <option value="">Folder: General</option>
                      {existingCategoryPaths.map(path => (
                        <option key={path} value={path}>{path}</option>
                      ))}
                      <option value="__create_new__">+ Create New Folder</option>
                    </select>
                  </div>

                  {noteFolder === '__create_new__' && (
                    <input
                      type="text"
                      className="url-input"
                      placeholder="New folder path (e.g. Development / GitHub)"
                      value={newNoteFolder}
                      onChange={(e) => setNewNoteFolder(e.target.value)}
                      style={{ width: '100%' }}
                    />
                  )}

                  <div style={{ display: 'flex', width: '100%', gap: '12px', flexWrap: 'wrap' }}>
                    <input
                      type="url"
                      className="url-input"
                      placeholder="Optional link (e.g. https://github.com/owner/repo)"
                      value={noteUrl}
                      onChange={(e) => setNoteUrl(e.target.value)}
                      style={{ flex: 1.4, minWidth: '220px' }}
                    />
                    <input
                      type="text"
                      className="url-input"
                      placeholder="Tags (comma-separated, e.g. github, react)"
                      value={noteTags}
                      onChange={(e) => setNoteTags(e.target.value)}
                      style={{ flex: 1, minWidth: '180px' }}
                    />
                  </div>

                  <textarea
                    className="url-input"
                    placeholder="Write your note in Markdown... Supports # headings, - [ ] checklists, [links](url), and ```code``` blocks."
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                    style={{ width: '100%', minHeight: '130px', resize: 'vertical', lineHeight: 1.55 }}
                  />

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '12px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                      Stored 100% locally on your device • Works offline • 0 credits
                    </span>
                    <button
                      type="submit"
                      className="action-btn"
                      disabled={savingNote}
                      style={{ background: '#0f172a', color: '#fff', padding: '10px 24px', borderRadius: '8px' }}
                    >
                      <Save size={14} />
                      <span>{savingNote ? 'Saving...' : 'Save Note'}</span>
                    </button>
                  </div>
                </form>
              </section>
            )}
          </div>
        )}

        {/* Dashboard Grid / Recent List Toggle */}
        {mobileTab === 'home' && (
          <section className="content-area">
            {dashboardView === 'calendar' && (
              <CalendarView 
                notes={notes} 
                selectedDate={selectedDate} 
                onSelectDate={setSelectedDate} 
              />
            )}
            
            {dashboardView === 'calendar' && !selectedDate ? (
              <div style={{ textAlign: 'center', color: 'var(--text-muted)', marginTop: '40px' }}>
                Select a date on the calendar to view saved notes.
              </div>
            ) : (searchQuery.trim().length > 0 || statusFilter !== 'all' || showAllNotes || dashboardView === 'calendar') ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', gap: 10, flexWrap: 'wrap' }}>
                  <h3 style={{ fontSize: '15px', fontWeight: 700 }}>
                    {dashboardView === 'calendar'
                      ? `Notes Saved on ${selectedDate}`
                      : searchQuery
                        ? `Search Results for "${searchQuery}"`
                        : statusFilter !== 'all'
                          ? `Filtered: ${
                              statusFilter === 'implemented' ? 'Implemented' :
                              statusFilter === 'not_implemented' ? 'Not Implemented' :
                              statusFilter === 'good' ? 'Good' :
                              statusFilter === 'bad' ? 'Bad' :
                              statusFilter === 'no_longer_needed' ? 'No Longer Needed' :
                              (customFilters.find((cf) => cf.key === statusFilter)?.label || statusFilter)
                            } (${calendarFilteredNotes.length})`
                          : 'All Processing History'}
                  </h3>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    {statusFilter !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setStatusFilter('all')}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--accent-primary)',
                          cursor: 'pointer',
                          fontSize: '13px',
                          fontWeight: 600
                        }}
                      >
                        Clear Filter
                      </button>
                    )}
                    {showAllNotes && !searchQuery && statusFilter === 'all' && dashboardView !== 'calendar' && (
                      <button
                        onClick={() => setShowAllNotes(false)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--accent-primary)',
                          cursor: 'pointer',
                          fontSize: '13px',
                          fontWeight: 600
                        }}
                      >
                        Show Less
                      </button>
                    )}
                  </div>
                </div>
                
                {calendarFilteredNotes.length === 0 ? (
                  <div className="empty-state">
                    <Folder size={48} style={{ strokeWidth: 1.2, color: 'var(--text-muted)', marginBottom: 16 }} />
                    <h3>No Notes Found</h3>
                    <p style={{ fontSize: 13, marginTop: 4, maxWidth: 320 }}>
                      {searchQuery ? 'Try adjusting your search terms.' : 'Click "Ingest Link" or "Write Note" above to add your first note.'}
                    </p>
                  </div>
                ) : (
                  <div className="grid-layout">
                    {calendarFilteredNotes.map((note) => {
                      const sourceInfo = getNoteSourceInfo(note);
                      return (
                        <div 
                          key={note.id} 
                          className="clip-card glass-panel"
                          onClick={() => loadNoteContent(note)}
                        >
                          <div className="clip-card-body" style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '24px' }}>
                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                                <span style={{ fontSize: 10, color: sourceInfo.color, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  <sourceInfo.Icon size={12} />
                                  <span>{sourceInfo.label}</span>
                                </span>
                                <span className="clip-date" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{note.dateProcessed}</span>
                              </div>
                              <h3 className="clip-title" style={{ marginTop: '4px', fontSize: 16, lineHeight: 1.4, color: 'var(--text-primary)', fontWeight: 600 }}>{note.title}</h3>
                              <p className="clip-snippet" style={{ color: 'var(--text-secondary)', fontSize: 13, display: '-webkit-box', WebKitLineClamp: 3, WebKitBoxOrient: 'vertical', overflow: 'hidden', margin: '8px 0 16px 0', lineHeight: 1.5 }}>
                                {note.snippet || 'No description preview available.'}
                              </p>
                            </div>
                            
                            <div>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
                                {note.tags && note.tags.length > 0 ? (
                                  note.tags.slice(0, 4).map(tag => (
                                    <span key={tag} className="tag-badge" style={{ fontSize: 11 }}>{tag}</span>
                                  ))
                                ) : (
                                  <span style={{ color: 'var(--text-muted)', fontSize: 11, fontStyle: 'italic' }}>No tags</span>
                                )}
                              </div>

                              {renderNoteReviewCheckboxes(note, true)}

                              <div className="clip-footer" style={{ borderTop: '1px solid var(--border-color)', paddingTop: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span className="tag-badge" style={{ background: 'var(--bg-base)', color: 'var(--text-secondary)', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {note.categoryPath ? note.categoryPath.join(' • ') : 'General'}
                                </span>
                                <span style={{ fontSize: 11, color: 'var(--accent-primary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '4px' }}>
                                  <span>Read Note</span>
                                  <ChevronRight size={12} />
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              /* Minimalist Recent Processing list matching Stitch mockup */
              <div className="recent-processing-container" style={{ maxWidth: '600px', margin: '16px auto', width: '100%' }}>
                <h3 style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', letterSpacing: '0.08em', marginBottom: '16px', paddingLeft: '8px' }}>Recent Processing</h3>
                <div style={{ display: 'flex', flexDirection: 'column', background: 'var(--bg-elevated)', borderRadius: '8px', border: '1px solid var(--border-color)', overflow: 'hidden', boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.02)' }}>
                  {calendarFilteredNotes.length === 0 ? (
                    <div style={{ padding: '28px 24px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
                      <div style={{ width: 44, height: 44, borderRadius: 12, background: 'rgba(139, 92, 246, 0.14)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-primary)' }}>
                        <Sparkles size={20} />
                      </div>
                      <div>
                        <h4 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>Welcome to TreeMind AI</h4>
                        <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 6, maxWidth: 420, lineHeight: 1.5 }}>
                          Turn YouTube videos, Reels, GitHub repos, web articles, and your own notes into organized knowledge stored privately on your device.
                        </p>
                      </div>
                      <p style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 400, lineHeight: 1.5 }}>
                        {isCapacitor
                          ? 'Tap "Ingest Link" or "Write Note" above, or share any link directly to TreeMind AI.'
                          : 'Click "Ingest Link" to summarize a URL or "Write Note" to create a personal note or save GitHub links.'}
                      </p>
                    </div>
                  ) : (
                    calendarFilteredNotes.slice(0, 3).map((note) => {
                      const sourceInfo = getNoteSourceInfo(note);
                      const IconComponent = sourceInfo.Icon;
                      const iconColor = sourceInfo.color;
                      const isYoutube = sourceInfo.type === 'youtube';
                      
                      return (
                        <div 
                          key={note.id} 
                          onClick={() => loadNoteContent(note)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            padding: '18px 24px',
                            borderBottom: '1px solid var(--border-color)',
                            cursor: 'pointer',
                            transition: 'background 0.2s',
                          }}
                          className="recent-row-item"
                        >
                          <div style={{ marginRight: '16px', display: 'flex', alignItems: 'center' }}>
                            <IconComponent size={20} color={iconColor} style={{ fill: isYoutube ? 'rgba(186, 26, 26, 0.1)' : 'none' }} />
                          </div>
                          <span style={{ fontSize: '14.5px', fontWeight: 600, color: 'var(--text-primary)', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', flexGrow: 1, marginRight: '12px' }}>
                            {note.title}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginRight: 12, flexShrink: 0 }}>
                            {allReviewOptions.filter(opt => note.reviewFlags?.[opt.key]).map(opt => (
                              <span key={opt.key} className={`note-flag-chip checked ${opt.className}`} style={{ pointerEvents: 'none' }}>
                                {opt.label}
                              </span>
                            ))}
                          </div>
                          <span style={{ fontSize: '12px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {note.dateProcessed.split(' ')[0]}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
                
                {calendarFilteredNotes.length > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'center', marginTop: '24px' }}>
                    <button 
                      onClick={() => setShowAllNotes(true)}
                      className="view-all-btn"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '10px 24px',
                        border: '1px solid var(--border-color)',
                        background: 'var(--bg-elevated)',
                        borderRadius: '24px',
                        color: 'var(--accent-primary)',
                        fontSize: '13px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        transition: 'all 0.2s'
                      }}
                    >
                      <span>View All Recent</span>
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        )}


        {/* Queue View */}
        {mobileTab === 'queue' && (
          <section className="content-area" style={{ display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: 880, margin: '0 auto', width: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 17, fontWeight: 700 }}>Processing Queue</h3>
                <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2 }}>
                  Automatic failover uses your backup NVIDIA API if the primary AI is busy.
                </p>
              </div>
              {queue.filter(q => !q.processed && !q.failed).length > 0 && (
                <button
                  type="button"
                  className="action-btn btn-primary"
                  onClick={triggerIngestion}
                  disabled={isIngesting}
                >
                  <RefreshCw className={isIngesting ? 'animate-spin' : ''} size={14} />
                  <span>{isIngesting ? 'Processing...' : 'Process Queue'}</span>
                </button>
              )}
            </div>

            {/* Progress Bar Card (replaces terminal output when actively ingesting) */}
            {isIngesting && <QueueProgressCard progress={queueProgress} />}

            {/* Queue List */}
            <div className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <h4 style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Pending Items ({queue.filter(q => !q.processed && !q.failed).length})</h4>

              {queue.filter(q => !q.processed && !q.failed).length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--text-muted)', padding: '8px 0' }}>No pending URLs in the queue.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {queue.filter(q => !q.processed && !q.failed).map((item, idx) => (
                    <div key={item.id || idx} style={{ padding: '12px 14px', background: 'var(--bg-deep)', border: '1px solid var(--border-color)', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <p style={{ fontSize: 13, fontWeight: 600, textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>{item.url}</p>
                        <p style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>Added: {item.addedTime || 'Recent'} • {item.depth}</p>
                      </div>
                      <span className="tag-badge" style={{ fontSize: 11 }}>Queued</span>
                      {item.id && (
                        <button
                          type="button"
                          onClick={() => handleRemoveQueueItem(item.id)}
                          title="Remove from queue"
                          aria-label="Remove from queue"
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-danger)', padding: '6px', display: 'flex' }}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {queue.filter(q => q.failed).length > 0 && (
              <div className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px', border: '1px solid rgba(220, 38, 38, 0.28)' }}>
                <h4 style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-danger)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <AlertTriangle size={15} /> Failed Items ({queue.filter(q => q.failed).length})
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {queue.filter(q => q.failed).map((item, idx) => (
                    <div key={item.id || idx} style={{ padding: '12px 14px', background: 'var(--color-danger-soft)', border: '1px solid rgba(220, 38, 38, 0.2)', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <p style={{ fontSize: 13, fontWeight: 600, textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>{item.url}</p>
                        <p style={{ fontSize: 11.5, color: 'var(--color-danger)', marginTop: 2 }}>{item.errorMsg || 'Extraction failed'}</p>
                      </div>
                      {item.id && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <button
                            type="button"
                            onClick={() => handleRetryQueueItem(item.id)}
                            title="Retry item"
                            style={{ background: 'var(--accent-soft)', border: '1px solid rgba(79, 70, 229, 0.28)', borderRadius: '8px', cursor: 'pointer', color: 'var(--accent-primary)', padding: '6px 10px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600 }}
                          >
                            <RotateCcw size={12} /> Retry
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveQueueItem(item.id)}
                            title="Remove from queue"
                            aria-label="Remove from queue"
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-danger)', padding: '6px', display: 'flex' }}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <h4 style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>Recently Processed</h4>
              {queue.filter(q => q.processed).length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--text-muted)', padding: '8px 0' }}>No processed items in history.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '260px', overflowY: 'auto' }}>
                  {queue.filter(q => q.processed).slice(0, 10).map((item, idx) => (
                    <div key={item.id || idx} style={{ padding: '12px 14px', background: 'var(--bg-deep)', border: '1px solid var(--border-color)', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <p style={{ fontSize: 13, textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', color: 'var(--text-secondary)', fontWeight: 500 }}>{item.url}</p>
                        <p style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>Processed: {item.processedTime || item.addedTime}</p>
                      </div>
                      <span className="tag-badge" style={{ background: 'var(--color-success-soft)', color: 'var(--color-success)', borderColor: 'rgba(5, 150, 105, 0.2)' }}>Success</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Credits & Backup View */}
        {mobileTab === 'profile' && (
          <section className="content-area" style={{ display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '680px', margin: '0 auto', width: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 style={{ fontSize: 18, fontFamily: 'var(--font-display)', fontWeight: 700 }}>Credits &amp; Vault Backup</h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setShowOnboarding(true)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 12px',
                    borderRadius: 10,
                    border: '1px solid rgba(79, 70, 229, 0.25)',
                    background: 'var(--accent-soft)',
                    color: 'var(--accent-primary)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <HelpCircle size={14} />
                  <span>App Guide</span>
                </button>
                {appVersion && <span className="version-badge">{appVersion}</span>}
              </div>
            </div>

            {/* Credit Balance Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <h4 style={{ fontSize: 16, fontWeight: 700 }}>
                    Available Summaries:{' '}
                    <span style={{ color: 'var(--accent-primary)' }}>
                      {creditBalance.isUnlimited ? '∞ Unlimited' : creditBalance.remaining}
                    </span>
                  </h4>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 4 }}>
                    {creditBalance.isUnlimited
                      ? 'Unlimited summary package unlocked on this device.'
                      : `${Math.max(0, creditBalance.freeLimit - creditBalance.freeUsed)} starter free + ${creditBalance.purchasedCredits} purchased credits remaining.`}
                  </p>
                </div>
                <span className="tag-badge" style={{ fontSize: 11.5, padding: '4px 12px' }}>
                  {creditBalance.isUnlimited ? 'Unlimited' : creditBalance.purchasedCredits > 0 ? 'Package Active' : 'Starter Tier'}
                </span>
              </div>

              {!creditBalance.isUnlimited && (
                <div style={{ marginTop: '4px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: '6px', fontWeight: 600 }}>
                    <span>Credits Remaining</span>
                    <span style={{ color: creditBalance.remaining <= 0 ? 'var(--color-danger)' : 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>
                      {creditBalance.remaining} / {creditBalance.total} summaries
                    </span>
                  </div>
                  <div style={{ width: '100%', height: '8px', background: 'var(--bg-base)', border: '1px solid var(--border-color)', borderRadius: '999px', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${Math.min(100, (creditBalance.remaining / Math.max(1, creditBalance.total)) * 100)}%`,
                        height: '100%',
                        background: creditBalance.remaining <= 0 ? 'var(--color-danger)' : 'linear-gradient(90deg, #4f46e5, #0ea5e9)',
                        borderRadius: '999px',
                        transition: 'width 0.3s ease'
                      }}
                    />
                  </div>
                  {creditBalance.remaining <= 0 && (
                    <p style={{ color: 'var(--color-danger)', fontSize: 12.5, marginTop: '8px', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <AlertTriangle size={14} />
                      <span>You have used all available summaries. {isCapacitor ? 'Choose a credit pack below to continue!' : 'Redeem a promo code or add your own API key in Settings.'}</span>
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Upgrade Summary Credits */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px', background: 'linear-gradient(135deg, rgba(79, 70, 229, 0.05) 0%, rgba(14, 165, 233, 0.04) 100%)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <h4 style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ShoppingBag size={16} /> Upgrade Summary Credits
                  </h4>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 4 }}>
                    Prices shown in local currency ({playBilling.detectLocalCurrency()}). Tap any plan to submit a quick purchase request.
                  </p>
                </div>
                <a
                  href={PURCHASE_FORM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="action-btn btn-primary"
                  style={{ padding: '9px 14px', fontSize: 12.5 }}
                >
                  <ExternalLink size={13} />
                  <span>Request Upgrade</span>
                </a>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px' }}>
                {storeProducts.map((prod) => {
                  const isOwnedUnlimited = prod.amount === 'UNL' && creditBalance.isUnlimited;
                  return (
                    <a
                      key={prod.id}
                      href={isOwnedUnlimited ? undefined : PURCHASE_FORM_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        if (isOwnedUnlimited) e.preventDefault();
                      }}
                      style={{
                        textAlign: 'left',
                        padding: '14px',
                        borderRadius: '12px',
                        border: prod.badge ? '1px solid rgba(79, 70, 229, 0.35)' : '1px solid var(--border-color)',
                        background: prod.badge ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        cursor: isOwnedUnlimited ? 'not-allowed' : 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        color: 'var(--text-primary)',
                        textDecoration: 'none',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700 }}>{prod.title}</span>
                        {prod.badge && (
                          <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent-primary)', background: 'rgba(79, 70, 229, 0.14)', padding: '2px 7px', borderRadius: 999 }}>
                            {prod.badge}
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{prod.subtitle}</span>
                      <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent-primary)', marginTop: 4 }}>
                        {isOwnedUnlimited ? 'Unlocked' : prod.priceString}
                      </span>
                    </a>
                  );
                })}
              </div>
            </div>

            {/* Redeem Promo / Voucher Code Card */}
            <div className="glass-panel" style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <button
                type="button"
                onClick={() => setShowPromoCode((prev) => !prev)}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  width: '100%',
                  color: 'var(--text-primary)',
                }}
              >
                <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Key size={15} /> {isCapacitor ? 'Have a Promo / Gift Code?' : 'Redeem Package Code'}
                </span>
                {isCapacitor ? (showPromoCode ? <ChevronUp size={16} color="var(--text-muted)" /> : <ChevronDown size={16} color="var(--text-muted)" />) : null}
              </button>

              {(!isCapacitor || showPromoCode) && (
                <>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, lineHeight: 1.5 }}>
                    Enter a promotional or gift voucher code to unlock extra summaries on this device.
                  </p>
                  <form onSubmit={handleRedeemToken} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="url-input"
                      placeholder="TM-50-..."
                      value={redeemCode}
                      onChange={(e) => setRedeemCode(e.target.value)}
                      style={{ flex: 1, minWidth: '180px', fontFamily: 'var(--font-mono)' }}
                    />
                    <button
                      type="submit"
                      className="action-btn btn-primary"
                      disabled={redeemingToken || !redeemCode.trim()}
                    >
                      {redeemingToken ? 'Verifying...' : 'Redeem Code'}
                    </button>
                  </form>
                </>
              )}
            </div>

            {/* Feedback & Feature Requests Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <h4 style={{ fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <MessageSquare size={16} color="var(--accent-primary)" /> Feedback &amp; Feature Requests
                </h4>
                <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 4, lineHeight: 1.5 }}>
                  Found an issue or want a new feature? Share your thoughts and optionally attach a screenshot.
                </p>
              </div>

              <form onSubmit={handleSubmitFeedback} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className={`action-btn ${feedbackCategory === 'feedback' ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ flex: 1, justifyContent: 'center', padding: '8px 12px', fontSize: 12.5 }}
                    onClick={() => setFeedbackCategory('feedback')}
                  >
                    App Feedback / Bug
                  </button>
                  <button
                    type="button"
                    className={`action-btn ${feedbackCategory === 'feature' ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ flex: 1, justifyContent: 'center', padding: '8px 12px', fontSize: 12.5 }}
                    onClick={() => setFeedbackCategory('feature')}
                  >
                    Feature Request
                  </button>
                </div>

                <textarea
                  className="url-input"
                  rows={3}
                  placeholder={feedbackCategory === 'feature' ? 'Describe the feature you would love to see...' : 'Share your feedback or describe any issue...'}
                  value={feedbackMessage}
                  onChange={(e) => { setFeedbackMessage(e.target.value); setFeedbackSent(false); }}
                  style={{ resize: 'vertical', minHeight: 84, fontFamily: 'inherit' }}
                />

                <input
                  type="email"
                  className="url-input"
                  placeholder="Your email (optional, if you'd like a reply)"
                  value={feedbackEmail}
                  onChange={(e) => setFeedbackEmail(e.target.value)}
                />

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="action-btn btn-secondary"
                    style={{ padding: '8px 12px', fontSize: 12.5 }}
                    onClick={() => feedbackFileRef.current?.click()}
                  >
                    <Camera size={14} />
                    <span>{feedbackScreenshot ? 'Change Screenshot' : 'Attach Screenshot (Optional)'}</span>
                  </button>
                  {feedbackScreenshot && (
                    <button
                      type="button"
                      className="action-btn btn-secondary"
                      style={{ padding: '8px 10px', fontSize: 12, color: 'var(--color-danger)' }}
                      onClick={() => setFeedbackScreenshot('')}
                    >
                      Remove
                    </button>
                  )}
                  <input
                    ref={feedbackFileRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleFeedbackScreenshot}
                  />
                </div>

                {feedbackScreenshot && (
                  <img
                    src={feedbackScreenshot}
                    alt="Screenshot preview"
                    style={{ maxHeight: 150, width: 'auto', alignSelf: 'flex-start', borderRadius: 8, border: '1px solid var(--border-color)' }}
                  />
                )}

                <button
                  type="submit"
                  className="action-btn btn-primary"
                  disabled={submittingFeedback || !feedbackMessage.trim()}
                  style={{ justifyContent: 'center', padding: '11px 16px', fontSize: 13.5, fontWeight: 700 }}
                >
                  {submittingFeedback ? 'Sending...' : 'Send Feedback'}
                </button>

                {feedbackSent && (
                  <p style={{ fontSize: 12.5, color: '#10b981', fontWeight: 600 }}>
                    ✓ Thank you! Your feedback has been received.
                  </p>
                )}
              </form>
            </div>

            {/* Data Ownership & Local Backup Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <h4 style={{ fontSize: 15, fontWeight: 700 }}>On-Device Storage &amp; Backups</h4>
                <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 4, lineHeight: 1.5 }}>
                  Your notes, thumbnails, chats, and credits are stored 100% locally on this device — zero cloud database tracking. Export a backup anytime.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button type="button" className="action-btn" style={{ flex: 1, padding: '11px 14px' }} onClick={handleExportData}>
                  <Download size={15} />
                  <span>Export All Data (JSON)</span>
                </button>
                <button
                  type="button"
                  className="action-btn btn-secondary"
                  style={{ flex: 1, padding: '11px 14px' }}
                  onClick={() => importInputRef.current?.click()}
                >
                  <Upload size={15} />
                  <span>Import Backup</span>
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  style={{ display: 'none' }}
                  onChange={handleImportData}
                />
              </div>
            </div>

            {/* Local Preferences Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <h4 style={{ fontSize: 15, fontWeight: 700, borderBottom: '1px solid var(--border-color)', paddingBottom: '10px' }}>
                Local Device Preferences
              </h4>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  localStorage.setItem('tm_profile_name', profileName);
                  localStorage.setItem('tm_profile_platforms', JSON.stringify(profilePlatforms));
                  await Promise.all([
                    db.setSetting('profileName', profileName),
                    db.setSetting('profilePlatforms', profilePlatforms),
                  ]);
                  setProfileSavedFlash(true);
                  setTimeout(() => setProfileSavedFlash(false), 2500);
                }}
                style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 600 }}>Display Name (Stored Only on This Device)</label>
                  <input
                    type="text"
                    className="url-input"
                    placeholder="Enter a display name (optional)"
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    style={{ width: '100%' }}
                  />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <label style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 600 }}>Platforms Used</label>
                  <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', marginTop: '2px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={!!profilePlatforms.youtube}
                        onChange={(e) => setProfilePlatforms(prev => ({ ...prev, youtube: e.target.checked }))}
                        style={{ accentColor: 'var(--accent-primary)', width: '16px', height: '16px' }}
                      />
                      <span>YouTube</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={!!profilePlatforms.instagram}
                        onChange={(e) => setProfilePlatforms(prev => ({ ...prev, instagram: e.target.checked }))}
                        style={{ accentColor: 'var(--accent-primary)', width: '16px', height: '16px' }}
                      />
                      <span>Instagram</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={!!profilePlatforms.tiktok}
                        onChange={(e) => setProfilePlatforms(prev => ({ ...prev, tiktok: e.target.checked }))}
                        style={{ accentColor: 'var(--accent-primary)', width: '16px', height: '16px' }}
                      />
                      <span>TikTok</span>
                    </label>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginTop: '4px' }}>
                  <button type="submit" className="action-btn btn-primary" style={{ padding: '11px 22px' }}>
                    Save Preferences
                  </button>
                  {profileSavedFlash && (
                    <span style={{ fontSize: 12.5, color: 'var(--color-success)', fontWeight: 600 }}>
                      Saved locally
                    </span>
                  )}
                </div>
              </form>
            </div>

            {/* System Actions Area */}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="action-btn btn-secondary"
                style={{ flex: 1, padding: '12px' }}
                onClick={() => { setFeedbackSent(false); setShowFeedbackModal(true); }}
              >
                <MessageSquare size={16} color="var(--accent-primary)" />
                <span>Feedback</span>
              </button>

              <button
                type="button"
                className="action-btn btn-secondary"
                style={{ flex: 1, padding: '12px' }}
                onClick={() => setShowSettings(true)}
              >
                <Settings size={16} />
                <span>Settings</span>
              </button>

              <button
                type="button"
                className="action-btn"
                style={{
                  flex: 1,
                  background: 'var(--color-danger-soft)',
                  border: '1px solid rgba(220, 38, 38, 0.2)',
                  color: 'var(--color-danger)',
                  padding: '12px'
                }}
                onClick={handleLockVault}
              >
                <Lock size={16} />
                <span>Lock Vault</span>
              </button>
            </div>

            {/* Legal & Privacy Links */}
            <div style={{ display: 'flex', justifyContent: 'center', gap: '16px', flexWrap: 'wrap', padding: '4px 0 12px 0', fontSize: 12, color: 'var(--text-muted)' }}>
              <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'underline' }}>
                Privacy Policy
              </a>
              <span>•</span>
              <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'underline' }}>
                Terms of Service
              </a>
            </div>
          </section>
        )}

        {/* Queue Processing Progress Modal — replaces terminal console */}
        {showProgressModal && isIngesting && (
          <div className="modal-overlay" style={{ zIndex: 3500 }}>
            <div style={{
              width: 'min(520px, calc(100vw - 32px))',
              borderRadius: 18,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-color)',
              boxShadow: 'var(--shadow-lg)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              animation: 'toastIn 0.25s cubic-bezier(0.16,1,0.3,1)'
            }}>
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '16px 20px', borderBottom: '1px solid var(--border-color)',
                background: 'var(--bg-deep)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <Sparkles size={17} color="var(--accent-primary)" />
                  <span style={{ fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                    Processing Queue
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowProgressModal(false)}
                  style={{
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    fontSize: 12,
                    fontWeight: 600,
                    padding: '6px 12px',
                    borderRadius: 8,
                  }}
                >
                  Run in Background
                </button>
              </div>
              <div style={{ padding: 20 }}>
                <QueueProgressCard progress={queueProgress} />
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Split Reading View Modal */}
      {selectedNote && (
        <div className="modal-overlay" onClick={() => setSelectedNote(null)}>
          <div className="modal-container glass-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="tag-badge" style={{ verticalAlign: 'middle', marginRight: '8px' }}>
                  {(selectedNote.categoryPath || ['General']).join(' / ')}
                </span>
                <h2 style={{ display: 'inline-block', fontSize: 18, fontFamily: 'Outfit', fontWeight: 600, verticalAlign: 'middle' }}>
                  {selectedNote.title}
                </h2>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  type="button"
                  className="action-btn"
                  style={{
                    padding: '6px 12px',
                    fontSize: '12px',
                    background: 'var(--bg-base)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-color)',
                  }}
                  onClick={() => setShowNoteShareMenu(true)}
                  title="Share full page, link, or export"
                >
                  <Share2 size={13} />
                  <span>Share</span>
                </button>
                <button
                  type="button"
                  className="action-btn"
                  style={{
                    padding: '6px 12px',
                    fontSize: '12px',
                    background: isEditingContent ? 'var(--accent-primary)' : 'var(--bg-base)',
                    color: isEditingContent ? '#fff' : 'var(--text-primary)',
                    border: '1px solid var(--border-color)',
                  }}
                  onClick={() => {
                    if (!isEditingContent) {
                      setEditNoteTitle(selectedNote.title || '');
                      setEditNoteUrl(selectedNote.url || '');
                      setEditNoteBody(noteContent);
                    }
                    setIsEditingContent(!isEditingContent);
                  }}
                >
                  <Edit2 size={13} />
                  <span>{isEditingContent ? 'Cancel Edit' : 'Edit Note'}</span>
                </button>
                <button className="modal-close-btn" onClick={() => setSelectedNote(null)}>
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="note-modal-review-bar">
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Note Status:
              </span>
              {renderNoteReviewCheckboxes(selectedNote, false)}
            </div>

            <div className="modal-content-split">
              {/* Left Column: AI Markdown Summary or In-Place Note Editor */}
              <div className="modal-left-pane">
                {loadingNote ? (
                  <div style={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center' }}>
                    <RefreshCw className="animate-spin" size={24} color="#8b5cf6" />
                  </div>
                ) : isEditingContent ? (
                  <form onSubmit={handleSaveNoteContent} style={{ display: 'flex', flexDirection: 'column', gap: '14px', height: '100%' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Note Title</label>
                      <input
                        type="text"
                        className="url-input"
                        value={editNoteTitle}
                        onChange={(e) => setEditNoteTitle(e.target.value)}
                        required
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Source / Reference URL (Optional)</label>
                      <input
                        type="url"
                        className="url-input"
                        placeholder="https://github.com/..."
                        value={editNoteUrl}
                        onChange={(e) => setEditNoteUrl(e.target.value)}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1 }}>
                      <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Markdown Content</label>
                      <textarea
                        className="url-input"
                        value={editNoteBody}
                        onChange={(e) => setEditNoteBody(e.target.value)}
                        style={{ flex: 1, minHeight: '260px', resize: 'vertical', fontFamily: 'monospace', fontSize: '13px', lineHeight: 1.55 }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                      <button
                        type="button"
                        className="action-btn"
                        style={{ background: 'var(--bg-elevated)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }}
                        onClick={() => setIsEditingContent(false)}
                        disabled={savingNoteContent}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="action-btn"
                        disabled={savingNoteContent}
                        style={{ background: 'var(--accent-primary)', color: '#fff' }}
                      >
                        <Save size={14} />
                        <span>{savingNoteContent ? 'Saving...' : 'Save Changes'}</span>
                      </button>
                    </div>
                  </form>
                ) : noteContent.startsWith('Failed to load') || noteContent.startsWith('Error reading') ? (
                  <div style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                    height: '100%', gap: 10, color: 'var(--text-muted)', textAlign: 'center', padding: 24
                  }}>
                    <FileText size={36} strokeWidth={1.2} />
                    <p style={{ fontSize: 13.5, margin: 0 }}>{noteContent}</p>
                    <button className="action-btn" onClick={() => loadNoteContent(selectedNote)}
                      style={{ background: 'var(--bg-base)', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 12, padding: '8px 14px' }}>
                      <RefreshCw size={12} /> Retry
                    </button>
                  </div>
                ) : !noteContent.trim() ? (
                  <div style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                    height: '100%', gap: 10, color: 'var(--text-muted)', textAlign: 'center', padding: 24
                  }}>
                    <FileText size={36} strokeWidth={1.2} />
                    <p style={{ fontSize: 13.5, margin: 0 }}>This note has no content yet.</p>
                    <p style={{ fontSize: 12, margin: 0 }}>Re-process the source URL from the queue to generate it.</p>
                  </div>
                ) : (
                  renderMarkdown(noteContent)
                )}
              </div>

              {/* Right Column: Source Link and Details */}
              <div className="modal-right-pane">
                {isEditingMeta ? (
                  <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px', flexGrow: 1 }}>
                    <h3 style={{ fontSize: 15, fontWeight: 700, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '8px' }}>Edit Metadata</h3>
                    
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Category Path</label>
                      <select 
                        className="depth-select" 
                        value={editCategorySelect} 
                        onChange={(e) => setEditCategorySelect(e.target.value)}
                        style={{ width: '100%', padding: '10px 12px' }}
                      >
                        {existingCategoryPaths.map(path => (
                          <option key={path} value={path}>{path}</option>
                        ))}
                        <option value="NEW_CATEGORY">-- Create New Category --</option>
                      </select>
                    </div>

                    {editCategorySelect === 'NEW_CATEGORY' && (
                      <div style={{ display: 'flex', gap: '12px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1 }}>
                          <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Main Category</label>
                          <input 
                            type="text" 
                            className="url-input" 
                            placeholder="e.g. AI" 
                            value={newMainCategory} 
                            onChange={(e) => setNewMainCategory(e.target.value)} 
                            style={{ padding: '10px 12px' }}
                          />
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1 }}>
                          <label style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Subcategory</label>
                          <input 
                            type="text" 
                            className="url-input" 
                            placeholder="e.g. Agents" 
                            value={newSubCategory} 
                            onChange={(e) => setNewSubCategory(e.target.value)} 
                            style={{ padding: '10px 12px' }}
                          />
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Tags (comma-separated)</label>
                      <input 
                        type="text" 
                        className="url-input" 
                        placeholder="e.g. Option Trading, Stocks" 
                        value={editTagsInput} 
                        onChange={(e) => setEditTagsInput(e.target.value)} 
                        style={{ width: '100%', padding: '10px 12px' }}
                      />
                    </div>

                    <div style={{ display: 'flex', gap: '12px', marginTop: '12px' }}>
                      <button 
                        type="button" 
                        className="action-btn" 
                        style={{ flex: 1, justifyContent: 'center' }} 
                        onClick={handleSaveMetadata}
                        disabled={savingMeta}
                      >
                        {savingMeta ? 'Saving...' : 'Save Changes'}
                      </button>
                      <button 
                        type="button" 
                        className="action-btn" 
                        style={{ flex: 1, justifyContent: 'center', background: 'rgba(255,255,255,0.05)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }} 
                        onClick={() => setIsEditingMeta(false)}
                        disabled={savingMeta}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                    {/* Tab Navigation */}
                    <div className="view-toggle-container" style={{ display: 'flex', marginBottom: '16px', width: '100%' }}>
                      <button
                        type="button"
                        onClick={() => setChatTab('details')}
                        className={`view-toggle-btn ${chatTab === 'details' ? 'active' : ''}`}
                        style={{ flex: 1, justifyContent: 'center' }}
                      >
                        Source Details
                      </button>
                      <button
                        type="button"
                        onClick={() => setChatTab('chat')}
                        className={`view-toggle-btn ${chatTab === 'chat' ? 'active' : ''}`}
                        style={{ flex: 1, justifyContent: 'center' }}
                      >
                        Chat Bot
                      </button>
                    </div>

                    {chatTab === 'details' ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                        <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                          <h3 style={{ fontSize: 15, fontWeight: 700 }}>Source Metadata</h3>
                          
                          {/* YouTube Iframe Player if applicable */}
                          {getYoutubeEmbed(selectedNote.url) ? (
                            <div style={{ position: 'relative', paddingBottom: '56.25%', height: 0, overflow: 'hidden', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                              <iframe
                                src={getYoutubeEmbed(selectedNote.url)}
                                style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }}
                                frameBorder="0"
                                allowFullScreen
                              />
                            </div>
                          ) : (
                            // Offline Blob or Fallback CDN Thumbnail
                            (selectedNote.thumbnailBlob || selectedNote.thumbnailUrl || selectedNote.displayUrl) && (
                              <div style={{ height: '200px', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                                <img 
                                  src={getNoteThumbnailSrc(selectedNote)} 
                                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                  alt="Thumbnail preview"
                                />
                              </div>
                            )
                          )}

                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: 13 }}>
                            {selectedNote.url && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span style={{ color: 'var(--text-secondary)' }}>Source Link:</span>
                                <a href={selectedNote.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent-primary)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                  <span>{getNoteSourceInfo(selectedNote).linkLabel}</span>
                                  <ExternalLink size={12} />
                                </a>
                              </div>
                            )}
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <span style={{ color: 'var(--text-secondary)' }}>Saved At:</span>
                              <span style={{ color: 'var(--text-primary)' }}>{selectedNote.dateProcessed}</span>
                            </div>
                          </div>
                        </div>

                        <div className="glass-panel" style={{ padding: '24px', flexGrow: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                          <h3 style={{ fontSize: 15, fontWeight: 700 }}>Keywords & Taxonomy</h3>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                            {selectedNote.tags.length > 0 ? (
                              selectedNote.tags.map(tag => (
                                <span key={tag} className="tag-badge" style={{ fontSize: 12 }}>{tag}</span>
                              ))
                            ) : (
                              <span style={{ color: 'var(--text-muted)', fontSize: 13, fontStyle: 'italic' }}>No tags assigned</span>
                            )}
                          </div>
                          <div style={{ marginTop: '16px', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                            <p style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '6px' }}>Folder Location:</p>
                            <code style={{ background: 'var(--bg-base)', padding: '4px 8px', borderRadius: '4px', display: 'block', wordBreak: 'break-all' }}>
                              {selectedNote.filePath}
                            </code>
                          </div>
                          
                          <button
                            type="button"
                            className="action-btn"
                            style={{
                              width: '100%',
                              marginTop: '16px',
                              background: 'var(--accent-soft)',
                              color: 'var(--accent-primary)',
                              border: '1px solid rgba(79, 70, 229, 0.28)',
                              justifyContent: 'center'
                            }}
                            onClick={() => setIsEditingMeta(true)}
                          >
                            <Edit2 size={14} />
                            <span>Edit Classification &amp; Tags</span>
                          </button>
                          <button
                            type="button"
                            className="action-btn"
                            style={{
                              width: '100%',
                              marginTop: '8px',
                              background: 'var(--color-danger-soft)',
                              color: 'var(--color-danger)',
                              border: '1px solid rgba(220, 38, 38, 0.22)',
                              justifyContent: 'center'
                            }}
                            onClick={handleDeleteNote}
                            disabled={deletingNote}
                          >
                            <Trash2 size={14} />
                            <span>{deletingNote ? 'Deleting...' : 'Delete Note'}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="chat-container">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                          <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            Scope: Only this note
                          </span>
                          <button
                            onClick={handleResetChat}
                            className="chat-reset-btn"
                            style={{ border: 'none', margin: 0, padding: '4px 8px' }}
                          >
                            Reset Chat
                          </button>
                        </div>

                        <div className="chat-messages">
                          {chatMessages.length === 0 ? (
                            <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--text-muted)', padding: '20px' }}>
                              <p style={{ fontSize: '13px' }}>Ask follow-up questions about this note.</p>
                            </div>
                          ) : (
                            chatMessages.map((msg, index) => (
                              <div key={index} className={`chat-message ${msg.role}`}>
                                <span style={{ fontWeight: 600, fontSize: '11px', marginBottom: '4px', opacity: 0.8 }}>
                                  {msg.role === 'user' ? 'You' : 'TreeMind AI'}
                                </span>
                                <div style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                              </div>
                            ))
                          )}
                          {sendingMessage && (
                            <div className="chat-message model" style={{ alignSelf: 'flex-start', padding: '12px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                              <RefreshCw className="animate-spin" size={14} color="#8b5cf6" />
                              <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Thinking...</span>
                            </div>
                          )}
                        </div>

                        <form onSubmit={handleSendMessage} className="chat-input-container">
                          <input
                            type="text"
                            className="chat-input"
                            placeholder="Ask a question about this note..."
                            value={chatInput}
                            onChange={(e) => setChatInput(e.target.value)}
                            disabled={sendingMessage}
                          />
                          <button
                            type="submit"
                            className="action-btn"
                            style={{ padding: '10px 18px' }}
                            disabled={sendingMessage || !chatInput.trim()}
                          >
                            Send
                          </button>
                        </form>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Share Note / Page Options Modal */}
      {showNoteShareMenu && selectedNote && (
        <div className="modal-overlay" style={{ zIndex: 4000 }} onClick={() => setShowNoteShareMenu(false)}>
          <div
            className="glass-panel"
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--bg-elevated)',
              borderRadius: '14px',
              padding: '24px',
              width: 'min(430px, calc(100vw - 32px))',
              boxShadow: 'var(--shadow-lg)',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              border: '1px solid var(--border-color)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: 16, fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Share2 size={16} color="var(--accent-primary)" />
                <span>Share Full Page</span>
              </h3>
              <button className="modal-close-btn" onClick={() => setShowNoteShareMenu(false)}>
                <X size={18} />
              </button>
            </div>

            <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
              Includes title, category, tags, source link, and complete summary for <strong>{selectedNote.title}</strong>.
            </p>

            {chatMessages.length > 0 && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={shareIncludeChat}
                  onChange={(e) => setShareIncludeChat(e.target.checked)}
                  style={{ accentColor: 'var(--accent-primary)', width: 15, height: 15 }}
                />
                <span>Include Chat Bot Q&amp;A ({chatMessages.length} message{chatMessages.length === 1 ? '' : 's'})</span>
              </label>
            )}

            <button
              type="button"
              className="action-btn"
              style={{ width: '100%', justifyContent: 'center', background: 'var(--accent-primary)', color: '#fff' }}
              onClick={async () => {
                try {
                  const res = await shareService.shareNoteNativeOrWeb(selectedNote, {
                    includeChat: shareIncludeChat,
                    chatMessages,
                  });
                  if (res.method === 'clipboard') {
                    toast('Full page copied to clipboard!', 'success');
                  }
                  if (res.method !== 'canceled') {
                    setShowNoteShareMenu(false);
                  }
                } catch (err) {
                  toast('Share failed: ' + err.message, 'error');
                }
              }}
            >
              <Share2 size={15} />
              <span>Share via Apps</span>
            </button>

            <button
              type="button"
              className="action-btn"
              style={{ width: '100%', justifyContent: 'center', background: '#0f172a', color: '#fff' }}
              onClick={async () => {
                try {
                  const shareUrl = await shareService.buildShareUrl(selectedNote, {
                    includeChat: shareIncludeChat,
                    chatMessages,
                  });
                  await navigator.clipboard.writeText(shareUrl);
                  if (shareUrl.length > 8000) {
                    toast('Share link copied! Note: long pages may exceed URL limits in some chat apps — use Share via Apps or .html for very long notes.', 'info');
                  } else {
                    toast('Shareable page link copied to clipboard!', 'success');
                  }
                  setShowNoteShareMenu(false);
                } catch (err) {
                  toast('Could not copy link: ' + err.message, 'error');
                }
              }}
            >
              <Globe size={15} />
              <span>Copy Shareable Web Link</span>
            </button>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <button
                type="button"
                className="action-btn"
                style={{ justifyContent: 'center', background: 'var(--bg-base)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', padding: '10px 12px', fontSize: 12.5 }}
                onClick={async () => {
                  try {
                    const text = shareService.formatNoteAsText(selectedNote, {
                      includeChat: shareIncludeChat,
                      chatMessages,
                    });
                    await navigator.clipboard.writeText(text);
                    toast('Full page text copied!', 'success');
                    setShowNoteShareMenu(false);
                  } catch (err) {
                    toast('Copy failed: ' + err.message, 'error');
                  }
                }}
              >
                <Copy size={14} />
                <span>Copy Text</span>
              </button>

              <button
                type="button"
                className="action-btn"
                style={{ justifyContent: 'center', background: 'var(--bg-base)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', padding: '10px 12px', fontSize: 12.5 }}
                onClick={async () => {
                  try {
                    const md = shareService.formatNoteAsMarkdown(selectedNote, {
                      includeChat: shareIncludeChat,
                      chatMessages,
                    });
                    await navigator.clipboard.writeText(md);
                    toast('Markdown copied!', 'success');
                    setShowNoteShareMenu(false);
                  } catch (err) {
                    toast('Copy failed: ' + err.message, 'error');
                  }
                }}
              >
                <FileText size={14} />
                <span>Copy Markdown</span>
              </button>

              <button
                type="button"
                className="action-btn"
                style={{ justifyContent: 'center', background: 'var(--bg-base)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', padding: '10px 12px', fontSize: 12.5 }}
                onClick={() => {
                  const file = shareService.downloadNoteFile(selectedNote, 'md', {
                    includeChat: shareIncludeChat,
                    chatMessages,
                  });
                  toast(`Downloaded ${file}`, 'success');
                  setShowNoteShareMenu(false);
                }}
              >
                <FileDown size={14} />
                <span>Download .md</span>
              </button>

              <button
                type="button"
                className="action-btn"
                style={{ justifyContent: 'center', background: 'var(--bg-base)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', padding: '10px 12px', fontSize: 12.5 }}
                onClick={() => {
                  const file = shareService.downloadNoteFile(selectedNote, 'html', {
                    includeChat: shareIncludeChat,
                    chatMessages,
                  });
                  toast(`Downloaded ${file}`, 'success');
                  setShowNoteShareMenu(false);
                }}
              >
                <Download size={14} />
                <span>Download .html</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Feedback & Feature Requests Modal */}
      {showFeedbackModal && (
        <div className="modal-overlay" onClick={() => setShowFeedbackModal(false)}>
          <div className="modal-container glass-panel settings-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontFamily: 'Outfit', fontSize: 18, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                <MessageSquare size={18} color="var(--accent-primary)" /> Feedback &amp; Feature Requests
              </h2>
              <button className="modal-close-btn" onClick={() => setShowFeedbackModal(false)}>
                <X size={18} />
              </button>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 6, lineHeight: 1.5 }}>
              Have a feature idea or ran into an issue? Let us know! You can also attach a screenshot.
            </p>

            <form onSubmit={handleSubmitFeedback} style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 14 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={`action-btn ${feedbackCategory === 'feedback' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, justifyContent: 'center', padding: '9px 12px', fontSize: 13 }}
                  onClick={() => setFeedbackCategory('feedback')}
                >
                  App Feedback / Bug
                </button>
                <button
                  type="button"
                  className={`action-btn ${feedbackCategory === 'feature' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, justifyContent: 'center', padding: '9px 12px', fontSize: 13 }}
                  onClick={() => setFeedbackCategory('feature')}
                >
                  Feature Request
                </button>
              </div>

              <textarea
                className="url-input"
                rows={4}
                placeholder={feedbackCategory === 'feature' ? 'Describe the new feature you would love to see...' : 'Share your feedback or describe any issue...'}
                value={feedbackMessage}
                onChange={(e) => { setFeedbackMessage(e.target.value); setFeedbackSent(false); }}
                style={{ resize: 'vertical', minHeight: 100, fontFamily: 'inherit' }}
              />

              <input
                type="email"
                className="url-input"
                placeholder="Your email (optional, if you'd like a reply)"
                value={feedbackEmail}
                onChange={(e) => setFeedbackEmail(e.target.value)}
              />

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="action-btn btn-secondary"
                  style={{ padding: '8px 12px', fontSize: 12.5 }}
                  onClick={() => feedbackFileRef.current?.click()}
                >
                  <Camera size={14} />
                  <span>{feedbackScreenshot ? 'Change Screenshot' : 'Attach Screenshot (Optional)'}</span>
                </button>
                {feedbackScreenshot && (
                  <button
                    type="button"
                    className="action-btn btn-secondary"
                    style={{ padding: '8px 10px', fontSize: 12, color: 'var(--color-danger)' }}
                    onClick={() => setFeedbackScreenshot('')}
                  >
                    Remove
                  </button>
                )}
              </div>

              {feedbackScreenshot && (
                <img
                  src={feedbackScreenshot}
                  alt="Screenshot preview"
                  style={{ maxHeight: 150, width: 'auto', alignSelf: 'flex-start', borderRadius: 8, border: '1px solid var(--border-color)' }}
                />
              )}

              <button
                type="submit"
                className="action-btn btn-primary"
                disabled={submittingFeedback || !feedbackMessage.trim()}
                style={{ justifyContent: 'center', padding: '11px 16px', fontSize: 13.5, fontWeight: 700 }}
              >
                {submittingFeedback ? 'Sending...' : 'Send Feedback'}
              </button>

              {feedbackSent && (
                <p style={{ fontSize: 12.5, color: '#10b981', fontWeight: 600 }}>
                  ✓ Thank you! Your feedback has been received.
                </p>
              )}
            </form>
          </div>
        </div>
      )}

      {/* Settings Modal */}
      {showSettings && (
        <div className="modal-overlay" onClick={() => setShowSettings(false)}>
          <div className="modal-container glass-panel settings-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontFamily: 'Outfit', fontSize: 18, fontWeight: 600 }}>App Settings</h2>
              <button className="modal-close-btn" onClick={() => setShowSettings(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveSettings} style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginTop: '12px' }}>
              <div className="settings-field">
                <label>Local Device PIN (Optional)</label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input 
                    type="password"
                    className="url-input"
                    placeholder={savedLocalPin ? 'Update local PIN' : 'Set a PIN to lock vault on this device'}
                    value={newLocalPin}
                    onChange={(e) => setNewLocalPin(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  {savedLocalPin && (
                    <button
                      type="button"
                      className="action-btn"
                      style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', border: '1px solid rgba(239, 68, 68, 0.25)' }}
                      onClick={async () => {
                        await db.setSetting('localPin', '');
                        setSavedLocalPin('');
                        setNewLocalPin('');
                        toast('Local device PIN removed.', 'success');
                      }}
                    >
                      Clear PIN
                    </button>
                  )}
                </div>
              </div>

              <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowAdvancedSettings((prev) => !prev)}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    width: '100%',
                    color: 'var(--text-secondary)',
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  <span>Advanced: Self-Hosted / Bring Your Own Key (BYOK)</span>
                  {showAdvancedSettings ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>

                {showAdvancedSettings && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '14px' }}>
                    <div className="settings-field">
                      <label>Custom Server URL (Optional)</label>
                      <input 
                        type="url"
                        className="url-input"
                        placeholder="Leave blank for default TreeMind Cloud"
                        value={serverUrl}
                        onChange={(e) => setServerUrl(e.target.value)}
                      />
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: '4px' }}>
                        Only needed if you self-host your own TreeMind extraction backend
                      </span>
                    </div>

                    <div className="settings-field">
                      <label>Google Gemini API Key (Primary BYOK)</label>
                      <input
                        type="password"
                        className="url-input"
                        placeholder="Paste your GEMINI_API_KEY (hidden)"
                        autoComplete="off"
                        spellCheck={false}
                        onCopy={(e) => e.preventDefault()}
                        onCut={(e) => e.preventDefault()}
                        value={geminiKey}
                        onChange={(e) => setGeminiKey(e.target.value)}
                      />
                    </div>

                    <div className="settings-field">
                      <label>Backup Google Gemini API Key (Optional)</label>
                      <input
                        type="password"
                        className="url-input"
                        placeholder="Optional secondary GEMINI_BACKUP_API_KEY"
                        autoComplete="off"
                        spellCheck={false}
                        onCopy={(e) => e.preventDefault()}
                        onCut={(e) => e.preventDefault()}
                        value={geminiBackupKey}
                        onChange={(e) => setGeminiBackupKey(e.target.value)}
                      />
                    </div>

                    <div className="settings-field">
                      <label>NVIDIA Backup API Key (Optional BYOK)</label>
                      <input
                        type="password"
                        className="url-input"
                        placeholder="Paste your NVIDIA_API_KEY (hidden)"
                        autoComplete="off"
                        spellCheck={false}
                        onCopy={(e) => e.preventDefault()}
                        onCut={(e) => e.preventDefault()}
                        value={nvidiaKey}
                        onChange={(e) => setNvidiaKey(e.target.value)}
                      />
                    </div>

                    <div className="settings-field">
                      <label>Secondary NVIDIA Backup Key (Optional)</label>
                      <input
                        type="password"
                        className="url-input"
                        placeholder="Optional NVIDIA_BACKUP_API_KEY"
                        autoComplete="off"
                        spellCheck={false}
                        onCopy={(e) => e.preventDefault()}
                        onCut={(e) => e.preventDefault()}
                        value={nvidiaBackupKey}
                        onChange={(e) => setNvidiaBackupKey(e.target.value)}
                      />
                    </div>

                    <div className="settings-field">
                      <label>Apify API Token (Optional BYOK)</label>
                      <input 
                        type="password"
                        className="url-input"
                        placeholder="Paste your APIFY_TOKEN (hidden)"
                        autoComplete="off"
                        spellCheck={false}
                        onCopy={(e) => e.preventDefault()}
                        onCut={(e) => e.preventDefault()}
                        value={apifyToken}
                        onChange={(e) => setApifyToken(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: 'var(--text-muted)', borderTop: '1px solid var(--border-color)', paddingTop: '12px' }}>
                <span>{appVersion || WEB_APP_VERSION}</span>
                <div style={{ display: 'flex', gap: '12px' }}>
                  <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'underline' }}>
                    Privacy
                  </a>
                  <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'underline' }}>
                    Terms
                  </a>
                </div>
              </div>

              {settingsStatus && (
                <p style={{ 
                  color: settingsStatus.includes('success') ? '#10b981' : '#ef4444', 
                  fontSize: 13, 
                  fontWeight: 600 
                }}>
                  {settingsStatus}
                </p>
              )}

              <button type="submit" className="action-btn" style={{ marginTop: '4px', justifyContent: 'center' }}>
                Save Settings
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar */}
      <nav className="bottom-nav-bar">
        <button
          type="button"
          className={`bottom-nav-item ${mobileTab === 'home' ? 'active' : ''}`}
          onClick={() => setMobileTab('home')}
        >
          <Home size={20} />
          <span>Home</span>
        </button>
        <button
          type="button"
          className={`bottom-nav-item ${mobileTab === 'folders' ? 'active' : ''}`}
          onClick={() => setMobileTab('folders')}
        >
          <Folder size={20} />
          <span>Folders</span>
        </button>
        <button
          type="button"
          className={`bottom-nav-item ${mobileTab === 'queue' ? 'active' : ''}`}
          onClick={() => setMobileTab('queue')}
        >
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <RefreshCw size={20} className={isIngesting ? 'animate-spin' : ''} />
            {(isIngesting || queue.filter(q => !q.processed && !q.failed).length > 0) && (
              <span style={{
                position: 'absolute',
                top: -2,
                right: -5,
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: isIngesting ? 'var(--color-success)' : 'var(--accent-primary)',
                border: '1.5px solid #fff',
              }} />
            )}
          </span>
          <span>Queue</span>
        </button>
        <button
          type="button"
          className={`bottom-nav-item ${mobileTab === 'profile' ? 'active' : ''}`}
          onClick={() => setMobileTab('profile')}
        >
          <Wallet size={20} />
          <span>Credits</span>
        </button>
      </nav>
    </div>
  );
}
