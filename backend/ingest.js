/**
 * ingest.js — Stateless URL Extraction Engine for TreeMind AI v2
 *
 * Scrapes metadata from URLs, calls LLM for structuring, downloads thumbnails,
 * and returns the complete note object in-memory. No database writes.
 */

// ── Helper: Sanitize filename ──
function sanitizeFilename(name) {
  const sanitized = name.replace(/[^a-zA-Z0-9\s\-]/g, '_').replace(/\s+/g, '_');
  return sanitized.replace(/^_+|_+$/g, '').toLowerCase();
}

// ── Helper: Decode HTML entities ──
function decodeHtmlEntities(str) {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// ── Helper: Repair missing trailing quotes/braces in LLM JSON output ──
function repairJson(str) {
  let trimmed = str.trim();
  if (!trimmed.endsWith('}')) {
    const quoteCount = (trimmed.match(/"/g) || []).length;
    if (quoteCount % 2 !== 0) {
      trimmed += '"';
    }
    if (!trimmed.endsWith('}')) {
      trimmed += '\n}';
    }
  }
  return trimmed;
}

// ── Helper: Robust JSON parser for LLM outputs with raw newlines ──
function parseRobustJson(str) {
  const repaired = repairJson(str);
  try {
    return JSON.parse(repaired);
  } catch (e) {
    try {
      // Escape raw newlines inside double quotes
      let sanitized = repaired.replace(/"([^"\\]|\\.)*"/g, (match) => {
        return match.replace(/\r?\n/g, '\\n');
      });
      return JSON.parse(sanitized);
    } catch (e2) {
      throw new Error(`JSON parse failed: ${e.message} (Sanitization retry failed: ${e2.message})`);
    }
  }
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
    logger(`[Ingest] Downloading thumbnail from: ${url}`);
    const res = await fetchWithRetry(url, {}, 3, 2000, logger);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arrayBuffer = await res.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch (e) {
    logger(`[Warning] Failed to download thumbnail: ${e.message}`);
    return null;
  }
}

// ── Helper: Fallback metadata scraper for YouTube ──
async function getYouTubeMetadataFallback(url, logger) {
  try {
    logger(`[Ingest] Running native fallback scraper for YouTube: ${url}`);
    const res = await fetchWithRetry(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      }
    }, 3, 2000, logger);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();

    const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/) || html.match(/<title>([^<]+)<\/title>/);
    const descMatch = html.match(/<meta property="og:description" content="([^"]+)"/) || html.match(/<meta name="description" content="([^"]+)"/);
    const thumbMatch = html.match(/<meta property="og:image" content="([^"]+)"/) || html.match(/<link rel="image_src" href="([^"]+)"/);

    // Extract video ID for fallback thumbnail
    const videoIdMatch = url.match(/(?:v=|\/shorts\/|\/embed\/|\/v\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    const videoId = videoIdMatch ? videoIdMatch[1] : '';

    let parsedTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).trim() : 'YouTube Video';
    if (!parsedTitle || parsedTitle.toLowerCase() === 'youtube' || parsedTitle === ' - YouTube' || parsedTitle.toLowerCase() === 'youtube video') {
      parsedTitle = `YouTube Video ${videoId ? `(${videoId})` : ''}`;
    }

    const meta = {
      title: parsedTitle,
      description: descMatch ? decodeHtmlEntities(descMatch[1]) : '',
      displayUrl: thumbMatch ? thumbMatch[1] : (videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : ''),
      ownerUsername: 'YouTube Creator'
    };
    logger(`[Ingest] Successfully scraped fallback YouTube metadata: "${meta.title}"`);
    return meta;
  } catch (e) {
    logger(`[Warning] YouTube fallback scraping failed: ${e.message}`);
    return null;
  }
}

// ── Helper: Sync run Apify Actor ──
async function runApifyActorSync(actorName, input, apifyToken, logger) {
  try {
    const cleanActorName = actorName.replace(/\//g, '~');
    logger(`[Apify] Triggering actor ${actorName} synchronously...`);
    const res = await fetchWithRetry(`https://api.apify.com/v2/acts/${cleanActorName}/run-sync-get-dataset-items?token=${apifyToken}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(input)
    }, 3, 2000, logger);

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

// ══════════════════════════════════════════════════════════════════════════
// Main Extraction Function (Stateless)
// ══════════════════════════════════════════════════════════════════════════

/**
 * Extract and structure a URL into a complete note object.
 *
 * @param {string} url - The URL to process
 * @param {string} depth - Depth level: 'Quick Summary', 'Detailed Notes', 'Fine-Grained Study'
 * @param {string[]} existingCategories - Array of existing category path strings for LLM reference
 * @param {object} options - { geminiKey, nvidiaKey, apifyToken, folder, userNote }
 * @param {function} logger - Logging callback function
 * @returns {object} { success, note, error? }
 */
async function extractUrl(url, depth, existingCategories, options, logger) {
  const { geminiKey, nvidiaKey, apifyToken, folder, userNote } = options || {};

  if (!url) {
    return { success: false, error: 'URL is required.' };
  }
  if (!geminiKey && !nvidiaKey) {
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
  let scrapedMeta = null;

  if (url.includes('instagram.com')) {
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
  } else if (url.includes('facebook.com') || url.includes('fb.watch') || url.includes('fb.com')) {
    if (apifyToken) {
      const dataset = await runApifyActorSync('apify/facebook-reels-scraper', {
        startUrls: [{ url }],
        resultsLimit: 1
      }, apifyToken, logger);

      if (dataset && dataset[0]) {
        const resItem = dataset[0];
        scrapedMeta = {
          title: resItem.caption || resItem.title || 'Facebook Video',
          description: resItem.caption || resItem.text || resItem.description || '',
          displayUrl: resItem.thumbnail || resItem.thumbnailUrl || resItem.thumbnail_url || resItem.image || '',
          ownerUsername: resItem.ownerUsername || resItem.author || resItem.pageName || 'Facebook Page'
        };
      }
    } else {
      logger(`[Warning] Facebook URL detected but apifyToken is missing. Skipping scraping.`);
    }
  } else if (url.includes('youtube.com') || url.includes('youtu.be')) {
    // First try fallback scraper for YouTube
    scrapedMeta = await getYouTubeMetadataFallback(url, logger);

    // If description is missing, try Apify for deeper analysis
    const needsApifyFallback = !scrapedMeta || !scrapedMeta.description;

    if (needsApifyFallback && apifyToken) {
      logger(`[Ingest] Falling back to Apify YouTube Scraper for deeper analysis...`);
      const dataset = await runApifyActorSync('apify/youtube-scraper', {
        startUrls: [{ url }],
        maxResults: 1
      }, apifyToken, logger);

      if (dataset && dataset[0]) {
        const resItem = dataset[0];
        scrapedMeta = {
          title: resItem.title || scrapedMeta?.title || 'YouTube Video',
          description: resItem.description || scrapedMeta?.description || '',
          displayUrl: resItem.thumbnailUrl || scrapedMeta?.displayUrl || '',
          ownerUsername: resItem.channelName || scrapedMeta?.ownerUsername || 'YouTube Channel'
        };
      }
    }
  } else {
    // General webpage fallback
    logger(`[Ingest] General webpage detected. Fetching page headers...`);
    try {
      const res = await fetchWithRetry(url, {}, 3, 2000, logger);
      const html = await res.text();
      const titleMatch = html.match(/<title>([^<]+)<\/title>/);
      const descMatch = html.match(/<meta name="description" content="([^"]+)"/);
      scrapedMeta = {
        title: titleMatch ? decodeHtmlEntities(titleMatch[1]) : 'Webpage',
        description: descMatch ? decodeHtmlEntities(descMatch[1]) : '',
        displayUrl: '',
        ownerUsername: new URL(url).hostname
      };
    } catch (e) {
      logger(`[Warning] Webpage fetch failed: ${e.message}`);
    }
  }

  if (!scrapedMeta) {
    logger(`[Error] Failed to retrieve any metadata for: ${url}.`);
    return { success: false, error: `Failed to retrieve metadata for ${url}` };
  }

  // ── 2. Call LLM for note structuring ──
  const prompt = `You are an expert research and Personal Knowledge Management assistant. Your job is to analyze this video and produce a structured Markdown note for Obsidian.

Metadata scraped from the post:
Owner/Author: ${scrapedMeta.ownerUsername || 'Unknown'}
Post Title/Caption/Description:
${scrapedMeta.description || scrapedMeta.title || ''}

Create a note at the requested depth level: '${depthVal}'.

Here are the existing category paths in the vault for reference:
${existingCategoriesStr}

Decide on the best categoryPath hierarchy for this note (max 2 levels deep, e.g. ['AI', 'New Tech Stack'] or ['Food', 'Recipes']). 
Align with existing categories if they fit, otherwise create a new one. Do not put slashes or backslashes in path strings.

Format the 'markdown' field exactly as follows based on depth:
- 'Quick Summary': High-level bullet points of key takeaways (~100-200 words).
- 'Detailed Notes': Deep dive into subtopics, core concepts, arguments, tools mentioned, and structure (~500 words).
- 'Fine-Grained Study': Extremely comprehensive step-by-step breakdown, caption breakdown, visual cues/overlays, full quotes, key learnings, and direct action items.

Return the response strictly inside the JSON schema.`;

  let responseJson = null;
  let lastLlmError = null;

  if (nvidiaKey) {
    try {
      const modelName = 'meta/llama-3.1-70b-instruct';
      logger(`[LLM] Calling NVIDIA NIM API (${modelName})...`);
      const res = await fetchWithRetry('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${nvidiaKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: modelName,
          messages: [
            {
              role: 'user',
              content: prompt + "\nRespond strictly in valid JSON format matching this schema:\n{\n  \"title\": \"A clean, concise title for the note (string)\",\n  \"categoryPath\": [\"Category\", \"Subcategory\"] (array of 1-2 strings),\n  \"tags\": [\"tag1\", \"tag2\"] (array of 3-5 strings),\n  \"snippet\": \"A brief 20-30 word summary snippet for the index (string)\",\n  \"markdown\": \"The complete structured note content in Markdown. Do not include YAML frontmatter. (string)\"\n}"
            }
          ],
          temperature: 0.2,
          max_tokens: 2048
        })
      }, 3, 2000, logger);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      const rawContent = data.choices[0].message.content.trim();
      const jsonMatch = rawContent.match(/```json\s*([\s\S]*?)\s*```/) || rawContent.match(/```\s*([\s\S]*?)\s*```/);
      const jsonString = jsonMatch ? jsonMatch[1].trim() : rawContent;
      responseJson = parseRobustJson(jsonString);
    } catch (e) {
      lastLlmError = e;
      logger(`[Warning] NVIDIA NIM failed (${e.message})${geminiKey ? ', falling back to Gemini API...' : ''}`);
    }
  }

  if (!responseJson && geminiKey) {
    try {
      const geminiModel = 'gemini-3.5-flash-lite';
      logger(`[LLM] Calling Gemini API (${geminiModel})...`);
      const res = await fetchWithRetry(`https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${encodeURIComponent(geminiKey)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                title: { type: 'STRING' },
                categoryPath: { type: 'ARRAY', items: { type: 'STRING' } },
                tags: { type: 'ARRAY', items: { type: 'STRING' } },
                snippet: { type: 'STRING' },
                markdown: { type: 'STRING' }
              },
              required: ['title', 'categoryPath', 'tags', 'snippet', 'markdown']
            }
          }
        })
      }, 3, 2000, logger);
      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }
      const data = await res.json();
      responseJson = parseRobustJson(data.candidates[0].content.parts[0].text);
    } catch (e) {
      lastLlmError = e;
    }
  }

  if (!responseJson) {
    const errMsg = lastLlmError ? lastLlmError.message : 'Empty response from LLM API.';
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
    categoryPath = folder.split('/').filter(Boolean);
    if (categoryPath.length === 0) categoryPath = ['General'];
    if (categoryPath.length > 2) categoryPath = categoryPath.slice(0, 2);
  }

  const sanitizedTitle = sanitizeFilename(title);
  const dateFormatted = new Date().toISOString().replace('T', ' ').substring(0, 16);
  const noteId = `${sanitizedTitle}_${Math.floor(Date.now() / 1000)}`;

  // Build frontmatter + full markdown
  const frontmatter = `---\ntitle: "${title}"\nsource: ${url}\ndate_processed: ${dateFormatted}\ntags: ${JSON.stringify(tags)}\ncategory: "${categoryPath.join(' / ')}"\n---\n\n`;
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

module.exports = { extractUrl };
