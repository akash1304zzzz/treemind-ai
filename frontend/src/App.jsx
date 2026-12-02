import React, { useState, useEffect, useMemo, useRef } from 'react';
import posthog from 'posthog-js';
import Fuse from 'fuse.js';
import { SendIntent } from '@mindlib-capacitor/send-intent';
import { App as CapApp } from '@capacitor/app';
import CalendarView from './CalendarView';
import AdminView from './AdminView';
import { useUI, AutoScrollConsole } from './ui.jsx';
import * as db from './services/storage.js';
import { parseToken, verifyToken } from './services/tokenService.js';
import {
  Folder,
  FolderOpen,
  Search,
  Plus,
  Play,
  Clock,
  Settings,
  Lock,
  X,
  ExternalLink,
  ChevronRight,
  RefreshCw,
  Sliders,
  CheckCircle,
  Shield,
  FileText,
  Edit2,
  Home,
  User,
  Camera,
  Grid,
  Network,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Calendar as CalendarIcon,
  Key,
  Download,
  Upload,
  Trash2
} from 'lucide-react';

const API_BASE = ''; // Proxy-less since Vite serves from same domain in production, but we fallback to port 5000 in dev
// Capacitor Android: app runs from local assets, needs explicit backend URL
const isCapacitor = window.Capacitor !== undefined;
const CLOUD_URL = 'https://treemind-ai.vercel.app';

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
  
  // Profile & Credit Balance State
  const [profileName, setProfileName] = useState(() => localStorage.getItem('tm_profile_name') || '');
  const [profileEmail, setProfileEmail] = useState(() => localStorage.getItem('tm_profile_email') || '');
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
  const [geminiKey, setGeminiKey] = useState('');
  const [nvidiaKey, setNvidiaKey] = useState('');
  const [apifyToken, setApifyToken] = useState('');
  const [newLocalPin, setNewLocalPin] = useState('');
  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem('treemind_server_url') || '');
  const API_URL = useMemo(() => {
    if (serverUrl) return serverUrl.replace(/\/$/, '');
    if (isCapacitor) return CLOUD_URL;
    return ''; // In dev, Vite proxy forwards /api → backend
  }, [serverUrl]);


  const [settingsStatus, setSettingsStatus] = useState('');

  // Logs & Ingestion Console State
  const [showConsole, setShowConsole] = useState(false);
  const [consoleLogs, setConsoleLogs] = useState('');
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
  const [showShareModal, setShowShareModal] = useState(false);
  const [shareFolder, setShareFolder] = useState(''); // "" = Auto
  const [newShareFolder, setNewShareFolder] = useState('');
  const [shareUserNote, setShareUserNote] = useState('');
  const [urlQueued, setUrlQueued] = useState(false); // brief success flash after queuing
  const [showAllNotes, setShowAllNotes] = useState(false);
  const [editingCategoryPath, setEditingCategoryPath] = useState(null); // e.g. [root] or [root, sub]
  const [renameInputValue, setRenameInputValue] = useState('');
  const [appVersion, setAppVersion] = useState('');
  
  const lastIntentUrlRef = useRef('');
  const thumbnailObjectUrlsRef = useRef(new Map());

  // Custom Share UI Accordion States
  const [isFolderSelectorOpen, setIsFolderSelectorOpen] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState({});

  // Admin Dashboard State — page-based routing (no router needed)
  // 'app' = normal local-first app, 'admin-login' = admin password page, 'admin' = admin dashboard
  const [viewMode, setViewMode] = useState('app');
  const [adminPassword, setAdminPassword] = useState('');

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
        if (isActive) handleIntent();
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
        if (settings.nvidiaKey) setNvidiaKey(settings.nvidiaKey);
        if (settings.apifyToken) setApifyToken(settings.apifyToken);
        if (settings.serverUrl) {
          setServerUrl(settings.serverUrl);
          localStorage.setItem('treemind_server_url', settings.serverUrl);
        }
        if (settings.profileName) setProfileName(settings.profileName);
        if (settings.profileEmail) setProfileEmail(settings.profileEmail);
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

      const res = await fetch(`${API_URL}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Bypass-Tunnel-Reminder': 'true'
        },
        body: JSON.stringify({
          noteSummary: cleanBody,
          message: text,
          history: existingHistory,
          geminiKey: geminiKey || undefined,
          nvidiaKey: nvidiaKey || undefined,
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
    
    // Initialize metadata editor states
    setIsEditingMeta(false);
    setEditCategorySelect(note.categoryPath ? note.categoryPath.join(' / ') : 'General');
    setEditTagsInput(note.tags ? note.tags.join(', ') : '');
    setNewMainCategory('');
    setNewSubCategory('');
 
    try {
      const freshNote = (await db.getNoteById(note.id)) || note;
      setSelectedNote(freshNote);
      const text = freshNote.markdownContent || '';
      const cleaned = text.replace(/^---[\s\S]*?---\n*/, '');
      const cleanContent = cleaned.replace(/<!-- CHAT_HISTORY_JSON:[\s\S]*?-->/g, '').trim();
      setNoteContent(cleanContent);
    } catch (e) {
      setNoteContent('Error reading local note: ' + e.message);
    } finally {
      setLoadingNote(false);
    }
  };

  // Add URL to local IndexedDB Queue
  const handleAddToQueue = async (e, folderOverride = null) => {
    e.preventDefault();
    if (!newUrl || isQueueing) return;

    const latestBalance = await db.getCreditBalance();
    setCreditBalance(latestBalance);
    if (!latestBalance.isUnlimited && latestBalance.remaining <= 0) {
      toast('No summary credits remaining! Redeem a package token or buy more summaries in My Profile.', 'error');
      return;
    }

    setIsQueueing(true);
    try {
      const saved = await db.addToQueue({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        url: newUrl.trim(),
        depth,
        folder: folderOverride || '',
        userNote: shareUserNote || '',
        addedAt: new Date().toISOString(),
        status: 'pending',
      });

      if (saved) {
        setUrlQueued(true);
        posthog.capture('video_queued', { url: newUrl, depth });
        setConsoleLogs(prev => prev + `[System] Queued URL locally: ${newUrl} with depth: ${depth}\n`);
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

  const handleRemoveQueueItem = async (id) => {
    await db.removeFromQueue(id);
    await fetchData();
    toast('Removed item from queue.', 'success');
  };

  // Trigger Stateless Extraction for Pending Local Queue Items
  const triggerIngestion = async () => {
    const balance = await db.getCreditBalance();
    setCreditBalance(balance);
    if (!balance.isUnlimited && balance.remaining <= 0) {
      toast('No summary credits left! Redeem a package token in My Profile to continue.', 'error');
      setMobileTab('profile');
      return;
    }

    const pendingItems = await db.getPendingQueueItems();
    if (pendingItems.length === 0) {
      toast('No pending URLs in your queue.', 'info');
      return;
    }

    setIsIngesting(true);
    setShowConsole(true);
    posthog.capture('queue_ingestion_started');
    const runHeader = `\n════ Extraction run — ${new Date().toLocaleString()} ════\n`;
    setConsoleLogs(prev => prev + runHeader + `[Ingest] Processing ${pendingItems.length} local queue item(s)...\n`);

    const existingCats = Array.from(
      new Set(
        notes
          .filter(n => n.categoryPath && n.categoryPath.length > 0)
          .map(n => n.categoryPath.join(' / '))
      )
    );

    let processedSuccess = 0;

    try {
      for (let idx = 0; idx < pendingItems.length; idx++) {
        const item = pendingItems[idx];

        const currentBalance = await db.getCreditBalance();
        if (!currentBalance.isUnlimited && currentBalance.remaining <= 0) {
          setConsoleLogs(prev => prev + `[Limit] Credit balance exhausted. Stopping queue.\n`);
          toast('Credits exhausted! Redeem a package token in My Profile to process remaining items.', 'error');
          break;
        }

        if (idx > 0) {
          setConsoleLogs(prev => prev + `[Ingest] Processing next item (${idx + 1}/${pendingItems.length})...\n`);
        }

        const res = await fetch(`${API_URL}/api/extract`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Bypass-Tunnel-Reminder': 'true'
          },
          body: JSON.stringify({
            url: item.url,
            depth: item.depth || 'Detailed Notes',
            existingCategories: existingCats,
            geminiKey: geminiKey || undefined,
            nvidiaKey: nvidiaKey || undefined,
            apifyToken: apifyToken || undefined,
            folder: item.folder || undefined,
            userNote: item.userNote || undefined,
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
                setConsoleLogs(prev => prev + line + '\n');
              }
            }
          }
        }

        if (buffer) {
          if (buffer.startsWith('__METADATA__:')) {
            try {
              metadata = JSON.parse(buffer.substring(13));
            } catch (e) {}
          } else if (buffer.trim()) {
            setConsoleLogs(prev => prev + buffer + '\n');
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

          setConsoleLogs(prev => prev + `[Device] Saved "${extracted.title}" locally to IndexedDB.\n`);
          await fetchData();
        } else {
          const err = metadata ? metadata.error : 'Unknown extraction error (the server may have timed out — try again)';
          setConsoleLogs(prev => prev + `[Error] Extraction failed: ${err}\n`);
          toast(`Extraction failed: ${err}`, 'error');
        }
      }

      if (processedSuccess > 0) {
        toast(`Saved ${processedSuccess} note${processedSuccess !== 1 ? 's' : ''} to your device!`, 'success');
      }
    } catch (e) {
      setConsoleLogs(prev => prev + `[Error] Connection error: ${e.message}\n`);
      toast('Connection error during extraction: ' + e.message, 'error');
    } finally {
      setIsIngesting(false);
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
        db.setSetting('nvidiaKey', nvidiaKey.trim()),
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

  // Helper to extract nested categories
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
      keys: ['title', 'tags', 'snippet'],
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

    // Sort newest first (by dateProcessed)
    return list.sort((a, b) => {
      const dateA = a.dateProcessed || '';
      const dateB = b.dateProcessed || '';
      return dateB.localeCompare(dateA);
    });
  }, [notes, activeCategory, searchQuery, fuse]);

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
    
    // Simple custom regex markdown formatter
    const formatted = md
      .replace(/^### (.*$)/gim, '<h3 style="color:var(--text-primary); margin:16px 0 8px 0; font-size:1.15rem; font-weight:600;">$1</h3>')
      .replace(/^## (.*$)/gim, '<h2 style="color:var(--text-primary); border-bottom:1px solid var(--border-color); padding-bottom:6px; margin:24px 0 12px 0; font-size:1.35rem; font-weight:600;">$1</h2>')
      .replace(/^# (.*$)/gim, '<h1 style="color:var(--text-primary); margin:28px 0 14px 0; font-size:1.6rem; font-weight:700;">$1</h1>')
      .replace(/\*\*(.*?)\*\*/g, '<strong style="color:var(--accent-primary); font-weight:600;">$1</strong>')
      .replace(/\*(.*?)\*/g, '<em style="color:var(--text-secondary);">$1</em>')
      .replace(/`(.*?)`/g, '<code style="background:var(--bg-base); padding:2px 6px; border-radius:4px; font-family:monospace; font-size:0.9em; color:var(--accent-primary);">$1</code>')
      .replace(/^\s*-\s*\[\s*\]\s*(.*$)/gim, '<li style="list-style-type:none; margin-left:0; margin-bottom:6px;">⬜ $1</li>')
      .replace(/^\s*-\s*\[\s*[xX]\s*\]\s*(.*$)/gim, '<li style="list-style-type:none; margin-left:0; margin-bottom:6px; color:#9ca3af; text-decoration:line-through;">✅ $1</li>')
      .replace(/^\s*-\s*(.*$)/gim, '<li style="margin-left:18px; margin-bottom:6px;">$1</li>')
      .replace(/\n/g, '<br />');

    return (
      <div 
        className="markdown-body" 
        dangerouslySetInnerHTML={{ __html: formatted }} 
      />
    );
  };

  const getYoutubeEmbed = (url) => {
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
              <button
                type="button"
                onClick={(e) => { e.preventDefault(); setViewMode('admin-login'); }}
                style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  color: 'var(--text-muted)', fontSize: 12, marginTop: 16,
                  display: 'flex', alignItems: 'center', gap: 4, margin: '16px auto 0 auto'
                }}
              >
                <Shield size={12} /> Admin Voucher Tool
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

            <button 
              className="action-btn"
              disabled={isQueueing}
              style={{
                background: urlQueued ? '#16a34a' : 'var(--accent-primary)',
                color: '#fff',
                width: '100%',
                padding: '16px',
                justifyContent: 'center',
                fontSize: 16,
                fontWeight: 600,
                marginTop: '12px'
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
      )}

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
          <span className="logo-text">TreeMind AI</span>
        </div>

        {/* Mobile-only Folders page header */}
        <div className="folders-page-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div className="logo-icon" style={{ width: 30, height: 30 }}>
              <Sliders size={15} color="#fff" />
            </div>
            <div>
              <p style={{ fontFamily: 'Outfit', fontWeight: 700, fontSize: 17, color: 'var(--text-primary)', lineHeight: 1.2 }}>TreeMind AI</p>
              <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>Folders &amp; Categories</p>
            </div>
          </div>
        </div>

        <div className="nav-buttons-container">
          <button 
            className={`cat-btn ${!activeCategory && mobileTab === 'home' ? 'active' : ''}`}
            onClick={() => { setActiveCategory(null); setMobileTab('home'); }}
          >
            <span>All Notes</span>
            <FileText size={16} />
          </button>

          <button 
            className={`cat-btn ${mobileTab === 'profile' ? 'active' : ''}`}
            onClick={() => { setActiveCategory(null); setMobileTab('profile'); }}
          >
            <span>My Profile</span>
            <User size={16} />
          </button>

          <div style={{ height: '1px', background: 'rgba(255,255,255,0.05)', margin: '8px 0' }} />

          {Object.keys(categoriesMap).map((root) => {
            const subs = Array.from(categoriesMap[root]);
            const isExpanded = !!expandedCategories[root];
            const isRootActive = activeCategory?.root === root && !activeCategory.sub;
            const isEditingRoot = editingCategoryPath && editingCategoryPath.length === 1 && editingCategoryPath[0] === root;
            
            return (
              <div key={root} className="cat-group">
                <div className="cat-row" style={{ alignItems: 'center' }}>
                  {isEditingRoot ? (
                    <input
                      type="text"
                      className="url-input"
                      style={{ flexGrow: 1, padding: '8px 12px', fontSize: '13.5px', background: 'var(--bg-deep)', border: '1px solid var(--accent-primary)' }}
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
                      <span>{root}</span>
                    </button>
                  )}
                  {subs.length > 0 && (
                    <button 
                      onClick={() => toggleCategoryExpand(root)}
                      className="cat-expand-btn"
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
                      
                      return (
                        <div key={sub} className="sub-cat-row" style={{ alignItems: 'center' }}>
                          {isEditingSub ? (
                            <input
                              type="text"
                              className="url-input"
                              style={{ flexGrow: 1, padding: '6px 10px', fontSize: '12.5px', background: 'var(--bg-deep)', border: '1px solid var(--accent-primary)' }}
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
                              <ChevronRight size={10} />
                              <span>{sub}</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Sidebar Footer Controls */}
        <div className="sidebar-footer" style={{ flexDirection: 'column' }}>
          <div style={{ 
            fontSize: '11px', 
            color: 'var(--text-muted)', 
            display: 'flex', 
            alignItems: 'center', 
            gap: '6px', 
            padding: '6px 12px',
            background: 'rgba(255, 255, 255, 0.02)',
            borderRadius: '8px',
            border: '1px solid rgba(255, 255, 255, 0.03)',
            justifyContent: 'space-between',
            width: '100%',
            boxSizing: 'border-box',
            marginBottom: '4px'
          }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#10b981', display: 'inline-block' }}></span>
              <span>On Device</span>
            </span>
            <strong style={{ color: 'var(--accent-primary)' }}>
              {creditBalance.isUnlimited ? '∞' : `${creditBalance.remaining} left`}
            </strong>
          </div>
          <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
            <button 
              className="action-btn" 
              style={{ 
                background: 'rgba(255,255,255,0.03)', 
                border: '1px solid var(--border-color)',
                color: 'var(--text-secondary)',
                flexGrow: 1,
                justifyContent: 'center',
                padding: '10px'
              }}
              onClick={() => setShowSettings(true)}
            >
              <Settings size={16} />
              <span>Settings</span>
            </button>
            
            <button 
              className="action-btn" 
              style={{ 
                background: 'rgba(239, 68, 68, 0.1)', 
                border: '1px solid rgba(239, 68, 68, 0.2)',
                color: '#f87171',
                padding: '10px'
              }}
              onClick={handleLockVault}
              title="Lock Device Vault"
            >
              <Lock size={16} />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Panel */}
      <main className={`main-dashboard ${mobileTab === 'folders' ? 'mobile-hide-main' : ''}`}>
        {/* Header Search */}
        <header className="header-bar">
          <div>
            <h2 style={{ fontFamily: 'Outfit', fontSize: 20 }}>
              {mobileTab === 'queue' ? 'Processing Queue' :
               mobileTab === 'profile' ? 'Profile & Credits' :
               activeCategory 
                ? `${activeCategory.root} ${activeCategory.sub ? `› ${activeCategory.sub}` : ''}`
                : 'Dashboard'}
            </h2>
            <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              {mobileTab === 'queue' ? `${queue.filter(q => !q.processed).length} pending items` :
               mobileTab === 'profile' ? `Device-Only Storage • ${creditBalance.isUnlimited ? 'Unlimited' : `${creditBalance.remaining} credits left`}` :
               `${notes.length} note${notes.length !== 1 ? 's' : ''} saved on device`}
            </p>
          </div>

          <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
            {mobileTab === 'home' && (
              <div className="search-container">
                <Search size={16} color="var(--text-muted)" />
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
              <div className="view-toggle-container" style={{ display: 'flex', background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.06)', borderRadius: '8px', padding: '3px', gap: '2px' }}>
                <button
                  className={`view-toggle-btn ${dashboardView === 'grid' ? 'active' : ''}`}
                  onClick={() => setDashboardView('grid')}
                  style={{ padding: '6px 12px', border: 'none', display: 'flex', gap: '6px', alignItems: 'center' }}
                >
                  <Grid size={14} />
                  <span>Grid</span>
                </button>
                <button
                  className={`view-toggle-btn ${dashboardView === 'calendar' ? 'active' : ''}`}
                  onClick={() => setDashboardView('calendar')}
                  style={{ padding: '6px 12px', border: 'none', display: 'flex', gap: '6px', alignItems: 'center' }}
                >
                  <CalendarIcon size={14} />
                  <span>Calendar</span>
                </button>
              </div>
            )}
          </div>
        </header>
        {/* Minimalist Ingest Button & Form Drawer */}
        {mobileTab === 'home' && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', margin: '24px 0', width: '100%', boxSizing: 'border-box' }}>
            {!showIngestForm ? (
              <button 
                onClick={() => setShowIngestForm(true)}
                className="action-btn"
                style={{
                  background: 'var(--accent-primary)',
                  color: '#fff',
                  borderRadius: '24px',
                  padding: '14px 32px',
                  fontSize: '15px',
                  fontWeight: 600,
                  boxShadow: 'var(--shadow-md)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  border: 'none',
                  cursor: 'pointer',
                  transition: 'all var(--transition-fast)'
                }}
              >
                <Plus size={18} />
                <span>Ingest Link</span>
              </button>
            ) : (
              <section className="paste-container glass-panel" style={{ width: 'calc(100% - 80px)', margin: '0 40px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                  <span style={{ fontSize: '13px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Paste Source URL</span>
                  <button
                    onClick={() => setShowIngestForm(false)}
                    style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}
                  >
                    <X size={16} />
                  </button>
                </div>
                <form onSubmit={handleAddToQueue} style={{ display: 'flex', width: '100%', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', width: '100%', gap: '12px', alignItems: 'center' }}>
                    <input
                      type="url"
                      className="url-input"
                      placeholder="Paste Instagram Reel, YouTube, or Facebook Reel URL here..."
                      value={newUrl}
                      onChange={(e) => setNewUrl(e.target.value)}
                      required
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
                  </div>
                  
                  <div style={{ display: 'flex', width: '100%', gap: '12px', alignItems: 'center', marginTop: '4px' }}>
                    <input
                      type="text"
                      className="url-input"
                      placeholder="Why are you saving this? (Optional - Helps AI summarize better)"
                      value={shareUserNote}
                      onChange={(e) => setShareUserNote(e.target.value)}
                      style={{ background: 'rgba(0,0,0,0.1)' }}
                    />
                    <button type="submit" className="action-btn" disabled={isQueueing}
                      style={{ minWidth: '140px', background: urlQueued ? '#16a34a' : 'var(--accent-primary)', color: '#fff', transition: 'background 0.3s', opacity: isQueueing ? 0.6 : 1 }}>
                      {urlQueued ? '✓ Queued!' : isQueueing ? 'Queuing...' : 'Add to Queue'}
                    </button>
                  </div>
                </form>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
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
                Select a date on the calendar to view saved reels.
              </div>
            ) : (searchQuery.trim().length > 0 || showAllNotes || dashboardView === 'calendar') ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                  <h3 style={{ fontSize: '15px', fontWeight: 700 }}>
                    {dashboardView === 'calendar' ? `Reels Saved on ${selectedDate}` : searchQuery ? `Search Results for "${searchQuery}"` : 'All Processing History'}
                  </h3>
                  {showAllNotes && !searchQuery && dashboardView !== 'calendar' && (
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
                
                {calendarFilteredNotes.length === 0 ? (
                  <div className="empty-state">
                    <Folder size={48} style={{ strokeWidth: 1.2, color: 'var(--text-muted)', marginBottom: 16 }} />
                    <h3>No Notes Found</h3>
                    <p style={{ fontSize: 13, marginTop: 4, maxWidth: 320 }}>
                      {searchQuery ? 'Try adjusting your search terms.' : 'Paste a video URL above and hit Queue Ingest.'}
                    </p>
                  </div>
                ) : (
                  <div className="grid-layout">
                    {calendarFilteredNotes.map((note) => {
                      const isYoutube = note.url.includes('youtube.com') || note.url.includes('youtu.be') || note.url.includes('shorts');
                      const isFacebook = note.url.includes('facebook.com') || note.url.includes('fb.watch') || note.url.includes('fb.com');
                      return (
                        <div 
                          key={note.id} 
                          className="clip-card glass-panel"
                          onClick={() => loadNoteContent(note)}
                        >
                          <div className="clip-card-body" style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '24px' }}>
                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                                <span style={{ fontSize: 10, color: 'var(--accent-primary)', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                                  {isYoutube ? 'YouTube' : isFacebook ? 'Facebook' : 'Instagram'}
                                </span>
                                <span className="clip-date" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{note.dateProcessed}</span>
                              </div>
                              <h3 className="clip-title" style={{ marginTop: '4px', fontSize: 16, lineHeight: 1.4, color: 'var(--text-primary)', fontWeight: 600 }}>{note.title}</h3>
                              <p className="clip-snippet" style={{ color: 'var(--text-secondary)', fontSize: 13, display: '-webkit-box', WebKitLineClamp: 3, WebKitBoxOrient: 'vertical', overflow: 'hidden', margin: '8px 0 16px 0', lineHeight: 1.5 }}>
                                {note.snippet || 'No description preview available.'}
                              </p>
                            </div>
                            
                            <div>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '14px' }}>
                                {note.tags && note.tags.length > 0 ? (
                                  note.tags.slice(0, 4).map(tag => (
                                    <span key={tag} className="tag-badge" style={{ fontSize: 11 }}>{tag}</span>
                                  ))
                                ) : (
                                  <span style={{ color: 'var(--text-muted)', fontSize: 11, fontStyle: 'italic' }}>No tags</span>
                                )}
                              </div>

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
                    <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13.5 }}>
                      No notes processed yet. Paste a link above to start!
                    </div>
                  ) : (
                    calendarFilteredNotes.slice(0, 3).map((note) => {
                      const isYoutube = note.url.includes('youtube.com') || note.url.includes('youtu.be') || note.url.includes('shorts');
                      const isFacebook = note.url.includes('facebook.com') || note.url.includes('fb.watch') || note.url.includes('fb.com');
                      
                      // Icons matching Stitch styles
                      const iconColor = isYoutube ? '#ba1a1a' : isFacebook ? '#006591' : '#db2777';
                      const IconComponent = isYoutube ? Play : isFacebook ? FileText : Camera;
                      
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
                          <span style={{ fontSize: '14.5px', fontWeight: 600, color: 'var(--text-primary)', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', flexGrow: 1, marginRight: '16px' }}>
                            {note.title}
                          </span>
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


        {/* Mobile Queue View */}
        {mobileTab === 'queue' && (
          <section className="content-area" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: 16, fontWeight: 700 }}>Processing Queue</h3>
              {queue.filter(q => !q.processed).length > 0 && (
                <button
                  type="button"
                  className="action-btn"
                  style={{
                    background: isIngesting ? '#7c3aed' : 'var(--accent-primary)',
                    color: '#fff',
                    padding: '8px 16px'
                  }}
                  onClick={triggerIngestion}
                  disabled={isIngesting}
                >
                  <RefreshCw className={isIngesting ? 'animate-spin' : ''} size={14} />
                  <span style={{ fontSize: 12 }}>{isIngesting ? 'Processing...' : 'Process Queue'}</span>
                </button>
              )}
            </div>

            {/* Processing status card (when actively ingesting) */}
            {isIngesting && (
              <div className="glass-panel" style={{ padding: '20px', border: '1px solid rgba(14, 165, 233, 0.3)', background: 'var(--accent-glow)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                  <RefreshCw className="animate-spin" size={18} color="var(--accent-primary)" />
                  <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--accent-primary)' }}>Processing your video...</span>
                </div>
                {consoleLogs && (
                  <AutoScrollConsole text={consoleLogs} style={{ maxHeight: '140px', fontSize: 11 }} />
                )}
              </div>
            )}

            {/* Queue List Table */}
            <div className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-secondary)' }}>Pending Items ({queue.filter(q => !q.processed).length})</h4>

              {queue.filter(q => !q.processed).length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic', padding: '10px 0' }}>No pending URLs in the queue.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {queue.filter(q => !q.processed).map((item, idx) => (
                    <div key={item.id || idx} style={{ padding: '12px', background: 'var(--bg-base)', border: '1px solid var(--border-color)', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <p style={{ fontSize: 13, fontWeight: 600, textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}>{item.url}</p>
                        <p style={{ fontSize: 11, color: 'var(--text-muted)' }}>Added: {item.addedTime || 'Recent'} • {item.depth}</p>
                      </div>
                      <span className="tag-badge" style={{ background: 'var(--bg-elevated)', color: 'var(--accent-primary)', fontSize: 10 }}>Queued</span>
                      {item.id && (
                        <button
                          type="button"
                          onClick={() => handleRemoveQueueItem(item.id)}
                          title="Remove from queue"
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', padding: '4px' }}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="glass-panel" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <h4 style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-secondary)' }}>Recently Processed</h4>
              {queue.filter(q => q.processed).length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic', padding: '10px 0' }}>No processed items in history.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '250px', overflowY: 'auto' }}>
                  {queue.filter(q => q.processed).slice(0, 10).map((item, idx) => (
                    <div key={item.id || idx} style={{ padding: '12px', background: 'var(--bg-base)', border: '1px solid var(--border-color)', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', opacity: 0.75 }}>
                      <div style={{ minWidth: 0, flex: 1, marginRight: '12px' }}>
                        <p style={{ fontSize: 13, textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>{item.url}</p>
                        <p style={{ fontSize: 11, color: 'var(--text-muted)' }}>Processed: {item.processedTime || item.addedTime}</p>
                      </div>
                      <span className="tag-badge" style={{ background: 'var(--bg-elevated)', color: '#10b981', fontSize: 10 }}>Success</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Mobile Profile View */}
        {mobileTab === 'profile' && (
          <section className="content-area" style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '640px', margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: 18, fontFamily: 'Outfit', fontWeight: 700 }}>My Account & Credits</h3>
              {appVersion && <span className="version-badge">{appVersion}</span>}
            </div>

            {/* Credit Balance Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h4 style={{ fontSize: 16, fontWeight: 600 }}>
                    Available Summaries:{' '}
                    <span style={{ color: 'var(--accent-primary)' }}>
                      {creditBalance.isUnlimited ? '∞ Unlimited' : creditBalance.remaining}
                    </span>
                  </h4>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 4 }}>
                    {creditBalance.isUnlimited
                      ? 'Unlimited summary package unlocked on this device.'
                      : `${Math.max(0, creditBalance.freeLimit - creditBalance.freeUsed)} starter free + ${creditBalance.purchasedCredits} purchased credits remaining.`}
                  </p>
                </div>
                <span className="tag-badge" style={{ background: 'rgba(139, 92, 246, 0.15)', color: '#c084fc', border: '1px solid rgba(139, 92, 246, 0.3)', fontSize: 11, padding: '4px 12px' }}>
                  {creditBalance.isUnlimited ? 'Unlimited' : creditBalance.purchasedCredits > 0 ? 'Package Active' : 'Starter Tier'}
                </span>
              </div>

              {!creditBalance.isUnlimited && (
                <div style={{ marginTop: '4px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: '6px', fontWeight: 500 }}>
                    <span>Credits Remaining</span>
                    <span style={{ color: creditBalance.remaining <= 0 ? '#ef4444' : 'var(--text-primary)' }}>
                      {creditBalance.remaining} / {creditBalance.total} summaries
                    </span>
                  </div>
                  <div style={{ width: '100%', height: '8px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', overflow: 'hidden' }}>
                    <div 
                      style={{ 
                        width: `${Math.min(100, (creditBalance.remaining / Math.max(1, creditBalance.total)) * 100)}%`, 
                        height: '100%', 
                        background: creditBalance.remaining <= 0 ? '#ef4444' : 'linear-gradient(90deg, #8b5cf6, #c084fc)',
                        borderRadius: '4px',
                        transition: 'width 0.3s ease'
                      }}
                    />
                  </div>
                  {creditBalance.remaining <= 0 && (
                    <p style={{ color: '#ef4444', fontSize: 12, marginTop: '8px', fontWeight: 500 }}>
                      ⚠️ You have used all available summaries. Purchase a credit package and redeem your token below!
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Redeem Package Token Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px', background: 'radial-gradient(ellipse at top right, rgba(139, 92, 246, 0.12), transparent)' }}>
              <div>
                <h4 style={{ fontSize: 15, fontWeight: 700, color: '#c084fc', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Key size={16} /> Redeem Package Code
                </h4>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 6, lineHeight: 1.5 }}>
                  Bought a 50, 100, or Unlimited summary package on our website? Paste your token code below to unlock credits immediately on this device.
                </p>
              </div>

              <form onSubmit={handleRedeemToken} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  className="url-input"
                  placeholder="TM-50-..."
                  value={redeemCode}
                  onChange={(e) => setRedeemCode(e.target.value)}
                  style={{ flex: 1, minWidth: '180px', fontFamily: 'monospace' }}
                />
                <button
                  type="submit"
                  className="action-btn"
                  disabled={redeemingToken || !redeemCode.trim()}
                  style={{
                    background: 'linear-gradient(90deg, #8b5cf6, #c084fc)',
                    border: 'none',
                    color: '#fff',
                    padding: '12px 20px',
                    fontWeight: 600,
                    opacity: redeemingToken || !redeemCode.trim() ? 0.6 : 1
                  }}
                >
                  {redeemingToken ? 'Verifying...' : 'Redeem Token'}
                </button>
              </form>

              <button 
                type="button" 
                className="action-btn"
                style={{
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  justifyContent: 'center',
                  padding: '12px',
                  fontWeight: 600
                }}
                onClick={() => window.open('https://treemind.ai', '_blank')}
              >
                <ExternalLink size={14} style={{ marginRight: 6 }} />
                Buy More Summary Packages on Website
              </button>
            </div>

            {/* Data Ownership & Local Backup Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <h4 style={{ fontSize: 15, fontWeight: 700 }}>On-Device Storage & Backups</h4>
                <p style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 4, lineHeight: 1.5 }}>
                  Your notes, thumbnails, chats, and credits are stored 100% locally on this device — zero cloud database tracking. Export a backup anytime.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button type="button" className="action-btn" style={{ flex: 1, justifyContent: 'center', padding: '12px' }} onClick={handleExportData}>
                  <Download size={15} />
                  <span>Export All Data (JSON)</span>
                </button>
                <button
                  type="button"
                  className="action-btn"
                  style={{ flex: 1, justifyContent: 'center', padding: '12px', background: 'var(--bg-elevated)', border: '1px solid var(--border-color)', color: 'var(--text-primary)' }}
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

            {/* Profile Info Form Card */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <h4 style={{ fontSize: 15, fontWeight: 700, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '8px' }}>
                Local Profile Preferences
              </h4>
              
              <form 
                onSubmit={async (e) => {
                  e.preventDefault();
                  localStorage.setItem('tm_profile_name', profileName);
                  localStorage.setItem('tm_profile_email', profileEmail);
                  localStorage.setItem('tm_profile_platforms', JSON.stringify(profilePlatforms));
                  await Promise.all([
                    db.setSetting('profileName', profileName),
                    db.setSetting('profileEmail', profileEmail),
                    db.setSetting('profilePlatforms', profilePlatforms),
                  ]);
                  setProfileSavedFlash(true);
                  setTimeout(() => setProfileSavedFlash(false), 2500);
                }} 
                style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Full Name</label>
                  <input 
                    type="text" 
                    className="url-input" 
                    placeholder="Enter your name" 
                    value={profileName} 
                    onChange={(e) => setProfileName(e.target.value)} 
                    style={{ width: '100%', padding: '10px 12px' }}
                  />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Email Address</label>
                  <input 
                    type="email" 
                    className="url-input" 
                    placeholder="Enter your email" 
                    value={profileEmail} 
                    onChange={(e) => setProfileEmail(e.target.value)} 
                    style={{ width: '100%', padding: '10px 12px' }}
                  />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Social Platforms Used</label>
                  <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', marginTop: '4px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: 13 }}>
                      <input 
                        type="checkbox" 
                        checked={!!profilePlatforms.youtube} 
                        onChange={(e) => setProfilePlatforms(prev => ({ ...prev, youtube: e.target.checked }))}
                        style={{ accentColor: '#8b5cf6', width: '16px', height: '16px' }}
                      />
                      <span>YouTube</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: 13 }}>
                      <input 
                        type="checkbox" 
                        checked={!!profilePlatforms.instagram} 
                        onChange={(e) => setProfilePlatforms(prev => ({ ...prev, instagram: e.target.checked }))}
                        style={{ accentColor: '#8b5cf6', width: '16px', height: '16px' }}
                      />
                      <span>Instagram</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: 13 }}>
                      <input 
                        type="checkbox" 
                        checked={!!profilePlatforms.tiktok} 
                        onChange={(e) => setProfilePlatforms(prev => ({ ...prev, tiktok: e.target.checked }))}
                        style={{ accentColor: '#8b5cf6', width: '16px', height: '16px' }}
                      />
                      <span>TikTok</span>
                    </label>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginTop: '4px' }}>
                  <button type="submit" className="action-btn" style={{ padding: '12px 24px' }}>
                    Save Profile
                  </button>
                  {profileSavedFlash && (
                    <span style={{ fontSize: 12, color: '#10b981', fontWeight: 600, animation: 'pulse 1.5s infinite' }}>
                      ✓ Profile settings saved successfully!
                    </span>
                  )}
                </div>
              </form>
            </div>

            {/* System Actions Area */}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <button 
                className="action-btn"
                style={{
                  flex: 1,
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  justifyContent: 'center',
                  padding: '12px'
                }}
                onClick={() => setShowSettings(true)}
              >
                <Settings size={16} style={{ marginRight: 8 }} />
                Settings & Keys
              </button>

              <button 
                className="action-btn"
                style={{
                  flex: 1,
                  background: 'rgba(139, 92, 246, 0.08)',
                  border: '1px solid rgba(139, 92, 246, 0.25)',
                  color: '#c084fc',
                  justifyContent: 'center',
                  padding: '12px'
                }}
                onClick={() => setViewMode('admin-login')}
              >
                <Shield size={16} style={{ marginRight: 8 }} />
                Admin Vouchers
              </button>

              <button 
                className="action-btn"
                style={{
                  flex: 1,
                  background: 'rgba(239, 68, 68, 0.05)',
                  border: '1px solid rgba(239, 68, 68, 0.15)',
                  color: '#ef4444',
                  justifyContent: 'center',
                  padding: '12px'
                }}
                onClick={handleLockVault}
              >
                <Lock size={16} style={{ marginRight: 8 }} />
                Lock Vault
              </button>
            </div>
          </section>
        )}

        {/* Processing Modal — replaces the old terminal drawer */}
        {showConsole && isIngesting && (
          <div className="modal-overlay" style={{ zIndex: 3500, background: 'rgba(3, 4, 6, 0.7)' }}>
            <div style={{
              width: 'min(560px, calc(100vw - 40px))',
              borderRadius: 16,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-color)',
              boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              animation: 'toastIn 0.3s cubic-bezier(0.16,1,0.3,1)'
            }}>
              {/* Header */}
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '16px 20px', borderBottom: '1px solid var(--border-color)',
                background: 'var(--bg-base)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <RefreshCw className="animate-spin" size={16} color="var(--accent-primary)" />
                  <span style={{ fontSize: 14, fontWeight: 600 }}>Processing Video</span>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    onClick={() => setConsoleLogs('')}
                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 11, fontWeight: 500 }}
                  >
                    Clear
                  </button>
                  <button
                    onClick={() => setShowConsole(false)}
                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
              {/* Log content */}
              {consoleLogs ? (
                <AutoScrollConsole text={consoleLogs} style={{ maxHeight: '320px', flex: 1 }} />
              ) : (
                <div style={{ padding: '24px', color: 'var(--text-muted)', fontSize: 13, textAlign: 'center' }}>
                  Waiting for pipeline output...
                </div>
              )}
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
                  {selectedNote.categoryPath.join(' / ')}
                </span>
                <h2 style={{ display: 'inline-block', fontSize: 18, fontFamily: 'Outfit', fontWeight: 600, verticalAlign: 'middle' }}>
                  {selectedNote.title}
                </h2>
              </div>
              <button className="modal-close-btn" onClick={() => setSelectedNote(null)}>
                <X size={20} />
              </button>
            </div>

            <div className="modal-content-split">
              {/* Left Column: AI Markdown Summary */}
              <div className="modal-left-pane">
                {loadingNote ? (
                  <div style={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center' }}>
                    <RefreshCw className="animate-spin" size={24} color="#8b5cf6" />
                  </div>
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
                    <div style={{ display: 'flex', background: 'rgba(255, 255, 255, 0.02)', border: '1px solid rgba(255, 255, 255, 0.05)', borderRadius: '8px', padding: '3px', marginBottom: '16px', gap: '4px' }}>
                      <button
                        type="button"
                        onClick={() => setChatTab('details')}
                        className={`view-toggle-btn ${chatTab === 'details' ? 'active' : ''}`}
                        style={{ flex: 1, padding: '8px', border: 'none', fontSize: '13px', fontWeight: 600 }}
                      >
                        Video Details
                      </button>
                      <button
                        type="button"
                        onClick={() => setChatTab('chat')}
                        className={`view-toggle-btn ${chatTab === 'chat' ? 'active' : ''}`}
                        style={{ flex: 1, padding: '8px', border: 'none', fontSize: '13px', fontWeight: 600 }}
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
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <span style={{ color: 'var(--text-secondary)' }}>Source Link:</span>
                              <a href={selectedNote.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent-primary)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                <span>Open Video</span>
                                <ExternalLink size={12} />
                              </a>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <span style={{ color: 'var(--text-secondary)' }}>Processed At:</span>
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
                            className="action-btn"
                            style={{
                              width: '100%',
                              marginTop: '20px',
                              background: 'var(--accent-glow)',
                              color: 'var(--accent-primary)',
                              border: '1px solid var(--accent-primary)',
                              justifyContent: 'center'
                            }}
                            onClick={() => setIsEditingMeta(true)}
                          >
                            ✏️ Edit Classification & Tags
                          </button>
                          <button 
                            className="action-btn"
                            style={{
                              width: '100%',
                              marginTop: '10px',
                              background: 'rgba(239, 68, 68, 0.08)',
                              color: '#ef4444',
                              border: '1px solid rgba(239, 68, 68, 0.25)',
                              justifyContent: 'center'
                            }}
                            onClick={handleDeleteNote}
                            disabled={deletingNote}
                          >
                            🗑️ {deletingNote ? 'Deleting...' : 'Delete Note'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="chat-container">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                          <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            Scope: Only this video overview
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
                              <p style={{ fontSize: '13px' }}>Ask follow-up questions about this video summary.</p>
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
                            placeholder="Ask a question about this video..."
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

      {/* Settings Modal */}
      {showSettings && (
        <div className="modal-overlay" onClick={() => setShowSettings(false)}>
          <div className="modal-container glass-panel settings-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontFamily: 'Outfit', fontSize: 18, fontWeight: 600 }}>Credentials Configuration</h2>
              <button className="modal-close-btn" onClick={() => setShowSettings(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveSettings} style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginTop: '12px' }}>
              <div className="settings-field">
                <label>Server URL (for mobile app)</label>
                <input 
                  type="url"
                  className="url-input"
                  placeholder="e.g. http://192.168.1.100:5000"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                />
                <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: '4px' }}>
                  Set this to your PC's local IP if using the Android app
                </span>
              </div>
              <div className="settings-field">
                <label>Google Gemini API Key</label>
                <input 
                  type="password"
                  className="url-input"
                  placeholder="Paste GEMINI_API_KEY (hidden)"
                  autoComplete="off"
                  spellCheck={false}
                  onCopy={(e) => e.preventDefault()}
                  onCut={(e) => e.preventDefault()}
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                />
              </div>

              <div className="settings-field">
                <label>NVIDIA API Key</label>
                <input 
                  type="password"
                  className="url-input"
                  placeholder="Paste NVIDIA_API_KEY (hidden)"
                  autoComplete="off"
                  spellCheck={false}
                  onCopy={(e) => e.preventDefault()}
                  onCut={(e) => e.preventDefault()}
                  value={nvidiaKey}
                  onChange={(e) => setNvidiaKey(e.target.value)}
                />
              </div>

              <div className="settings-field">
                <label>Apify API Token</label>
                <input 
                  type="password"
                  className="url-input"
                  placeholder="Paste APIFY_TOKEN (hidden)"
                  autoComplete="off"
                  spellCheck={false}
                  onCopy={(e) => e.preventDefault()}
                  onCut={(e) => e.preventDefault()}
                  value={apifyToken}
                  onChange={(e) => setApifyToken(e.target.value)}
                />
              </div>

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

              {settingsStatus && (
                <p style={{ 
                  color: settingsStatus.includes('success') ? '#10b981' : '#ef4444', 
                  fontSize: 13, 
                  fontWeight: 600 
                }}>
                  {settingsStatus}
                </p>
              )}

              <button type="submit" className="action-btn" style={{ marginTop: '8px', justifyContent: 'center' }}>
                Save Settings
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar */}
      <nav className="bottom-nav-bar">
        <button 
          className={`bottom-nav-item ${mobileTab === 'home' ? 'active' : ''}`}
          onClick={() => setMobileTab('home')}
        >
          <Home size={20} />
          <span>Home</span>
        </button>
        <button 
          className={`bottom-nav-item ${mobileTab === 'folders' ? 'active' : ''}`}
          onClick={() => setMobileTab('folders')}
        >
          <Folder size={20} />
          <span>Folders</span>
        </button>
        <button 
          className={`bottom-nav-item ${mobileTab === 'queue' ? 'active' : ''}`}
          onClick={() => setMobileTab('queue')}
        >
          <RefreshCw size={20} />
          <span>Queue</span>
        </button>
        <button 
          className={`bottom-nav-item ${mobileTab === 'profile' ? 'active' : ''}`}
          onClick={() => setMobileTab('profile')}
        >
          <User size={20} />
          <span>Profile</span>
        </button>
      </nav>
    </div>
  );
}
