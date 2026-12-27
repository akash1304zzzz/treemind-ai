const test = require('node:test');
const assert = require('node:assert/strict');

const {
  collectApiKeys,
  generateStructuredNoteWithFallback,
  generateChatReplyWithFallback,
} = require('../llm');

test('collectApiKeys deduplicates, splits comma-separated keys, and drops empty values', () => {
  const keys = collectApiKeys(' key1 , key2 ', '', null, ['key2', 'key3']);
  assert.deepEqual(keys, ['key1', 'key2', 'key3']);
});

test('generateStructuredNoteWithFallback falls back from failing primary Gemini key to backup NVIDIA key', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    if (url.includes('generativelanguage.googleapis.com')) {
      return {
        ok: false,
        status: 429,
        text: async () => 'Quota exceeded',
      };
    }
    if (url.includes('integrate.api.nvidia.com')) {
      assert.equal(init.headers.Authorization, 'Bearer nv-backup-key');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'Recovered Note',
                  categoryPath: ['AI', 'Fallback'],
                  tags: ['nvidia', 'backup'],
                  snippet: 'Successfully recovered with backup key.',
                  markdown: '# Recovered\nWorks seamlessly.',
                }),
              },
            },
          ],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const logs = [];
  const result = await generateStructuredNoteWithFallback({
    prompt: 'Summarize this test page',
    geminiKeys: ['gem-primary'],
    nvidiaKeys: ['nv-backup-key'],
    logger: (m) => logs.push(m),
    fetchFn: mockFetch,
  });

  assert.equal(result.provider, 'Backup NVIDIA');
  assert.equal(result.noteJson.title, 'Recovered Note');
  assert.equal(calls.length, 2);
  assert.ok(logs.some((l) => l.includes('switching to backup API')));
});

test('generateStructuredNoteWithFallback uses secondary NVIDIA key when primary NVIDIA key fails', async () => {
  const usedAuths = [];
  const mockFetch = async (url, init) => {
    usedAuths.push(init.headers.Authorization);
    if (init.headers.Authorization === 'Bearer nv-primary') {
      return { ok: false, status: 401, text: async () => 'Invalid key' };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: '```json\n{"title":"Second Key Works","categoryPath":["General"],"tags":["ok"],"snippet":"ok","markdown":"Body"}\n```',
            },
          },
        ],
      }),
    };
  };

  const result = await generateStructuredNoteWithFallback({
    prompt: 'Test secondary NVIDIA fallback',
    geminiKeys: [],
    nvidiaKeys: ['nv-primary', 'nv-secondary'],
    logger: () => {},
    fetchFn: mockFetch,
  });

  assert.deepEqual(usedAuths, ['Bearer nv-primary', 'Bearer nv-secondary']);
  assert.equal(result.noteJson.title, 'Second Key Works');
});

test('generateChatReplyWithFallback falls back from Gemini failure to NVIDIA key', async () => {
  const mockFetch = async (url) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      throw new Error('Network timeout');
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'Answer from NVIDIA backup.' } }],
      }),
    };
  };

  const result = await generateChatReplyWithFallback({
    systemInstruction: 'Stay in context',
    messages: [{ role: 'user', content: 'Hello?' }],
    geminiKeys: ['gem-1'],
    nvidiaKeys: ['nv-1'],
    logger: () => {},
    fetchFn: mockFetch,
  });

  assert.equal(result.reply, 'Answer from NVIDIA backup.');
  assert.equal(result.provider, 'Backup NVIDIA');
});
