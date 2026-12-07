import { Share } from '@capacitor/share';

const PUBLIC_WEB_ORIGIN = 'https://treemind-ai.vercel.app';

export function extractNoteBody(markdownContent = '') {
  return String(markdownContent || '')
    .replace(/^---[\s\S]*?---\n*/, '')
    .replace(/<!-- CHAT_HISTORY_JSON:[\s\S]*?-->/g, '')
    .trim();
}

function sanitizeDownloadName(title = 'treemind-note') {
  return (
    String(title)
      .replace(/[^a-zA-Z0-9\s-]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase()
      .slice(0, 60) || 'treemind-note'
  );
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderSimpleMarkdownToHtml(md = '') {
  const escaped = escapeHtml(md);

  const codeBlocks = [];
  const withCodeTokens = escaped.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${code.trimEnd()}</code></pre>`);
    return `__CODE_BLOCK_${idx}__`;
  });

  const linkTokens = [];
  const withLinkTokens = withCodeTokens.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
    const idx = linkTokens.length;
    linkTokens.push(`<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    return `__LINK_TOKEN_${idx}__`;
  });

  const withAutoLinks = withLinkTokens.replace(/(https?:\/\/[^\s<)]+)/g, (href) => {
    const idx = linkTokens.length;
    linkTokens.push(`<a href="${href}" target="_blank" rel="noopener noreferrer">${href}</a>`);
    return `__LINK_TOKEN_${idx}__`;
  });

  let html = withAutoLinks
    .replace(/^### (.*$)/gim, '<h3>$1</h3>')
    .replace(/^## (.*$)/gim, '<h2>$1</h2>')
    .replace(/^# (.*$)/gim, '<h1>$1</h1>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^\s*-\s*\[\s*\]\s*(.*$)/gim, '<li class="todo">⬜ $1</li>')
    .replace(/^\s*-\s*\[\s*[xX]\s*\]\s*(.*$)/gim, '<li class="todo done">✅ $1</li>')
    .replace(/^\s*-\s*(.*$)/gim, '<li>$1</li>')
    .replace(/\n/g, '<br />');

  html = html
    .replace(/__LINK_TOKEN_(\d+)__/g, (_, i) => linkTokens[Number(i)] || '')
    .replace(/__CODE_BLOCK_(\d+)__/g, (_, i) => codeBlocks[Number(i)] || '');

  return html;
}

export function formatNoteAsText(note, { includeChat = false, chatMessages = [] } = {}) {
  if (!note) return '';
  const title = note.title || 'Untitled Note';
  const category = Array.isArray(note.categoryPath) && note.categoryPath.length > 0
    ? note.categoryPath.join(' / ')
    : 'General';
  const tags = Array.isArray(note.tags) && note.tags.length > 0
    ? note.tags.map((t) => `#${String(t).replace(/\s+/g, '_')}`).join(' ')
    : '';
  const body = extractNoteBody(note.markdownContent || note.snippet || '');

  const headerLines = [
    title,
    `Category: ${category}`,
    ...(tags ? [`Tags: ${tags}`] : []),
    ...(note.url ? [`Source: ${note.url}`] : []),
    ...(note.dateProcessed ? [`Saved: ${note.dateProcessed}`] : []),
  ];

  const parts = [headerLines.join('\n'), '---', body || '(No note content)'];

  if (includeChat && Array.isArray(chatMessages) && chatMessages.length > 0) {
    const chatLines = chatMessages.map((m) => `${m.role === 'user' ? 'You' : 'TreeMind AI'}: ${m.content}`);
    parts.push('---\nChat Q&A\n' + chatLines.join('\n\n'));
  }

  parts.push('---\nShared via TreeMind AI');
  return parts.join('\n\n');
}

export function formatNoteAsMarkdown(note, { includeChat = false, chatMessages = [] } = {}) {
  if (!note) return '';
  const body = extractNoteBody(note.markdownContent || note.snippet || '');
  const title = String(note.title || 'Untitled Note').replace(/"/g, '\\"');
  const category = (Array.isArray(note.categoryPath) && note.categoryPath.length > 0
    ? note.categoryPath
    : ['General']).join(' / ');
  const tagsJson = JSON.stringify(Array.isArray(note.tags) ? note.tags : []);
  const dateProcessed = note.dateProcessed || new Date().toISOString().replace('T', ' ').substring(0, 16);

  const frontmatter = [
    '---',
    `title: "${title}"`,
    ...(note.url ? [`source: ${note.url}`] : []),
    ...(note.sourceType ? [`source_type: ${note.sourceType}`] : []),
    `date_processed: ${dateProcessed}`,
    `tags: ${tagsJson}`,
    `category: "${category}"`,
    '---',
    '',
  ].join('\n');

  let md = `${frontmatter}\n${body}`;
  if (includeChat && Array.isArray(chatMessages) && chatMessages.length > 0) {
    const chatBlock = chatMessages
      .map((m) => `**${m.role === 'user' ? 'You' : 'TreeMind AI'}:** ${m.content}`)
      .join('\n\n');
    md += `\n\n---\n\n## Chat Q&A\n\n${chatBlock}\n`;
  }
  return md;
}

export function formatNoteAsHtml(note, { includeChat = false, chatMessages = [] } = {}) {
  if (!note) return '';
  const title = note.title || 'Untitled Note';
  const category = (Array.isArray(note.categoryPath) && note.categoryPath.length > 0
    ? note.categoryPath
    : ['General']).join(' / ');
  const tags = Array.isArray(note.tags) ? note.tags : [];
  const body = extractNoteBody(note.markdownContent || note.snippet || '');
  const bodyHtml = renderSimpleMarkdownToHtml(body);

  const chatHtml = includeChat && Array.isArray(chatMessages) && chatMessages.length > 0
    ? `<section class="chat"><h2>Chat Q&amp;A</h2>${chatMessages
        .map(
          (m) =>
            `<div class="msg ${m.role === 'user' ? 'user' : 'ai'}"><strong>${
              m.role === 'user' ? 'You' : 'TreeMind AI'
            }</strong><p>${escapeHtml(m.content).replace(/\n/g, '<br />')}</p></div>`
        )
        .join('')}</section>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)} — TreeMind AI</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 24px 16px; line-height: 1.65; }
  .card { max-width: 780px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px 32px; box-shadow: 0 4px 16px rgba(15,23,42,0.05); }
  .meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; font-size: 12px; color: #475569; }
  .badge { background: #e0f2fe; color: #0369a1; padding: 3px 10px; border-radius: 999px; font-weight: 600; }
  .tag { background: #f1f5f9; color: #334155; padding: 2px 8px; border-radius: 6px; }
  h1.title { margin: 0 0 12px 0; font-size: 1.75rem; line-height: 1.3; color: #0f172a; }
  .source { display: inline-block; margin-bottom: 20px; color: #0284c7; word-break: break-all; font-size: 14px; }
  .content h1, .content h2, .content h3 { color: #0f172a; margin-top: 22px; }
  .content h2 { border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
  .content pre { background: #f1f5f9; border: 1px solid #e2e8f0; padding: 12px 14px; border-radius: 8px; overflow-x: auto; font-size: 13px; }
  .content code { background: #f1f5f9; padding: 2px 5px; border-radius: 4px; font-size: 0.9em; }
  .content pre code { background: none; padding: 0; }
  .content a { color: #0284c7; }
  .content li.todo { list-style: none; margin-left: 0; }
  .content li.done { color: #64748b; text-decoration: line-through; }
  .chat { margin-top: 28px; padding-top: 18px; border-top: 1px solid #e2e8f0; }
  .msg { padding: 10px 14px; border-radius: 8px; margin-bottom: 10px; background: #f8fafc; border: 1px solid #e2e8f0; }
  .msg.user { background: #eff6ff; border-color: #bfdbfe; }
  .footer { margin-top: 28px; padding-top: 14px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; }
</style>
</head>
<body>
  <article class="card">
    <div class="meta">
      <span class="badge">${escapeHtml(category)}</span>
      ${note.dateProcessed ? `<span>Saved: ${escapeHtml(note.dateProcessed)}</span>` : ''}
      ${tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join('')}
    </div>
    <h1 class="title">${escapeHtml(title)}</h1>
    ${note.url ? `<a class="source" href="${escapeHtml(note.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(note.url)}</a>` : ''}
    <div class="content">${bodyHtml}</div>
    ${chatHtml}
    <div class="footer">Shared from TreeMind AI</div>
  </article>
</body>
</html>`;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function encodeSharePayload(note, { includeChat = false, chatMessages = [] } = {}) {
  const payload = {
    v: 1,
    t: note.title || 'Untitled Note',
    u: note.url || '',
    s: note.sourceType || (note.url ? undefined : 'note'),
    c: Array.isArray(note.categoryPath) && note.categoryPath.length > 0 ? note.categoryPath : ['General'],
    g: Array.isArray(note.tags) ? note.tags : [],
    d: note.dateProcessed || '',
    b: extractNoteBody(note.markdownContent || note.snippet || ''),
    ...(includeChat && Array.isArray(chatMessages) && chatMessages.length > 0 ? { q: chatMessages } : {}),
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));

  if (typeof CompressionStream !== 'undefined') {
    try {
      const stream = new Blob([jsonBytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
      return `z${bytesToBase64Url(compressed)}`;
    } catch {
      // Fallback to uncompressed UTF-8
    }
  }

  return `u${bytesToBase64Url(jsonBytes)}`;
}

export async function decodeSharePayload(hashOrToken) {
  if (!hashOrToken || typeof hashOrToken !== 'string') return null;
  let token = hashOrToken.trim();
  if (token.startsWith('#')) token = token.slice(1);
  if (token.startsWith('share=')) token = token.slice(6);
  if (token.length < 2) return null;

  const mode = token[0];
  const encoded = token.slice(1);

  try {
    const rawBytes = base64UrlToBytes(encoded);
    let jsonText = '';

    if (mode === 'z') {
      if (typeof DecompressionStream === 'undefined') return null;
      const stream = new Blob([rawBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const decompressed = new Uint8Array(await new Response(stream).arrayBuffer());
      jsonText = new TextDecoder().decode(decompressed);
    } else if (mode === 'u') {
      jsonText = new TextDecoder().decode(rawBytes);
    } else {
      return null;
    }

    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') return null;

    return {
      title: parsed.t || 'Shared Note',
      url: parsed.u || '',
      sourceType: parsed.s || (parsed.u ? undefined : 'note'),
      categoryPath: Array.isArray(parsed.c) && parsed.c.length > 0 ? parsed.c : ['General'],
      tags: Array.isArray(parsed.g) ? parsed.g : [],
      dateProcessed: parsed.d || '',
      body: parsed.b || '',
      chatMessages: Array.isArray(parsed.q) ? parsed.q : [],
    };
  } catch {
    return null;
  }
}

export async function buildShareUrl(note, options = {}) {
  const token = await encodeSharePayload(note, options);
  const isNative = typeof window !== 'undefined' && window.Capacitor !== undefined;
  const base = isNative
    ? PUBLIC_WEB_ORIGIN
    : typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`.replace(/\/$/, '')
      : PUBLIC_WEB_ORIGIN;
  return `${base}/#share=${token}`;
}

export async function shareNoteNativeOrWeb(note, options = {}) {
  const text = formatNoteAsText(note, options);
  const title = note?.title || 'TreeMind AI Note';
  const isNative = typeof window !== 'undefined' && window.Capacitor !== undefined;

  if (isNative) {
    await Share.share({
      title,
      text,
      url: note?.url || undefined,
      dialogTitle: 'Share TreeMind Note',
    });
    return { method: 'native' };
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return { method: 'web-share' };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { method: 'canceled' };
      }
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return { method: 'clipboard' };
  }

  throw new Error('Sharing and clipboard access are not available in this browser.');
}

export function downloadNoteFile(note, ext = 'md', options = {}) {
  const content = ext === 'html' ? formatNoteAsHtml(note, options) : formatNoteAsMarkdown(note, options);
  const mime = ext === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
  const filename = `${sanitizeDownloadName(note?.title)}.${ext}`;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return filename;
}
