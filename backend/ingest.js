/**
 * ingest.js — Stateless URL Extraction Engine for TreeMind AI v2
 *
 * Scrapes metadata from URLs, calls LLM for structuring, downloads thumbnails,
 * and returns the complete note object in-memory. No database writes.
 */

const { assertSafeUrlWithDns } = require('./security');
const { collectApiKeys, generateStructuredNoteWithFallback } = require('./llm');

// ── Helper: Sanitize filename ──
function sanitizeFilename(name) {
  const sanitized = name.replace(/[^a-zA-Z0-9\s\-]/g, '_').replace(/\s+/g, '_');
  return sanitized.replace(/^_+|_+$/g, '').toLowerCase();
}

// ── Helper: Decode HTML entities ──
function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&amp;/g, '&');
}

// ── Helper: Detect URL source type ──
function detectSourceType(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'instagram';
    if (
      host === 'facebook.com' ||
      host.endsWith('.facebook.com') ||
      host === 'fb.watch' ||
      host === 'fb.com' ||
      host.endsWith('.fb.com')
    ) {
      return 'facebook';
    }
    if (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be' ||
      host.endsWith('.youtu.be')
    ) {
      return 'youtube';
    }
    if (host === 'github.com' || host.endsWith('.github.com')) return 'github';
    return 'web';
  } catch {
    return 'web';
  }
}

// ── Helper: Extract meta tag content regardless of attribute order ──
function extractMetaTag(html, attrName, attrValue) {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const forward = new RegExp(`<meta[^>]*${attrName}=["']${escaped}["'][^>]*content=["']([^"']*)["'][^>]*>`, 'i');
  const reverse = new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*${attrName}=["']${escaped}["'][^>]*>`, 'i');
  const match = html.match(forward) || html.match(reverse);
  return match ? decodeHtmlEntities(match[1]).trim() : '';
}

// ── Helper: Resolve possibly-relative URL against base ──
function resolveUrlSafe(candidate, baseUrl) {
  if (!candidate) return '';
  try {
    return new URL(candidate, baseUrl).toString();
  } catch {
    return '';
  }
}

// ── Helper: Extract readable text from HTML ──
function extractReadableTextFromHtml(html) {
  if (!html) return '';
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const articleMatch = cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const bodyMatch = cleaned.match(/<body[^>]*>([\s\S]*?)<\/body>/i);

  let target = '';
  const articleTextLen = articleMatch ? articleMatch[1].replace(/<[^>]+>/g, '').trim().length : 0;
  const mainTextLen = mainMatch ? mainMatch[1].replace(/<[^>]+>/g, '').trim().length : 0;

  if (articleTextLen >= 200) {
    target = articleMatch[1];
  } else if (mainTextLen >= 200) {
    target = mainMatch[1];
  } else {
    target = (bodyMatch ? bodyMatch[1] : cleaned)
      .replace(/<(nav|footer|header|aside)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  }

  const text = target
    .replace(/<\/(h[1-6]|p|div|section|article|blockquote|pre|tr)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(text)
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 12000);
}

// ── Helper: Robust fetch with retry ──
async function fetchWithRetry(url, options = {}, retries = 3, delay = 2000, logger) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, options);
      return res;
    } catch (e) {
      if (i === retries - 1) throw e;
      logger(`[Warning] Fetch failed (${e.message}). Retrying in ${delay}ms... (Attempt ${i + 1}/${retries})`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

// ── Helper: Download image to Buffer ──
async function downloadImageToBuffer(url, logger) {
  try {
    const safeCheck = await assertSafeUrlWithDns(url);
    if (!safeCheck.valid) {
      logger(`[Warning] Skipped unsafe thumbnail URL: ${safeCheck.error}`);
      return null;
    }
    logger(`[Ingest] Downloading thumbnail from: ${url}`);
    const res = await fetchWithRetry(safeCheck.url, { signal: AbortSignal.timeout(10000) }, 3, 2000, logger);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength > 5 * 1024 * 1024) {
      throw new Error('Thumbnail exceeds 5MB limit');
    }
    return Buffer.from(arrayBuffer);
  } catch (e) {
    logger(`[Warning] Failed to download thumbnail: ${e.message}`);
    return null;
  }
}

// ── Helpers: YouTube ID, boilerplate detection, and metadata/transcript extraction ──
const GENERIC_YOUTUBE_DESCRIPTIONS = [
  /enjoy the videos and music you love,\s*upload original content/i,
  /share your videos with friends,\s*family,\s*and the world/i,
];

function extractYouTubeVideoId(url) {
  const match = String(url || '').match(/(?:v=|\/shorts\/|\/embed\/|\/v\/|\/live\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : '';
}

function isGenericYouTubeBoilerplate(text) {
  const clean = String(text || '').trim();
  if (!clean) return true;
  return GENERIC_YOUTUBE_DESCRIPTIONS.some((re) => re.test(clean));
}

function extractJsonObjectAfter(source, marker) {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf('{', idx + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractApifyYouTubeSubtitles(resItem) {
  if (!resItem || typeof resItem !== 'object') return '';
  if (typeof resItem.transcript === 'string' && resItem.transcript.trim()) {
    return resItem.transcript.trim().slice(0, 24000);
  }
  if (typeof resItem.subtitles === 'string' && resItem.subtitles.trim()) {
    return resItem.subtitles.trim().slice(0, 24000);
  }
  if (Array.isArray(resItem.subtitles)) {
    const enSub = resItem.subtitles.find((s) => s?.language === 'en' || s?.languageCode === 'en') || resItem.subtitles[0];
    const text = enSub?.plaintext || enSub?.srt || enSub?.text || '';
    if (typeof text === 'string' && text.trim()) {
      return text.trim().slice(0, 24000);
    }
  }
  if (typeof resItem.text === 'string' && resItem.text.trim()) {
    return resItem.text.trim().slice(0, 24000);
  }
  return '';
}

async function getYouTubeMetadataFallback(url, logger, fetchFn = fetchWithRetry) {
  const videoId = extractYouTubeVideoId(url);
  const canonicalUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;

  let parsedTitle = '';
  let shortDesc = '';
  let displayUrl = videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : '';
  let ownerUsername = 'YouTube Creator';
  let transcriptText = '';

  try {
    logger(`[Ingest] Running native fallback scraper for YouTube: ${url}`);
    const res = await fetchFn(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      }
    }, 3, 2000, logger);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();

    const playerResponse = extractJsonObjectAfter(html, 'ytInitialPlayerResponse =');
    const videoDetails = playerResponse?.videoDetails || {};

    const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/) || html.match(/<title>([^<]+)<\/title>/);
    const descMatch = html.match(/<meta property="og:description" content="([^"]+)"/) || html.match(/<meta name="description" content="([^"]+)"/);
    const thumbMatch = html.match(/<meta property="og:image" content="([^"]+)"/) || html.match(/<link rel="image_src" href="([^"]+)"/);

    parsedTitle = (videoDetails.title || (titleMatch ? decodeHtmlEntities(titleMatch[1]) : '')).trim();
    if (!parsedTitle || parsedTitle.toLowerCase() === 'youtube' || parsedTitle === ' - YouTube' || parsedTitle.toLowerCase() === 'youtube video') {
      parsedTitle = '';
    }

    if (videoDetails.author && String(videoDetails.author).trim()) {
      ownerUsername = String(videoDetails.author).trim();
    }

    const rawDesc = videoDetails.shortDescription
      ? String(videoDetails.shortDescription).trim()
      : (descMatch ? decodeHtmlEntities(descMatch[1]).trim() : '');
    shortDesc = isGenericYouTubeBoilerplate(rawDesc) ? '' : rawDesc;

    if (thumbMatch?.[1]) {
      displayUrl = thumbMatch[1];
    }

    try {
      const playerTracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      const tracksMatch = !playerTracks ? html.match(/"captionTracks":\s*(\[[\s\S]*?\])/) : null;
      const tracks = Array.isArray(playerTracks) ? playerTracks : (tracksMatch ? JSON.parse(tracksMatch[1]) : []);
      const track = tracks.find((t) => t.languageCode === 'en') || tracks.find((t) => t.languageCode?.startsWith('en')) || tracks[0];
      if (track?.baseUrl) {
        const capRes = await fetchFn(track.baseUrl, {}, 2, 1000, logger);
        if (capRes.ok) {
          const capXml = await capRes.text();
          const textParts = Array.from(capXml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g))
            .map((m) => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
            .filter(Boolean);
          if (textParts.length > 0) {
            transcriptText = textParts.join(' ').slice(0, 24000);
            logger(`[Ingest] Extracted ${transcriptText.length} chars of YouTube transcript for long-form analysis.`);
          }
        }
      }
    } catch (capErr) {
      logger(`[Info] YouTube caption track extraction skipped: ${capErr.message}`);
    }
  } catch (e) {
    logger(`[Warning] YouTube HTML scraping failed: ${e.message}`);
  }

  // Fallback to YouTube oEmbed when title or creator is missing (e.g. consent/bot-check HTML on cloud IPs)
  if ((!parsedTitle || ownerUsername === 'YouTube Creator') && videoId) {
    try {
      const oembedRes = await fetchFn(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
        {},
        2,
        1000,
        logger
      );
      if (oembedRes.ok) {
        const oembed = await oembedRes.json();
        if (!parsedTitle && oembed?.title) parsedTitle = String(oembed.title).trim();
        if (ownerUsername === 'YouTube Creator' && oembed?.author_name) ownerUsername = String(oembed.author_name).trim();
        if (!displayUrl && oembed?.thumbnail_url) displayUrl = String(oembed.thumbnail_url).trim();
      }
    } catch (oembedErr) {
      logger(`[Info] YouTube oEmbed lookup skipped: ${oembedErr.message}`);
    }
  }

  if (!parsedTitle) {
    parsedTitle = `YouTube Video ${videoId ? `(${videoId})` : ''}`.trim();
  }

  const combinedDescription = transcriptText
    ? `${shortDesc ? `Video Description:\n${shortDesc}\n\n` : ''}Video Transcript:\n${transcriptText}`
    : shortDesc;

  const meta = {
    title: parsedTitle,
    description: combinedDescription,
    displayUrl,
    ownerUsername,
    videoId,
    canonicalUrl,
    hasTranscript: Boolean(transcriptText),
  };
  logger(`[Ingest] YouTube metadata scraped: "${meta.title}" (desc=${shortDesc.length} chars, transcript=${transcriptText.length} chars)`);
  return meta;
}

// ── Helper: Parse a dataset item from apify/facebook-posts-scraper ──
function parseFacebookPostItem(resItem) {
  if (!resItem || resItem.error) return null;

  const shortForm = resItem.short_form_video_context || {};
  const videoNode = shortForm.video || {};
  const playbackVideo = shortForm.playback_video || {};
  const delivery = playbackVideo.videoDeliveryLegacyFields || {};
  const seoContent = videoNode.seo_llm_content || resItem.seo_llm_content || {};

  const descriptionText = (
    resItem.message?.text ||
    resItem.text ||
    resItem.caption ||
    resItem.description ||
    ''
  ).trim();

  const videoTitle = (seoContent.title || resItem.title || '').trim();
  const videoSummary = (seoContent.summary || '').trim();
  const nativeTranscript = (
    resItem.videoTranscript ||
    resItem.transcript ||
    (typeof resItem.captionText === 'string' ? resItem.captionText : '') ||
    ''
  ).trim();

  const displayUrl =
    playbackVideo.thumbnailImage?.uri ||
    videoNode.first_frame_thumbnail ||
    resItem.thumbnail ||
    resItem.thumbnailUrl ||
    resItem.thumbnail_url ||
    resItem.media?.[0]?.thumbnail ||
    resItem.image ||
    '';

  const ownerUsername =
    shortForm.video_owner?.name ||
    resItem.user?.name ||
    resItem.author?.name ||
    (typeof resItem.author === 'string' ? resItem.author : '') ||
    resItem.ownerUsername ||
    resItem.pageName ||
    'Facebook Page';

  const videoUrl =
    delivery.browser_native_hd_url ||
    delivery.browser_native_sd_url ||
    resItem.videoUrl ||
    resItem.video_url ||
    resItem.playable_url ||
    resItem.media?.[0]?.playable_url ||
    '';

  const isVideoPost = Boolean(
    videoUrl ||
    resItem.video ||
    resItem.short_form_video_context ||
    (Array.isArray(resItem.attachments) && resItem.attachments.some(a => a?.media?.__typename === 'Video'))
  );

  return {
    videoTitle,
    videoSummary,
    nativeTranscript,
    descriptionText,
    displayUrl,
    ownerUsername,
    videoUrl,
    isVideoPost,
  };
}

// ── Helper: Scrape Facebook post/video/reel via Apify with transcript fallback ──
async function scrapeFacebookUrl(url, apifyToken, logger, runActor = runApifyActorSync) {
  if (!apifyToken) {
    logger(`[Warning] Facebook URL detected but apifyToken is missing. Skipping scraping.`);
    return null;
  }

  // Primary: apify/facebook-posts-scraper handles /share/v/, /reel/, /watch/, and post URLs,
  // returning full message.text descriptions, seo_llm_content video summaries, and native captions.
  const postsDataset = await runActor('apify/facebook-posts-scraper', {
    startUrls: [{ url }],
    resultsLimit: 1,
    captionText: true,
  }, apifyToken, logger, 25000);

  const validPostItem = Array.isArray(postsDataset)
    ? postsDataset.find(item => item && !item.error)
    : null;

  if (Array.isArray(postsDataset) && postsDataset[0]?.error) {
    logger(`[Warning] facebook-posts-scraper item error: ${postsDataset[0].errorDescription || postsDataset[0].error}`);
  }

  const parsed = parseFacebookPostItem(validPostItem);
  const looksLikeVideoUrl = /\/(share\/v|reel|videos|watch)\b/i.test(url) || url.includes('fb.watch');

  let videoTitle = parsed?.videoTitle || '';
  let videoSummary = parsed?.videoSummary || '';
  let transcriptText = parsed?.nativeTranscript || '';
  let descriptionText = parsed?.descriptionText || '';
  let displayUrl = parsed?.displayUrl || '';
  let ownerUsername = parsed?.ownerUsername || 'Facebook Page';

  // Fallback: if no video summary/transcript was extracted for a video, run Whisper AI transcript actor
  const needsTranscriptFallback =
    !parsed || ((parsed.isVideoPost || looksLikeVideoUrl) && !videoSummary && !transcriptText);

  if (needsTranscriptFallback) {
    logger(`[Ingest] Running sian.agency/facebook-ai-transcript-extractor fallback for video content...`);
    const transcriptDataset = await runActor('sian.agency/facebook-ai-transcript-extractor', {
      facebookUrl: url,
    }, apifyToken, logger, 32000);

    const transcriptItem = Array.isArray(transcriptDataset)
      ? transcriptDataset.find(item => item && !item.error && item.status !== 'failed')
      : null;

    if (transcriptItem) {
      transcriptText = (transcriptItem.transcript || transcriptText || '').trim();
      if (!descriptionText && transcriptItem.caption) {
        descriptionText = String(transcriptItem.caption).trim();
      }
      if (!displayUrl && transcriptItem.thumbnailUrl) {
        displayUrl = transcriptItem.thumbnailUrl;
      }
      if ((!parsed || ownerUsername === 'Facebook Page') && transcriptItem.username) {
        ownerUsername = transcriptItem.username;
      }
    }
  }

  if (!videoTitle && !videoSummary && !transcriptText && !descriptionText) {
    return null;
  }

  const contentSections = [];
  if (videoTitle) contentSections.push(`Video Title: ${videoTitle}`);
  if (videoSummary) contentSections.push(`Video Content Summary:\n${videoSummary}`);
  if (transcriptText) contentSections.push(`Video Transcript:\n${transcriptText}`);
  if (descriptionText) contentSections.push(`Post Description:\n${descriptionText}`);

  const fallbackTitle = descriptionText.split(/\r?\n/).find(Boolean)?.slice(0, 120) || 'Facebook Video';

  return {
    title: videoTitle || fallbackTitle,
    description: contentSections.join('\n\n'),
    displayUrl,
    ownerUsername,
  };
}

// ── Helper: Sync run Apify Actor ──
async function runApifyActorSync(actorName, input, apifyToken, logger, timeoutMs = 45000) {
  try {
    const cleanActorName = actorName.replace(/\//g, '~');
    logger(`[Apify] Triggering actor ${actorName} synchronously...`);
    const res = await fetchWithRetry(`https://api.apify.com/v2/acts/${cleanActorName}/run-sync-get-dataset-items?token=${apifyToken}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(timeoutMs)
    }, 2, 2000, logger);

    if (!res.ok) {
      throw new Error(`Apify API returned HTTP ${res.status}: ${res.statusText}`);
    }

    const items = await res.json();
    logger(`[Apify] Actor finished successfully. Retrieved ${items.length} items.`);
    return items;
  } catch (e) {
    logger(`[Error] Apify actor run failed: ${e.message}`);
    return null;
  }
}

// ── Helper: Scrape GitHub repository via public REST API ──
const GITHUB_RESERVED_PATHS = new Set([
  'orgs', 'settings', 'explore', 'topics', 'trending', 'search',
  'marketplace', 'sponsors', 'notifications', 'login', 'signup',
  'features', 'pricing', 'enterprise', 'about', 'collections', 'events'
]);

async function scrapeGitHubUrl(url, logger) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      return null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 2) {
      return null;
    }

    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/i, '');
    if (!owner || !repo || GITHUB_RESERVED_PATHS.has(owner.toLowerCase())) {
      return null;
    }

    logger(`[Ingest] GitHub repository detected (${owner}/${repo}). Fetching repo metadata & README...`);

    const ghHeaders = {
      'User-Agent': 'TreeMind-AI',
      'Accept': 'application/vnd.github+json',
    };
    if (process.env.GITHUB_TOKEN) {
      ghHeaders.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }

    const [repoRes, readmeRes] = await Promise.all([
      fetchWithRetry(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
        headers: ghHeaders,
        signal: AbortSignal.timeout(10000),
      }, 2, 1500, logger),
      fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`, {
        headers: {
          ...ghHeaders,
          'Accept': 'application/vnd.github.raw+json',
        },
        signal: AbortSignal.timeout(10000),
      }).catch(() => null),
    ]);

    if (!repoRes || !repoRes.ok) {
      logger(`[Warning] GitHub API returned HTTP ${repoRes ? repoRes.status : 'unknown'}. Falling back to webpage scraper.`);
      return null;
    }

    const repoData = await repoRes.json();
    let readmeText = '';
    if (readmeRes && readmeRes.ok) {
      readmeText = (await readmeRes.text()).slice(0, 12000);
    }

    const summaryLines = [
      `Repository: ${repoData.full_name || `${owner}/${repo}`}`,
      repoData.description ? `Description: ${repoData.description}` : '',
      `Primary Language: ${repoData.language || 'Not specified'} | Stars: ${repoData.stargazers_count ?? 0} | Forks: ${repoData.forks_count ?? 0}`,
      repoData.license?.spdx_id ? `License: ${repoData.license.spdx_id}` : '',
      Array.isArray(repoData.topics) && repoData.topics.length > 0 ? `Topics: ${repoData.topics.join(', ')}` : '',
      repoData.homepage ? `Homepage: ${repoData.homepage}` : '',
      `Repository URL: ${repoData.html_url || url}`,
      readmeText ? `\n--- README ---\n${readmeText}` : '',
    ].filter(Boolean);

    logger(`[Ingest] Retrieved GitHub repo "${repoData.full_name}" (${readmeText ? `${readmeText.length} chars README` : 'no README'}).`);

    return {
      title: repoData.full_name || `${owner}/${repo}`,
      description: summaryLines.join('\n'),
      displayUrl: `https://opengraph.githubassets.com/1/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      ownerUsername: repoData.owner?.login || owner,
    };
  } catch (e) {
    logger(`[Warning] GitHub scraping failed: ${e.message}`);
    return null;
  }
}

// ── Helper: Scrape generic webpage natively with optional Apify fallback ──
async function scrapeGenericWebpage(url, { apifyToken, useApify }, logger) {
  let scrapedMeta = null;
  let bodyText = '';

  logger(`[Ingest] Generic webpage detected. Fetching readable content...`);
  try {
    const res = await fetchWithRetry(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(12000),
    }, 2, 1500, logger);

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text();

    if (contentType.includes('text/plain') || contentType.includes('text/markdown') || contentType.includes('application/json')) {
      bodyText = rawText.slice(0, 12000);
      scrapedMeta = {
        title: new URL(url).pathname.split('/').filter(Boolean).pop() || new URL(url).hostname,
        description: bodyText,
        displayUrl: '',
        ownerUsername: new URL(url).hostname,
      };
    } else {
      const html = rawText.slice(0, 1024 * 1024);
      const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title =
        extractMetaTag(html, 'property', 'og:title') ||
        extractMetaTag(html, 'name', 'twitter:title') ||
        (titleTagMatch ? decodeHtmlEntities(titleTagMatch[1]).replace(/\s+/g, ' ').trim() : '') ||
        new URL(url).hostname;
      const metaDesc =
        extractMetaTag(html, 'property', 'og:description') ||
        extractMetaTag(html, 'name', 'description') ||
        extractMetaTag(html, 'name', 'twitter:description');
      const rawThumb =
        extractMetaTag(html, 'property', 'og:image') ||
        extractMetaTag(html, 'name', 'twitter:image');
      const author =
        extractMetaTag(html, 'name', 'author') ||
        extractMetaTag(html, 'property', 'og:site_name') ||
        new URL(url).hostname;

      bodyText = extractReadableTextFromHtml(html);
      const combined = [
        metaDesc ? `Summary: ${metaDesc}` : '',
        bodyText ? `\n--- Page Content ---\n${bodyText}` : '',
      ].filter(Boolean).join('\n');

      scrapedMeta = {
        title,
        description: combined || title,
        displayUrl: resolveUrlSafe(rawThumb, url),
        ownerUsername: author,
      };
      logger(`[Ingest] Extracted ${bodyText.length} chars of page text natively.`);
    }
  } catch (e) {
    logger(`[Warning] Native webpage fetch failed: ${e.message}`);
  }

  // Optional Apify fallback ONLY when explicitly enabled and native fetch yielded sparse content
  const needsApify = !scrapedMeta || bodyText.length < 200;
  if (useApify && needsApify) {
    if (apifyToken) {
      logger(`[Ingest] Optional Apify fallback enabled and native content sparse (${bodyText.length} chars). Running apify/website-content-crawler...`);
      const dataset = await runApifyActorSync('apify/website-content-crawler', {
        startUrls: [{ url }],
        maxCrawlPages: 1,
        crawlerType: 'cheerio',
      }, apifyToken, logger, 30000);

      if (dataset && dataset[0]) {
        const resItem = dataset[0];
        const crawledText = (resItem.text || resItem.markdown || '').slice(0, 12000);
        if (crawledText) {
          scrapedMeta = {
            title: resItem.metadata?.title || scrapedMeta?.title || 'Webpage',
            description: [
              resItem.metadata?.description ? `Summary: ${resItem.metadata.description}` : '',
              `\n--- Page Content ---\n${crawledText}`,
            ].filter(Boolean).join('\n'),
            displayUrl: scrapedMeta?.displayUrl || '',
            ownerUsername: scrapedMeta?.ownerUsername || new URL(url).hostname,
          };
        }
      }
    } else {
      logger(`[Warning] Optional Apify scraping was requested, but apifyToken is missing. Using native result.`);
    }
  }

  return scrapedMeta;
}

// ══════════════════════════════════════════════════════════════════════════
// Main Extraction Function (Stateless)
// ══════════════════════════════════════════════════════════════════════════

/**
 * Extract and structure a URL into a complete note object.
 *
 * @param {string} url - The URL to process
 * @param {string} depth - Depth level: 'Quick Summary', 'Detailed Notes', 'Fine-Grained Study'
 * @param {string[]} existingCategories - Array of existing category path strings for LLM reference
 * @param {object} options - { geminiKey, nvidiaKey, apifyToken, folder, userNote, useApify }
 * @param {function} logger - Logging callback function
 * @returns {object} { success, note, error? }
 */
async function extractUrl(url, depth, existingCategories, options, logger) {
  const {
    geminiKey,
    geminiBackupKey,
    nvidiaKey,
    nvidiaBackupKey,
    apifyToken,
    folder,
    userNote,
    useApify = false,
  } = options || {};

  if (!url) {
    return { success: false, error: 'URL is required.' };
  }
  const urlValidation = await assertSafeUrlWithDns(url);
  if (!urlValidation.valid) {
    logger(`[Error] Blocked unsafe URL: ${urlValidation.error}`);
    return { success: false, error: urlValidation.error };
  }
  url = urlValidation.url;

  const geminiKeys = collectApiKeys(geminiKey, geminiBackupKey);
  const nvidiaKeys = collectApiKeys(nvidiaKey, nvidiaBackupKey);

  if (geminiKeys.length === 0 && nvidiaKeys.length === 0) {
    logger(`[Error] Extraction aborted. GEMINI_API_KEY or NVIDIA_API_KEY is required.`);
    return { success: false, error: 'API key is missing. Provide geminiKey or nvidiaKey.' };
  }

  const depthVal = depth || 'Detailed Notes';
  logger(`[Ingest] Starting extraction at ${new Date().toISOString()}`);
  logger(`[Ingest] Processing URL: ${url} (Depth: ${depthVal})`);

  // Build existing categories string for LLM context
  const existingCategoriesStr = Array.isArray(existingCategories)
    ? existingCategories.map(p => `- ${p}`).join('\n')
    : '';

  // ── 1. Scrape metadata ──
  const sourceType = detectSourceType(url);
  let scrapedMeta = null;

  if (sourceType === 'instagram') {
    if (apifyToken) {
      const dataset = await runApifyActorSync('apify/instagram-scraper', {
        directUrls: [url],
        resultsLimit: 1,
        resultsType: 'details'
      }, apifyToken, logger);

      if (dataset && dataset[0]) {
        const resItem = dataset[0];
        scrapedMeta = {
          title: resItem.caption || 'Instagram Post',
          description: resItem.caption || '',
          displayUrl: resItem.displayUrl || resItem.thumbnailUrl || '',
          ownerUsername: resItem.ownerUsername || 'Instagram User'
        };
      }
    } else {
      logger(`[Warning] Instagram URL detected but apifyToken is missing. Skipping scraping.`);
    }
  } else if (sourceType === 'facebook') {
    scrapedMeta = await scrapeFacebookUrl(url, apifyToken, logger);
  } else if (sourceType === 'youtube') {
    // First try native YouTube scraper (HTML player response + oEmbed + captions)
    scrapedMeta = await getYouTubeMetadataFallback(url, logger);

    // Fall back to Apify when transcript or real description is missing
    const needsApifyFallback = !scrapedMeta || !scrapedMeta.hasTranscript || isGenericYouTubeBoilerplate(scrapedMeta.description);

    if (needsApifyFallback && apifyToken) {
      logger(`[Ingest] Falling back to Apify YouTube Scraper for transcript & metadata...`);
      const dataset = await runApifyActorSync('apify/youtube-scraper', {
        startUrls: [{ url }],
        maxResults: 1,
        downloadSubtitles: true,
        subtitlesFormat: 'plaintext',
      }, apifyToken, logger);

      if (dataset && dataset[0]) {
        const resItem = dataset[0];
        const apifySubtitles = extractApifyYouTubeSubtitles(resItem);
        const apifyDesc = typeof resItem.description === 'string' && !isGenericYouTubeBoilerplate(resItem.description)
          ? resItem.description.trim()
          : '';
        const baseDesc = apifyDesc || (!isGenericYouTubeBoilerplate(scrapedMeta?.description) ? scrapedMeta.description : '');
        const combinedDesc = apifySubtitles
          ? `${baseDesc ? `Video Description:\n${baseDesc}\n\n` : ''}Video Transcript:\n${apifySubtitles}`
          : baseDesc;

        scrapedMeta = {
          ...scrapedMeta,
          title: resItem.title || scrapedMeta?.title || 'YouTube Video',
          description: combinedDesc,
          displayUrl: resItem.thumbnailUrl || scrapedMeta?.displayUrl || '',
          ownerUsername: resItem.channelName || scrapedMeta?.ownerUsername || 'YouTube Channel',
          hasTranscript: Boolean(apifySubtitles || scrapedMeta?.hasTranscript),
        };
      }
    }

    if (scrapedMeta && !scrapedMeta.hasTranscript && isGenericYouTubeBoilerplate(scrapedMeta.description) && geminiKeys.length === 0) {
      logger(`[Error] Could not extract YouTube transcript or video description for: ${url}`);
      return { success: false, error: 'Could not extract YouTube video content or transcript. Please try again or ensure Gemini/Apify is configured.' };
    }
  } else if (sourceType === 'github') {
    scrapedMeta = await scrapeGitHubUrl(url, logger);
    if (!scrapedMeta) {
      scrapedMeta = await scrapeGenericWebpage(url, { apifyToken, useApify }, logger);
    }
  } else {
    scrapedMeta = await scrapeGenericWebpage(url, { apifyToken, useApify }, logger);
  }

  if (!scrapedMeta) {
    logger(`[Error] Failed to retrieve any metadata for: ${url}.`);
    return { success: false, error: `Failed to retrieve metadata for ${url}` };
  }

  // ── 2. Call LLM for note structuring ──
  const sourcePromptIntro = sourceType === 'github'
    ? 'Your job is to analyze this GitHub repository and produce a structured technical reference Markdown note.'
    : sourceType === 'web'
      ? 'Your job is to analyze this webpage/article and produce a structured Markdown note.'
      : 'Your job is to analyze this video and produce a structured Markdown note for Obsidian.';

  const sourceDepthGuidance = sourceType === 'github'
    ? `- 'Quick Summary': Concise overview of what the repo does, primary tech stack, and key features (~100-200 words).
- 'Detailed Notes': Clear breakdown of purpose, architecture/tech stack, key features, installation or usage commands, and relevant use cases (~500 words).
- 'Fine-Grained Study': Comprehensive technical breakdown including architecture, dependencies, setup/configuration steps, API/CLI usage, limitations, and direct action items.`
    : sourceType === 'web'
      ? `- 'Quick Summary': High-level bullet points of key takeaways (~100-200 words).
- 'Detailed Notes': Deep dive into subtopics, core concepts, arguments, tools/resources mentioned, and structure (~500 words).
- 'Fine-Grained Study': Extremely comprehensive section-by-section breakdown, key quotes/examples, tools/links referenced, and direct action items.`
      : `- 'Quick Summary': High-level bullet points of key takeaways (~100-200 words).
- 'Detailed Notes': Deep dive into subtopics, core concepts, arguments, tools mentioned, and structure (~500 words).
- 'Fine-Grained Study': Extremely comprehensive step-by-step breakdown, caption breakdown, visual cues/overlays, full quotes, key learnings, and direct action items.`;

  const prompt = `You are an expert research and Personal Knowledge Management assistant. ${sourcePromptIntro}

Source URL: ${url}
Source Type: ${sourceType}
Owner/Author: ${scrapedMeta.ownerUsername || 'Unknown'}
Title / Extracted Content:
${scrapedMeta.description || scrapedMeta.title || ''}

Create a note at the requested depth level: '${depthVal}'.

Here are the existing category paths in the vault for reference:
${existingCategoriesStr}

Decide on the best categoryPath hierarchy for this note (max 2 levels deep, e.g. ${sourceType === 'github' ? "['Development', 'GitHub Repos']" : "['AI', 'New Tech Stack']"} or ['Food', 'Recipes']). 
Align with existing categories if they fit, otherwise create a new one. Do not put slashes or backslashes in path strings.

Format the 'markdown' field exactly as follows based on depth:
${sourceDepthGuidance}

Return the response strictly inside the JSON schema.`;

  let responseJson = null;
  try {
    const llmResult = await generateStructuredNoteWithFallback({
      prompt,
      youtubeUrl: sourceType === 'youtube' ? (scrapedMeta.canonicalUrl || url) : undefined,
      geminiKeys,
      nvidiaKeys,
      logger,
    });
    responseJson = llmResult.noteJson;
  } catch (e) {
    const errMsg = e ? e.message : 'Empty response from LLM API.';
    logger(`[Error] LLM analysis failed: ${errMsg}`);
    return { success: false, error: `LLM analysis failed: ${errMsg}` };
  }

  // ── 3. Parse note properties ──
  const title = responseJson.title || responseJson.Title || 'Untitled Note';
  let categoryPath = responseJson.categoryPath || responseJson.category_path || responseJson.CategoryPath || ['General'];
  const tags = responseJson.tags || responseJson.Tags || [];
  const snippet = responseJson.snippet || responseJson.Snippet || '';
  const markdownBody = responseJson.markdown || responseJson.Markdown || responseJson.content || '';

  if (categoryPath.length > 2) categoryPath = categoryPath.slice(0, 2);
  if (categoryPath.length === 0) categoryPath = ['General'];

  // Apply folder override if provided
  if (folder) {
    categoryPath = folder.split('/').map(s => s.trim()).filter(Boolean);
    if (categoryPath.length === 0) categoryPath = ['General'];
    if (categoryPath.length > 2) categoryPath = categoryPath.slice(0, 2);
  }

  const sanitizedTitle = sanitizeFilename(title);
  const dateFormatted = new Date().toISOString().replace('T', ' ').substring(0, 16);
  const noteId = `${sanitizedTitle}_${Math.floor(Date.now() / 1000)}`;

  // Build frontmatter + full markdown
  const frontmatter = `---\ntitle: "${title}"\nsource: ${url}\nsource_type: ${sourceType}\ndate_processed: ${dateFormatted}\ntags: ${JSON.stringify(tags)}\ncategory: "${categoryPath.join(' / ')}"\n---\n\n`;
  const fullMarkdown = frontmatter + markdownBody;

  // Append user note if provided
  let markdownContent = fullMarkdown;
  if (userNote) {
    markdownContent += `\n\n---\n**User Note:** ${userNote}\n`;
  }

  // ── 4. Download thumbnail ──
  let thumbnailBuffer = null;
  const displayUrl = scrapedMeta.displayUrl || '';

  if (displayUrl) {
    thumbnailBuffer = await downloadImageToBuffer(displayUrl, logger);
  }

  logger(`[Success] Extraction complete for: "${title}"`);

  return {
    success: true,
    note: {
      id: noteId,
      title,
      url,
      sourceType,
      tags,
      categoryPath,
      snippet,
      dateProcessed: dateFormatted,
      markdownContent,
      thumbnailBuffer,
      displayUrl,
    }
  };
}

module.exports = {
  extractUrl,
  detectSourceType,
  extractReadableTextFromHtml,
  parseFacebookPostItem,
  scrapeFacebookUrl,
  scrapeGitHubUrl,
  scrapeGenericWebpage,
  extractYouTubeVideoId,
  isGenericYouTubeBoilerplate,
  extractApifyYouTubeSubtitles,
  getYouTubeMetadataFallback,
};
