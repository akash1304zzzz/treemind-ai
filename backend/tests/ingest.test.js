const test = require('node:test');
const assert = require('node:assert/strict');

const {
  detectSourceType,
  parseFacebookPostItem,
  scrapeFacebookUrl,
} = require('../ingest');

test('detectSourceType recognizes Facebook share, watch, and fb.watch URLs', () => {
  assert.equal(detectSourceType('https://www.facebook.com/share/v/1CLnb5rYgx/'), 'facebook');
  assert.equal(detectSourceType('https://m.facebook.com/watch/?v=1398386219031137'), 'facebook');
  assert.equal(detectSourceType('https://fb.watch/abc123/'), 'facebook');
});

test('parseFacebookPostItem extracts message.text, seo_llm_content, thumbnail, owner, and videoUrl', () => {
  const sample = {
    facebookUrl: 'https://www.facebook.com/share/v/1CLnb5rYgx/',
    message: {
      text: 'VIRAL ONE-POT CHICKEN CHANGEZI\nIngredients: Chicken 750g',
    },
    pageName: 'chefsougato',
    short_form_video_context: {
      video: {
        first_frame_thumbnail: 'https://cdn.example.com/frame1.jpg',
        seo_llm_content: {
          title: 'Viral One-Pot Chicken Changezi Recipe',
          summary: 'A chef prepares Chicken Changezi in a professional kitchen.',
        },
      },
      playback_video: {
        thumbnailImage: { uri: 'https://cdn.example.com/thumb.jpg' },
        videoDeliveryLegacyFields: {
          browser_native_hd_url: 'https://cdn.example.com/video-hd.mp4',
          browser_native_sd_url: 'https://cdn.example.com/video-sd.mp4',
        },
      },
      video_owner: {
        name: 'ChefSougato',
      },
    },
  };

  const parsed = parseFacebookPostItem(sample);
  assert.ok(parsed);
  assert.equal(parsed.videoTitle, 'Viral One-Pot Chicken Changezi Recipe');
  assert.equal(parsed.videoSummary, 'A chef prepares Chicken Changezi in a professional kitchen.');
  assert.equal(parsed.descriptionText, 'VIRAL ONE-POT CHICKEN CHANGEZI\nIngredients: Chicken 750g');
  assert.equal(parsed.displayUrl, 'https://cdn.example.com/thumb.jpg');
  assert.equal(parsed.ownerUsername, 'ChefSougato');
  assert.equal(parsed.videoUrl, 'https://cdn.example.com/video-hd.mp4');
  assert.equal(parsed.isVideoPost, true);
});

test('parseFacebookPostItem rejects Apify error dataset items', () => {
  assert.equal(
    parseFacebookPostItem({
      url: 'https://www.facebook.com/share/v/1CLnb5rYgx/',
      error: 'no_items',
      errorDescription: 'Empty or private data for provided input',
    }),
    null
  );
});

test('scrapeFacebookUrl skips transcript fallback when seo_llm_content or native transcript is present', async () => {
  const calls = [];
  const mockRunActor = async (actorName, input) => {
    calls.push({ actorName, input });
    return [
      {
        message: { text: 'Full recipe description here' },
        short_form_video_context: {
          video: {
            seo_llm_content: {
              title: 'Chicken Changezi',
              summary: 'Chef cooks marinated chicken in ghee and tomato puree.',
            },
          },
          playback_video: {
            thumbnailImage: { uri: 'https://cdn.example.com/thumb.jpg' },
          },
          video_owner: { name: 'ChefSougato' },
        },
      },
    ];
  };

  const logs = [];
  const result = await scrapeFacebookUrl(
    'https://www.facebook.com/share/v/1CLnb5rYgx/',
    'test-token',
    (msg) => logs.push(msg),
    mockRunActor
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].actorName, 'apify/facebook-posts-scraper');
  assert.equal(calls[0].input.captionText, true);
  assert.equal(result.title, 'Chicken Changezi');
  assert.equal(result.ownerUsername, 'ChefSougato');
  assert.equal(result.displayUrl, 'https://cdn.example.com/thumb.jpg');
  assert.match(result.description, /Video Content Summary:\nChef cooks marinated chicken/);
  assert.match(result.description, /Post Description:\nFull recipe description here/);
});

test('scrapeFacebookUrl falls back to sian.agency/facebook-ai-transcript-extractor when video summary and transcript are missing', async () => {
  const calls = [];
  const mockRunActor = async (actorName, input) => {
    calls.push({ actorName, input });
    if (actorName === 'apify/facebook-posts-scraper') {
      return [
        {
          message: { text: 'Full post description without video summary' },
          pageName: 'CreatorPage',
          short_form_video_context: {
            playback_video: {
              thumbnailImage: { uri: 'https://cdn.example.com/thumb.jpg' },
              videoDeliveryLegacyFields: {
                browser_native_sd_url: 'https://cdn.example.com/video-sd.mp4',
              },
            },
          },
        },
      ];
    }
    if (actorName === 'sian.agency/facebook-ai-transcript-extractor') {
      return [
        {
          transcript: 'Spoken explanation extracted from the video audio.',
          caption: 'Truncated...',
          username: 'CreatorPage',
          status: 'done',
        },
      ];
    }
    return [];
  };

  const result = await scrapeFacebookUrl(
    'https://www.facebook.com/share/v/1CLnb5rYgx/',
    'test-token',
    () => {},
    mockRunActor
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].actorName, 'apify/facebook-posts-scraper');
  assert.equal(calls[1].actorName, 'sian.agency/facebook-ai-transcript-extractor');
  assert.match(result.description, /Video Transcript:\nSpoken explanation extracted from the video audio\./);
  assert.match(result.description, /Post Description:\nFull post description without video summary/);
});

test('scrapeFacebookUrl returns null when apifyToken is missing or all actors return errors', async () => {
  const missingToken = await scrapeFacebookUrl(
    'https://www.facebook.com/share/v/1CLnb5rYgx/',
    '',
    () => {}
  );
  assert.equal(missingToken, null);

  const mockErrorActor = async () => [{ error: 'no_items', errorDescription: 'Private' }];
  const failed = await scrapeFacebookUrl(
    'https://www.facebook.com/share/v/1CLnb5rYgx/',
    'test-token',
    () => {},
    mockErrorActor
  );
  assert.equal(failed, null);
});
