import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined, headless:true});
const file = fileURLToPath(new URL('../extension/inline-target.js', import.meta.url));
const outer = '/author/status/122';
const quoted = '/source/status/311';
const poster = 'https://pbs.twimg.com/amplify_video_thumb/5432/img/thumb.jpg';
try {
  const page = await browser.newPage();
  let body;
  await page.route('**/*', r => r.request().isNavigationRequest()
    ? r.fulfill({contentType:'text/html', body}) : r.abort());
  async function load(markup) {
    body = markup;
    await page.goto('https://x.com/home');
    await page.addScriptTag({path:file});
  }
  const target = name => page.locator('#' + name).evaluate(v => globalThis.shizhenInlineTarget(v));
  await load('<article data-testid="tweet"><a href="' + outer + '"><time>Today</time></a><video id="parent"></video>' +
    '<div role="link" tabindex="0"><time>Yesterday</time><div data-testid="tweetText"><a href="/wrong/status/999">Link</a></div>' +
    '<div data-testid="tweetPhoto"><div data-testid="videoPlayer"><video id="quoted" poster="' + poster + '"></video></div></div></div></article>');
  let result = await target('quoted');
  assert.equal(result.quoted,true);
  assert.equal(result.postURL,'');
  assert.equal(result.outerPostURL,'https://x.com' + outer);
  assert.equal(result.onlyVideo,true);
  assert.equal(result.poster,poster);
  result = await target('parent');
  assert.equal(result.quoted,false);
  assert.equal(result.postURL,'https://x.com' + outer);
  assert.equal(result.onlyVideo,true);

  const overlayLink = path => '<a aria-hidden="true" tabindex="-1" href="' + path + '"></a>';
  await load('<div role="link" data-href="' + outer + '">' + overlayLink(outer) + '<article><video id="parent"></video>' +
    '<div role="link" data-slot="embedded-tweet-frame" data-href="' + quoted + '">' + overlayLink(quoted) +
    '<article><a data-base-ui-tooltip-trigger href="' + quoted + '">Yesterday</a><video id="quoted"></video></article></div></article></div>');
  for (const source of ['data-href','overlay','date']) {
    if (source === 'overlay') await page.locator('[data-slot]').evaluate(el => el.removeAttribute('data-href'));
    if (source === 'date') await page.locator('[data-slot] > a').evaluate(el => el.remove());
    result = await target('quoted');
    assert.equal(result.postURL,'https://x.com' + quoted,source);
    assert.equal(result.outerPostURL,'https://x.com' + outer,source);
    assert.equal(result.quoted,true,source);
    assert.equal(result.onlyVideo,true,source);
  }
  assert.equal((await target('parent')).postURL,'https://x.com' + outer);
  console.log('Feed cards: anonymous timeline quote and all three public-profile permalink forms passed.');
} finally { await browser.close(); }
