/**
 * Local IndexedDB-backed storage service for TreeMind AI.
 * Replaces remote Supabase persistence with 100% on-device storage.
 */

const DB_NAME = 'treemind_local_db';
const DB_VERSION = 1;

const STORES = {
  NOTES: 'notes',
  QUEUE: 'queue',
  CHATS: 'chats',
  CREDITS: 'credits',
  SETTINGS: 'settings',
};

const DEFAULT_CREDITS_ID = 'default';
const DEFAULT_FREE_LIMIT = 20;

let dbInstance = null;
let dbOpenPromise = null;

function createDefaultCreditsRecord() {
  return {
    id: DEFAULT_CREDITS_ID,
    freeLimit: DEFAULT_FREE_LIMIT,
    freeUsed: 0,
    purchasedCredits: 0,
    isUnlimited: false,
    redeemedTokens: [],
  };
}

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function toTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

async function blobToDataUrl(blob) {
  if (typeof FileReader === 'undefined') {
    return null;
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    return null;
  }
  try {
    const [header, base64] = dataUrl.split(',');
    if (!base64) return null;
    const mimeMatch = header.match(/data:([^;]+);base64/);
    const mimeType = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  } catch (error) {
    console.warn('[storage] Failed to decode thumbnail blob data URL:', error);
    return null;
  }
}

function ensureObjectStores(db, transaction) {
  if (!db.objectStoreNames.contains(STORES.NOTES)) {
    const notesStore = db.createObjectStore(STORES.NOTES, { keyPath: 'id' });
    notesStore.createIndex('url', 'url', { unique: false });
    notesStore.createIndex('dateProcessed', 'dateProcessed', { unique: false });
  } else if (transaction) {
    const notesStore = transaction.objectStore(STORES.NOTES);
    if (!notesStore.indexNames.contains('url')) {
      notesStore.createIndex('url', 'url', { unique: false });
    }
    if (!notesStore.indexNames.contains('dateProcessed')) {
      notesStore.createIndex('dateProcessed', 'dateProcessed', { unique: false });
    }
  }

  if (!db.objectStoreNames.contains(STORES.QUEUE)) {
    db.createObjectStore(STORES.QUEUE, { keyPath: 'id' });
  }

  if (!db.objectStoreNames.contains(STORES.CHATS)) {
    db.createObjectStore(STORES.CHATS, { keyPath: 'noteId' });
  }

  if (!db.objectStoreNames.contains(STORES.CREDITS)) {
    db.createObjectStore(STORES.CREDITS, { keyPath: 'id' });
  }

  if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
    db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
  }
}

async function ensureCreditsInitialized(db) {
  const tx = db.transaction(STORES.CREDITS, 'readwrite');
  const store = tx.objectStore(STORES.CREDITS);
  const existing = await requestToPromise(store.get(DEFAULT_CREDITS_ID));
  if (!existing) {
    store.put(createDefaultCreditsRecord());
  }
  await transactionDone(tx);
}

/**
 * Initialize IndexedDB and create object stores if needed.
 * @returns {Promise<IDBDatabase|null>}
 */
export async function initDB() {
  if (dbInstance) {
    return dbInstance;
  }

  if (dbOpenPromise) {
    return dbOpenPromise;
  }

  if (typeof indexedDB === 'undefined') {
    console.warn('[storage] IndexedDB is not available in this environment.');
    return null;
  }

  dbOpenPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        const tx = event.target.transaction;
        ensureObjectStores(db, tx);
      };

      request.onsuccess = async (event) => {
        const db = event.target.result;
        db.onversionchange = () => {
          db.close();
          dbInstance = null;
          dbOpenPromise = null;
        };
        db.onclose = () => {
          dbInstance = null;
          dbOpenPromise = null;
        };
        dbInstance = db;

        try {
          await ensureCreditsInitialized(db);
        } catch (seedError) {
          console.warn('[storage] Failed to seed default credits record:', seedError);
        }

        resolve(db);
      };

      request.onerror = () => {
        console.warn('[storage] Failed to open IndexedDB:', request.error);
        dbOpenPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        console.warn('[storage] IndexedDB open blocked by another open connection.');
      };
    } catch (error) {
      console.warn('[storage] Error initializing IndexedDB:', error);
      dbOpenPromise = null;
      resolve(null);
    }
  });

  return dbOpenPromise;
}

async function withStore(storeName, mode, operation, fallbackValue) {
  try {
    const db = await initDB();
    if (!db) {
      return fallbackValue;
    }
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const result = await operation(store, tx);
    await transactionDone(tx);
    return result;
  } catch (error) {
    console.warn(`[storage] Operation failed on store "${storeName}":`, error);
    return fallbackValue;
  }
}

function normalizeCreditsRecord(record) {
  const base = createDefaultCreditsRecord();
  if (!record || typeof record !== 'object') {
    return base;
  }
  return {
    id: DEFAULT_CREDITS_ID,
    freeLimit: typeof record.freeLimit === 'number' && record.freeLimit >= 0 ? record.freeLimit : base.freeLimit,
    freeUsed: typeof record.freeUsed === 'number' && record.freeUsed >= 0 ? record.freeUsed : 0,
    purchasedCredits:
      typeof record.purchasedCredits === 'number' && record.purchasedCredits >= 0 ? record.purchasedCredits : 0,
    isUnlimited: Boolean(record.isUnlimited),
    redeemedTokens: Array.isArray(record.redeemedTokens) ? [...record.redeemedTokens] : [],
  };
}

function formatCreditBalance(record) {
  const normalized = normalizeCreditsRecord(record);
  const freeRemaining = Math.max(0, normalized.freeLimit - normalized.freeUsed);
  const remaining = normalized.isUnlimited ? Infinity : freeRemaining + normalized.purchasedCredits;
  const total = normalized.isUnlimited ? Infinity : normalized.freeLimit + normalized.purchasedCredits;
  const used = normalized.freeUsed;

  return {
    total,
    used,
    remaining,
    freeLimit: normalized.freeLimit,
    freeUsed: normalized.freeUsed,
    purchasedCredits: normalized.purchasedCredits,
    isUnlimited: normalized.isUnlimited,
  };
}

// ==================== Notes CRUD ====================

/**
 * Get all notes sorted by dateProcessed descending.
 * @returns {Promise<Array<object>>}
 */
export async function getNotes() {
  return withStore(
    STORES.NOTES,
    'readonly',
    async (store) => {
      const notes = await requestToPromise(store.getAll());
      return (notes || []).sort((a, b) => {
        const diff = toTimestamp(b?.dateProcessed) - toTimestamp(a?.dateProcessed);
        if (diff !== 0) return diff;
        return String(b?.dateProcessed || '').localeCompare(String(a?.dateProcessed || ''));
      });
    },
    []
  );
}

/**
 * Upsert a note (by id).
 * @param {object} note
 * @returns {Promise<object|null>}
 */
export async function saveNote(note) {
  if (!note || typeof note !== 'object') {
    console.warn('[storage] saveNote called with invalid note:', note);
    return null;
  }

  const record = {
    ...note,
    id: note.id ?? generateId(),
    url: typeof note.url === 'string' ? note.url : '',
    sourceType: note.sourceType || (note.url ? undefined : 'note'),
    tags: Array.isArray(note.tags) ? note.tags : [],
    categoryPath: Array.isArray(note.categoryPath) ? note.categoryPath : [],
    dateProcessed: note.dateProcessed ?? new Date().toISOString(),
  };

  return withStore(
    STORES.NOTES,
    'readwrite',
    async (store) => {
      await requestToPromise(store.put(record));
      return record;
    },
    null
  );
}

/**
 * Delete a note by id.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function deleteNote(id) {
  if (!id) {
    console.warn('[storage] deleteNote called without id');
    return false;
  }

  return withStore(
    STORES.NOTES,
    'readwrite',
    async (store) => {
      await requestToPromise(store.delete(id));
      return true;
    },
    false
  );
}

/**
 * Update only categoryPath and/or tags on an existing note.
 * @param {string} id
 * @param {{ categoryPath?: Array<string>, tags?: Array<string> }} metadata
 * @returns {Promise<object|null>}
 */
export async function updateNoteMetadata(id, { categoryPath, tags } = {}) {
  if (!id) {
    console.warn('[storage] updateNoteMetadata called without id');
    return null;
  }

  return withStore(
    STORES.NOTES,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(id));
      if (!existing) {
        console.warn(`[storage] updateNoteMetadata: note "${id}" not found.`);
        return null;
      }

      const updated = {
        ...existing,
        ...(categoryPath !== undefined
          ? { categoryPath: Array.isArray(categoryPath) ? categoryPath : existing.categoryPath }
          : {}),
        ...(tags !== undefined ? { tags: Array.isArray(tags) ? tags : existing.tags } : {}),
      };

      await requestToPromise(store.put(updated));
      return updated;
    },
    null
  );
}

/**
 * Update note content/fields (title, url, markdownContent, snippet, categoryPath, tags, sourceType).
 * @param {string} id
 * @param {object} updates
 * @returns {Promise<object|null>}
 */
export async function updateNote(id, updates = {}) {
  if (!id || !updates || typeof updates !== 'object') {
    console.warn('[storage] updateNote called with invalid arguments');
    return null;
  }

  return withStore(
    STORES.NOTES,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(id));
      if (!existing) {
        console.warn(`[storage] updateNote: note "${id}" not found.`);
        return null;
      }

      const nextCategoryPath = updates.categoryPath !== undefined
        ? (Array.isArray(updates.categoryPath) ? updates.categoryPath : existing.categoryPath)
        : existing.categoryPath;
      const nextTags = updates.tags !== undefined
        ? (Array.isArray(updates.tags) ? updates.tags : existing.tags)
        : existing.tags;

      const updated = {
        ...existing,
        ...(updates.title !== undefined ? { title: String(updates.title).trim() || existing.title } : {}),
        ...(updates.url !== undefined ? { url: String(updates.url).trim() } : {}),
        ...(updates.markdownContent !== undefined ? { markdownContent: String(updates.markdownContent) } : {}),
        ...(updates.snippet !== undefined ? { snippet: String(updates.snippet) } : {}),
        ...(updates.sourceType !== undefined ? { sourceType: updates.sourceType } : {}),
        categoryPath: nextCategoryPath,
        tags: nextTags,
        updatedAt: new Date().toISOString(),
      };

      await requestToPromise(store.put(updated));
      return updated;
    },
    null
  );
}

/**
 * Get a single note by id.
 * @param {string} id
 * @returns {Promise<object|null>}
 */
export async function getNoteById(id) {
  if (!id) {
    return null;
  }

  return withStore(
    STORES.NOTES,
    'readonly',
    async (store) => {
      const note = await requestToPromise(store.get(id));
      return note || null;
    },
    null
  );
}

// ==================== Queue CRUD ====================

async function fetchPendingQueue() {
  return withStore(
    STORES.QUEUE,
    'readonly',
    async (store) => {
      const items = await requestToPromise(store.getAll());
      return (items || [])
        .filter((item) => !item?.status || item.status === 'pending')
        .sort((a, b) => toTimestamp(a?.addedAt) - toTimestamp(b?.addedAt));
    },
    []
  );
}

/**
 * Returns all pending queue items.
 * @returns {Promise<Array<object>>}
 */
export async function getQueue() {
  return fetchPendingQueue();
}

/**
 * Returns all queue items (pending and completed), newest first.
 * @returns {Promise<Array<object>>}
 */
export async function getAllQueueItems() {
  return withStore(
    STORES.QUEUE,
    'readonly',
    async (store) => {
      const items = await requestToPromise(store.getAll());
      return (items || []).sort((a, b) => toTimestamp(b?.addedAt) - toTimestamp(a?.addedAt));
    },
    []
  );
}

/**
 * Get only pending queue items.
 * @returns {Promise<Array<object>>}
 */
export async function getPendingQueueItems() {
  return fetchPendingQueue();
}

/**
 * Add a URL item to the queue.
 * @param {object|string} item
 * @returns {Promise<object|null>}
 */
export async function addToQueue(item) {
  if (!item || (typeof item !== 'object' && typeof item !== 'string')) {
    console.warn('[storage] addToQueue called with invalid item:', item);
    return null;
  }

  const base = typeof item === 'string' ? { url: item } : item;
  const record = {
    ...base,
    id: base.id ?? generateId(),
    addedAt: base.addedAt ?? new Date().toISOString(),
    status: base.status ?? 'pending',
  };

  return withStore(
    STORES.QUEUE,
    'readwrite',
    async (store) => {
      await requestToPromise(store.put(record));
      return record;
    },
    null
  );
}

/**
 * Remove a queue item by id.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function removeFromQueue(id) {
  if (!id) {
    console.warn('[storage] removeFromQueue called without id');
    return false;
  }

  return withStore(
    STORES.QUEUE,
    'readwrite',
    async (store) => {
      await requestToPromise(store.delete(id));
      return true;
    },
    false
  );
}

/**
 * Mark a queue item as completed.
 * @param {string} id
 * @returns {Promise<object|null>}
 */
export async function markQueueItemCompleted(id) {
  if (!id) {
    console.warn('[storage] markQueueItemCompleted called without id');
    return null;
  }

  return withStore(
    STORES.QUEUE,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(id));
      if (!existing) {
        console.warn(`[storage] markQueueItemCompleted: queue item "${id}" not found.`);
        return null;
      }
      const updated = {
        ...existing,
        status: 'completed',
        errorMsg: null,
        processedAt: new Date().toISOString(),
      };
      await requestToPromise(store.put(updated));
      return updated;
    },
    null
  );
}

/**
 * Mark a queue item as failed with an error message so the user can retry it.
 * @param {string} id
 * @param {string} errorMsg
 * @returns {Promise<object|null>}
 */
export async function markQueueItemFailed(id, errorMsg) {
  if (!id) return null;

  return withStore(
    STORES.QUEUE,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(id));
      if (!existing) return null;
      const updated = {
        ...existing,
        status: 'failed',
        errorMsg: String(errorMsg || 'Extraction failed'),
        failedAt: new Date().toISOString(),
      };
      await requestToPromise(store.put(updated));
      return updated;
    },
    null
  );
}

/**
 * Reset a failed queue item back to pending for retry.
 * @param {string} id
 * @returns {Promise<object|null>}
 */
export async function retryQueueItem(id) {
  if (!id) return null;

  return withStore(
    STORES.QUEUE,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(id));
      if (!existing) return null;
      const updated = {
        ...existing,
        status: 'pending',
        errorMsg: null,
      };
      await requestToPromise(store.put(updated));
      return updated;
    },
    null
  );
}

// ==================== Chat History ====================

/**
 * Get chat messages for a note.
 * @param {string} noteId
 * @returns {Promise<Array<object>>}
 */
export async function getChatHistory(noteId) {
  if (!noteId) {
    return [];
  }

  return withStore(
    STORES.CHATS,
    'readonly',
    async (store) => {
      const record = await requestToPromise(store.get(noteId));
      return Array.isArray(record?.messages) ? record.messages : [];
    },
    []
  );
}

/**
 * Append a message to a note's chat history.
 * @param {string} noteId
 * @param {object} message
 * @returns {Promise<Array<object>>}
 */
export async function saveChatMessage(noteId, message) {
  if (!noteId || !message || typeof message !== 'object') {
    console.warn('[storage] saveChatMessage called with invalid arguments:', { noteId, message });
    return [];
  }

  const normalizedMessage = {
    ...message,
    timestamp: message.timestamp ?? new Date().toISOString(),
  };

  return withStore(
    STORES.CHATS,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(noteId));
      const messages = Array.isArray(existing?.messages) ? [...existing.messages] : [];
      messages.push(normalizedMessage);
      await requestToPromise(store.put({ noteId, messages }));
      return messages;
    },
    []
  );
}

/**
 * Replace all chat messages for a note.
 * @param {string} noteId
 * @param {Array<object>} messages
 * @returns {Promise<Array<object>>}
 */
export async function setChatHistory(noteId, messages) {
  if (!noteId) {
    console.warn('[storage] setChatHistory called without noteId');
    return [];
  }

  const nextMessages = Array.isArray(messages) ? messages : [];

  return withStore(
    STORES.CHATS,
    'readwrite',
    async (store) => {
      await requestToPromise(store.put({ noteId, messages: nextMessages }));
      return nextMessages;
    },
    []
  );
}

/**
 * Clear chat history for a note.
 * @param {string} noteId
 * @returns {Promise<boolean>}
 */
export async function clearChatHistory(noteId) {
  if (!noteId) {
    console.warn('[storage] clearChatHistory called without noteId');
    return false;
  }

  return withStore(
    STORES.CHATS,
    'readwrite',
    async (store) => {
      await requestToPromise(store.delete(noteId));
      return true;
    },
    false
  );
}

// ==================== Credits ====================

/**
 * Get the current credit balance.
 * @returns {Promise<{ total: number, used: number, remaining: number, freeLimit: number, freeUsed: number, purchasedCredits: number }>}
 */
export async function getCreditBalance() {
  const fallback = formatCreditBalance(createDefaultCreditsRecord());

  return withStore(
    STORES.CREDITS,
    'readonly',
    async (store) => {
      const record = await requestToPromise(store.get(DEFAULT_CREDITS_ID));
      return formatCreditBalance(record);
    },
    fallback
  );
}

/**
 * Decrement 1 credit. Returns false if none remaining.
 * @returns {Promise<boolean>}
 */
export async function useCredit() {
  return withStore(
    STORES.CREDITS,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(DEFAULT_CREDITS_ID));
      const record = normalizeCreditsRecord(existing);

      if (record.isUnlimited) {
        record.freeUsed += 1;
        await requestToPromise(store.put(record));
        return true;
      }

      if (record.freeUsed < record.freeLimit) {
        record.freeUsed += 1;
        await requestToPromise(store.put(record));
        return true;
      }

      if (record.purchasedCredits > 0) {
        record.purchasedCredits -= 1;
        await requestToPromise(store.put(record));
        return true;
      }

      return false;
    },
    false
  );
}

/**
 * Add purchased credits and record tokenId to prevent double-redemption.
 * @param {number} amount
 * @param {string} [tokenId]
 * @returns {Promise<boolean>}
 */
export async function addCredits(amount, tokenId) {
  const isUnlimitedAmount = amount === Infinity || amount === 'UNL' || amount === 'Infinity';
  if (!isUnlimitedAmount && (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0)) {
    console.warn('[storage] addCredits called with invalid amount:', amount);
    return false;
  }

  return withStore(
    STORES.CREDITS,
    'readwrite',
    async (store) => {
      const existing = await requestToPromise(store.get(DEFAULT_CREDITS_ID));
      const record = normalizeCreditsRecord(existing);

      if (tokenId) {
        if (record.redeemedTokens.includes(tokenId)) {
          console.warn(`[storage] Token "${tokenId}" has already been redeemed.`);
          return false;
        }
        record.redeemedTokens.push(tokenId);
      }

      if (isUnlimitedAmount) {
        record.isUnlimited = true;
      } else {
        record.purchasedCredits += amount;
      }
      await requestToPromise(store.put(record));
      return true;
    },
    false
  );
}

/**
 * Check whether a credit token was already redeemed.
 * @param {string} tokenId
 * @returns {Promise<boolean>}
 */
export async function isTokenRedeemed(tokenId) {
  if (!tokenId) {
    return false;
  }

  return withStore(
    STORES.CREDITS,
    'readonly',
    async (store) => {
      const existing = await requestToPromise(store.get(DEFAULT_CREDITS_ID));
      const record = normalizeCreditsRecord(existing);
      return record.redeemedTokens.includes(tokenId);
    },
    false
  );
}

// ==================== Settings ====================

/**
 * Get a setting value by key.
 * @param {string} key
 * @returns {Promise<*>}
 */
export async function getSetting(key) {
  if (!key) {
    return null;
  }

  return withStore(
    STORES.SETTINGS,
    'readonly',
    async (store) => {
      const record = await requestToPromise(store.get(key));
      return record !== undefined ? record.value : null;
    },
    null
  );
}

/**
 * Set a setting value by key.
 * @param {string} key
 * @param {*} value
 * @returns {Promise<boolean>}
 */
export async function setSetting(key, value) {
  if (!key) {
    console.warn('[storage] setSetting called without key');
    return false;
  }

  return withStore(
    STORES.SETTINGS,
    'readwrite',
    async (store) => {
      if (value === undefined) {
        await requestToPromise(store.delete(key));
      } else {
        await requestToPromise(store.put({ key, value }));
      }
      return true;
    },
    false
  );
}

/**
 * Get all settings as a key-value object.
 * @returns {Promise<Record<string, *>>}
 */
export async function getAllSettings() {
  return withStore(
    STORES.SETTINGS,
    'readonly',
    async (store) => {
      const records = await requestToPromise(store.getAll());
      const settings = {};
      for (const entry of records || []) {
        if (entry && entry.key) {
          settings[entry.key] = entry.value;
        }
      }
      return settings;
    },
    {}
  );
}

// ==================== Backup / Export ====================

/**
 * Export all local IndexedDB data as a JSON-serializable object.
 * @returns {Promise<object>}
 */
export async function exportAllData() {
  const emptyExport = {
    version: DB_VERSION,
    exportedAt: new Date().toISOString(),
    notes: [],
    queue: [],
    chats: [],
    credits: createDefaultCreditsRecord(),
    settings: {},
  };

  try {
    const db = await initDB();
    if (!db) {
      return emptyExport;
    }

    const tx = db.transaction(
      [STORES.NOTES, STORES.QUEUE, STORES.CHATS, STORES.CREDITS, STORES.SETTINGS],
      'readonly'
    );

    const [rawNotes, queue, chats, creditsRecord, settingsRecords] = await Promise.all([
      requestToPromise(tx.objectStore(STORES.NOTES).getAll()),
      requestToPromise(tx.objectStore(STORES.QUEUE).getAll()),
      requestToPromise(tx.objectStore(STORES.CHATS).getAll()),
      requestToPromise(tx.objectStore(STORES.CREDITS).get(DEFAULT_CREDITS_ID)),
      requestToPromise(tx.objectStore(STORES.SETTINGS).getAll()),
    ]);

    await transactionDone(tx);

    const notes = await Promise.all(
      (rawNotes || []).map(async (note) => {
        if (typeof Blob !== 'undefined' && note?.thumbnailBlob instanceof Blob) {
          const dataUrl = await blobToDataUrl(note.thumbnailBlob);
          const { thumbnailBlob: _omitted, ...rest } = note;
          return dataUrl ? { ...rest, _thumbnailBlobDataUrl: dataUrl } : rest;
        }
        return note;
      })
    );

    const SENSITIVE_SETTING_KEYS = new Set(['geminiKey', 'geminiBackupKey', 'nvidiaKey', 'nvidiaBackupKey', 'apifyToken', 'localPin', 'billingPassToken']);
    const settings = {};
    for (const entry of settingsRecords || []) {
      if (entry && entry.key && !SENSITIVE_SETTING_KEYS.has(entry.key)) {
        settings[entry.key] = entry.value;
      }
    }

    return {
      version: DB_VERSION,
      exportedAt: new Date().toISOString(),
      notes,
      queue: queue || [],
      chats: chats || [],
      credits: normalizeCreditsRecord(creditsRecord),
      settings,
    };
  } catch (error) {
    console.warn('[storage] Failed to export data:', error);
    return emptyExport;
  }
}

/**
 * Import data from a previously exported backup JSON object or string.
 * @param {object|string} jsonData
 * @returns {Promise<boolean>}
 */
export async function importData(jsonData) {
  try {
    const parsed = typeof jsonData === 'string' ? JSON.parse(jsonData) : jsonData;
    if (!parsed || typeof parsed !== 'object') {
      console.warn('[storage] importData called with invalid payload');
      return false;
    }

    const db = await initDB();
    if (!db) {
      return false;
    }

    const storeNames = [];
    if (Array.isArray(parsed.notes)) storeNames.push(STORES.NOTES);
    if (Array.isArray(parsed.queue)) storeNames.push(STORES.QUEUE);
    if (parsed.chats && (Array.isArray(parsed.chats) || typeof parsed.chats === 'object')) {
      storeNames.push(STORES.CHATS);
    }
    if (parsed.credits && typeof parsed.credits === 'object') storeNames.push(STORES.CREDITS);
    if (parsed.settings && typeof parsed.settings === 'object') storeNames.push(STORES.SETTINGS);

    if (storeNames.length === 0) {
      return true;
    }

    const tx = db.transaction(storeNames, 'readwrite');

    if (Array.isArray(parsed.notes)) {
      const notesStore = tx.objectStore(STORES.NOTES);
      notesStore.clear();
      for (const note of parsed.notes) {
        if (!note || typeof note !== 'object') continue;
        const { _thumbnailBlobDataUrl, ...rest } = note;
        const restoredBlob = _thumbnailBlobDataUrl ? dataUrlToBlob(_thumbnailBlobDataUrl) : rest.thumbnailBlob;
        const record = {
          ...rest,
          id: rest.id ?? generateId(),
          url: typeof rest.url === 'string' ? rest.url : '',
          tags: Array.isArray(rest.tags) ? rest.tags : [],
          categoryPath: Array.isArray(rest.categoryPath) ? rest.categoryPath : [],
          dateProcessed: rest.dateProcessed ?? new Date().toISOString(),
          ...(restoredBlob !== undefined && restoredBlob !== null ? { thumbnailBlob: restoredBlob } : {}),
        };
        notesStore.put(record);
      }
    }

    if (Array.isArray(parsed.queue)) {
      const queueStore = tx.objectStore(STORES.QUEUE);
      queueStore.clear();
      for (const item of parsed.queue) {
        if (!item || typeof item !== 'object') continue;
        queueStore.put({
          ...item,
          id: item.id ?? generateId(),
          addedAt: item.addedAt ?? new Date().toISOString(),
          status: item.status ?? 'pending',
        });
      }
    }

    if (parsed.chats && (Array.isArray(parsed.chats) || typeof parsed.chats === 'object')) {
      const chatsStore = tx.objectStore(STORES.CHATS);
      chatsStore.clear();
      if (Array.isArray(parsed.chats)) {
        for (const chat of parsed.chats) {
          if (!chat || !chat.noteId) continue;
          chatsStore.put({
            noteId: chat.noteId,
            messages: Array.isArray(chat.messages) ? chat.messages : [],
          });
        }
      } else {
        for (const [noteId, messages] of Object.entries(parsed.chats)) {
          if (!noteId) continue;
          chatsStore.put({
            noteId,
            messages: Array.isArray(messages) ? messages : [],
          });
        }
      }
    }

    if (parsed.credits && typeof parsed.credits === 'object') {
      const creditsStore = tx.objectStore(STORES.CREDITS);
      creditsStore.put(normalizeCreditsRecord(parsed.credits));
    }

    if (parsed.settings && typeof parsed.settings === 'object') {
      const settingsStore = tx.objectStore(STORES.SETTINGS);
      settingsStore.clear();
      if (Array.isArray(parsed.settings)) {
        for (const entry of parsed.settings) {
          if (entry && entry.key && entry.value !== undefined) {
            settingsStore.put({ key: entry.key, value: entry.value });
          }
        }
      } else {
        for (const [key, value] of Object.entries(parsed.settings)) {
          if (key && value !== undefined) {
            settingsStore.put({ key, value });
          }
        }
      }
    }

    await transactionDone(tx);
    return true;
  } catch (error) {
    console.warn('[storage] Failed to import data:', error);
    return false;
  }
}
