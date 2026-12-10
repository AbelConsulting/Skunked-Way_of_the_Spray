'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(process.env.TEST_ROOT || path.join(__dirname, '..'));
const MIME_TYPES = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.ogg': 'audio/ogg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};
const SCORES = [
  { name: 'Top Skunk', score: 42000, achievements: ['first_kill'], prestige: 1 },
  { name: 'Spray Master', score: 28000, achievements: [], prestige: 0 },
];

function createStaticServer() {
  return http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const filePath = path.resolve(ROOT, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!filePath.startsWith(ROOT + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    fs.stat(filePath, (error, stats) => {
      if (error || !stats.isFile()) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader('Content-Type', MIME_TYPES[path.extname(filePath)] || 'application/octet-stream');
      fs.createReadStream(filePath).pipe(response);
    });
  });
}

(async () => {
  const server = createStaticServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    let mode = 'normal';
    let releaseWeek;
    let weekStarted;
    const weekRequest = new Promise(resolve => { weekStarted = resolve; });
    const weekGate = new Promise(resolve => { releaseWeek = resolve; });
    await context.route('https://us-central1-studio-3829586481-2a2cf.cloudfunctions.net/getLeaderboard**', async route => {
      const period = new URL(route.request().url()).searchParams.get('period');
      if (mode === 'race' && period === 'week') {
        weekStarted();
        await weekGate;
      }
      const scores = mode === 'race'
        ? [{ name: period === 'week' ? 'Week score' : 'Month score', score: 100 }]
        : SCORES;
      await route.fulfill({
        status: mode === 'failure' || mode === 'fallback' ? 400 : 200,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify(scores),
      });
    });
    let fallbackQuery;
    await context.route('https://firestore.googleapis.com/**', route => {
      if (mode === 'fallback' && route.request().method() === 'POST') {
        fallbackQuery = route.request().postDataJSON().structuredQuery;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify([{ document: { fields: {
            initials: { stringValue: 'BEST' },
            score: { integerValue: '10000' },
            date: { timestampValue: new Date().toISOString() },
          } } }]),
        });
      }
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: '{}',
      });
    });
    let submitStatus = 400;
    await context.route('https://us-central1-studio-3829586481-2a2cf.cloudfunctions.net/submitScore', route =>
      route.fulfill({
        status: submitStatus,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ error: 'bad_score' }),
      })
    );

    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.gameReady === true, { timeout: 15000 });
    await page.locator('#menu-scores-btn').click();
    await page.locator('#scores-panel-arcade .scoreboard-entry').first().waitFor({ state: 'visible' });

    const rendered = await page.locator('#scores-panel-arcade .scoreboard-entry').allTextContents();
    assert.equal(rendered.length, SCORES.length);
    assert.match(rendered[0], /Top Skunk/);
    assert.match(rendered[1], /Spray Master/);
    assert.deepEqual(pageErrors, []);
    assert.equal(await page.locator('#error-overlay').isVisible(), false);

    mode = 'race';
    await page.locator('#menu-scores-board .scoreboard-tab[data-period="week"]').click();
    await weekRequest;
    await page.locator('#menu-scores-board .scoreboard-tab[data-period="month"]').click();
    await page.locator('#menu-scores-board .scoreboard-entry').first().waitFor();
    assert.match(await page.locator('#menu-scores-board .scoreboard-entry').first().innerText(), /Month score/);
    releaseWeek();
    await page.waitForTimeout(100);
    assert.match(await page.locator('#menu-scores-board .scoreboard-entry').first().innerText(), /Month score/);

    mode = 'failure';
    await page.locator('#menu-scores-board .scoreboard-refresh').first().click();
    await page.locator('#menu-scores-board .scoreboard-state--error').waitFor();
    assert.match(await page.locator('#menu-scores-board .scoreboard-state--error').innerText(), /Couldn't reach/);

    mode = 'fallback';
    const fallbackScores = await page.evaluate(() => window.Highscores.loadScores('week'));
    assert.equal(fallbackScores[0].name, 'BEST');
    assert.equal(fallbackQuery.limit, 10);
    assert.equal(fallbackQuery.where.fieldFilter.field.fieldPath, 'date');
    assert.equal(fallbackQuery.orderBy[0].field.fieldPath, 'score');
    assert.equal(fallbackQuery.orderBy[0].direction, 'DESCENDING');

    mode = 'normal';
    await page.evaluate(async () => {
      window.PlayGamesServices = {
        isAvailable: () => true,
        showLeaderboard: async () => { window.googleLeaderboardOpened = true; return false; },
      };
      const board = document.getElementById('menu-scores-board');
      board.innerHTML = '';
      await window.Highscores.renderScoreboard(board);
    });
    await page.getByRole('button', { name: 'Google Play leaderboard' }).click();
    assert.equal(await page.evaluate(() => window.googleLeaderboardOpened), true);
    assert.match(await page.locator('#menu-scores-board [role="status"]').innerText(), /Unable to open/);
    await page.setViewportSize({ width: 740, height: 360 });
    assert.equal(await page.getByRole('button', { name: 'Google Play leaderboard' }).isVisible(), true);

    const submission = await page.evaluate(async () => {
      let googleSubmissions = 0;
      window.PlayGamesServices = {
        isAvailable: () => true,
        submitScore: async () => { googleSubmissions++; return true; },
      };
      const result = await window.Highscores.addScore(1234, 'TEST', { runId: 'test-run-1234' });
      return { result, googleSubmissions };
    });
    assert.equal(submission.result, false, 'a rejected global score is not reported as submitted');
    assert.equal(submission.googleSubmissions, 0, 'the initials flow does not resubmit to Google Play');

    submitStatus = 429;
    const queued = await page.evaluate(() => window.Highscores.addScore(1234, 'TEST', { runId: 'rate-limit-run-1234' }));
    assert.equal(queued, 'queued', 'rate-limited scores are kept for retry');
    const fullQueueResult = await page.evaluate(async () => {
      const entries = Array.from({ length: 25 }, (_, i) => ({
        score: 10000 + i, meta: { runId: `existing-run-${i}` }, queuedAt: Date.now(),
      }));
      localStorage.setItem('skunkfu.pendingScoreSubmits.v1', JSON.stringify(entries));
      return window.Highscores.addScore(1, 'TEST', { runId: 'overflow-run-1234' });
    });
    assert.equal(fullQueueResult, false, 'a score discarded by a full queue is not reported as saved');
    const storageFailureResult = await page.evaluate(async () => {
      localStorage.removeItem('skunkfu.pendingScoreSubmits.v1');
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'skunkfu.pendingScoreSubmits.v1') throw new Error('storage unavailable');
        return original.call(this, key, value);
      };
      try {
        return await window.Highscores.addScore(1234, 'TEST', { runId: 'storage-failure-1234' });
      } finally {
        Storage.prototype.setItem = original;
      }
    });
    assert.equal(storageFailureResult, false, 'a score that cannot be persisted is not reported as saved');

    const victorySubmissions = await page.evaluate(() => {
      let submissions = 0;
      window.PlayGamesServices.submitScore = async () => { submissions++; return true; };
      window.Highscores.isHighScore = async () => false;
      window.game.score = 1234;
      window.game.victory();
      return submissions;
    });
    assert.equal(victorySubmissions, 1, 'a campaign victory submits to Google Play');
    assert.deepEqual(pageErrors, []);

    console.log('PASS populated arcade scoreboard renders entries without a runtime error.');
    await context.close();
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
