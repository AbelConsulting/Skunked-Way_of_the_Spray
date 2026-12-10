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
const PERIOD_SCORES = {
  week: [{ name: 'Weekly leader', score: 12000 }],
  month: [{ name: 'Monthly leader', score: 24000 }],
  alltime: [{ name: 'All-time leader', score: 48000 }],
};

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
      const scores = mode === 'empty' ? []
        : mode === 'periods' ? PERIOD_SCORES[period]
        : mode === 'race'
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
    const freshTimestamp = await page.evaluate(async () => {
      const originalNow = Date.now;
      const now = originalNow();
      Date.now = () => now;
      try {
        await window.Highscores.renderScoreboard(document.getElementById('menu-scores-board'));
        return document.querySelector('#menu-scores-board .scoreboard-updated').textContent;
      } finally {
        Date.now = originalNow;
      }
    });
    assert.equal(freshTimestamp, 'Updated just now', 'a freshly loaded board immediately shows its update time');

    const periodTabs = page.locator('#menu-scores-board .scoreboard-tab');
    assert.deepEqual(await periodTabs.allTextContents(), ['This Week', 'This Month', 'All Time']);
    mode = 'periods';
    for (const period of ['week', 'month', 'alltime']) {
      await page.locator(`#menu-scores-board .scoreboard-tab[data-period="${period}"]`).click();
      await page.locator('#menu-scores-board .scoreboard-entry').filter({ hasText: PERIOD_SCORES[period][0].name }).waitFor();
      assert.equal(await page.locator('#menu-scores-board .scoreboard-tab[aria-selected="true"]').getAttribute('data-period'), period);
      assert.equal(await page.locator('#menu-scores-board .scoreboard-list').getAttribute('aria-busy'), 'false');
    }
    const allTimeTab = periodTabs.filter({ hasText: 'All Time' });
    await allTimeTab.focus();
    for (const [key, period] of [['Home', 'week'], ['ArrowLeft', 'alltime'], ['ArrowRight', 'week'], ['End', 'alltime']]) {
      await page.keyboard.press(key);
      const selected = page.locator('#menu-scores-board .scoreboard-tab[aria-selected="true"]');
      assert.equal(await selected.getAttribute('data-period'), period);
      assert.equal(await selected.evaluate(el => el === document.activeElement), true);
    }
    await page.locator('#menu-scores-board .scoreboard-entry').filter({ hasText: 'All-time leader' }).waitFor();
    mode = 'empty';
    await page.locator('#menu-scores-board .scoreboard-tab[data-period="week"]').click();
    await page.locator('#menu-scores-board .scoreboard-state--empty').waitFor();
    assert.match(await page.locator('#menu-scores-board .scoreboard-state--empty').innerText(), /No scores this week/);
    mode = 'normal';
    await allTimeTab.click();
    await page.locator('#menu-scores-board .scoreboard-entry').first().waitFor();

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
    await page.waitForTimeout(10100);
    assert.equal(await page.locator('#menu-scores-board .scoreboard-updated').innerText(), '', 'failed requests do not show a stale success timestamp');
    assert.equal(await page.locator('#menu-scores-board .scoreboard-refresh').isEnabled(), true);
    mode = 'periods';
    await page.locator('#menu-scores-board .scoreboard-refresh').click();
    await page.locator('#menu-scores-board .scoreboard-entry').filter({ hasText: 'Monthly leader' }).waitFor();

    mode = 'fallback';
    for (const period of ['week', 'month']) {
      const fallbackScores = await page.evaluate(period => window.Highscores.loadScores(period), period);
      assert.equal(fallbackScores[0].name, 'BEST');
      assert.equal(fallbackQuery.limit, 10);
      assert.equal(fallbackQuery.where.fieldFilter.field.fieldPath, 'date');
      assert.equal(fallbackQuery.orderBy[0].field.fieldPath, 'score');
      assert.equal(fallbackQuery.orderBy[0].direction, 'DESCENDING');
    }

    mode = 'normal';
    const googleCalls = await page.evaluate(async () => {
      const calls = [];
      window.Capacitor = { Plugins: { PlayGamesServices: {
        submitScore: async params => { calls.push({ kind: 'submit', ...params }); },
        showLeaderboard: async params => { calls.push({ kind: 'show', ...params }); },
      } } };
      await window.PlayGamesServices.submitScore(42000);
      await window.PlayGamesServices.submitSurvivalWave(7);
      await window.PlayGamesServices.submitSpeedrunTime(123456);
      await window.PlayGamesServices.showSurvivalLeaderboard('weekly');
      await window.PlayGamesServices.showSpeedrunLeaderboard();
      return calls;
    });
    assert.deepEqual(googleCalls, [
      { kind: 'submit', leaderboardId: 'CgkI5NbknI4GEAIQAQ', score: 42000 },
      { kind: 'submit', leaderboardId: 'CgkI5NbknI4GEAIQPA', score: 7 },
      { kind: 'submit', leaderboardId: 'CgkI5NbknI4GEAIQOw', score: 123456 },
      { kind: 'show', leaderboardId: 'CgkI5NbknI4GEAIQPA', timeSpan: 'WEEKLY' },
      { kind: 'show', leaderboardId: 'CgkI5NbknI4GEAIQOw' },
    ]);

    await page.evaluate(async () => {
      window.PlayGamesServices = {
        isAvailable: () => true,
        showLeaderboard: async () => { throw new Error('Arcade shortcut must not open'); },
        showSpeedrunLeaderboard: async () => { throw new Error('Speedrun shortcut must not open'); },
        showSurvivalLeaderboard: async () => { window.googleSurvivalOpened = true; return !window.failGoogleSurvival; },
      };
      window.failGoogleSurvival = true;
      const board = document.getElementById('menu-scores-board');
      board.innerHTML = '';
      window._openMenuScores('survival');
    });
    await page.getByRole('button', { name: 'Google Play survival' }).click();
    assert.equal(await page.evaluate(() => window.googleSurvivalOpened), true);
    assert.match(await page.locator('#menu-survival-board [role="status"]').innerText(), /Unable to open/);
    await page.evaluate(() => { window.failGoogleSurvival = false; });
    await page.getByRole('button', { name: 'Google Play survival' }).click();
    assert.equal(await page.locator('#menu-survival-board [role="status"]').innerText(), '');
    mode = 'periods';
    await page.locator('.scores-mode-tab[data-scores-tab="arcade"]').click();
    await page.locator('#menu-scores-board .scoreboard-entry').filter({ hasText: 'Monthly leader' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Google Play leaderboard', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Google Play speedrun', exact: true }).count(), 0);
    assert.deepEqual(await periodTabs.allTextContents(), ['This Week', 'This Month', 'All Time']);
    await page.setViewportSize({ width: 740, height: 360 });
    await page.locator('#menu-scores-overlay .menu-sub-panel').evaluate(el => { el.scrollTop = 0; });
    for (const tab of await periodTabs.all()) {
      assert.equal(await tab.isVisible(), true);
      const bounds = await tab.boundingBox();
      assert.ok(bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= 740 &&
        bounds.y >= 0 && bounds.y + bounds.height <= 360, 'period tabs are touch-friendly and immediately on-screen in mobile landscape');
    }
    const firstRowBounds = await page.locator('#menu-scores-board .scoreboard-entry').first().boundingBox();
    assert.ok(firstRowBounds.y >= 0 && firstRowBounds.y + firstRowBounds.height <= 360, 'the leading score is visible without scrolling past explanatory text');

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

    const elapsed = await page.evaluate(() => {
      let now = 100;
      let hidden = false;
      const nowDescriptor = Object.getOwnPropertyDescriptor(performance, 'now');
      const hiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
      Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      try {
        const clock = { _speedrunEligible: true, _speedrunElapsedMs: 0, _speedrunStartedAt: null, state: 'PLAYING' };
        const sync = () => Object.getPrototypeOf(window.game)._syncSpeedrunClock.call(clock);
        sync();
        now = 1300; clock.state = 'PAUSED'; sync();
        now = 8000; clock.state = 'PLAYING'; sync();
        now = 8400; clock.state = 'LEVEL_COMPLETE'; sync();
        now = 9000; hidden = true; clock.state = 'PLAYING'; sync();
        now = 10000; hidden = false; sync();
        now = 11025; clock.state = 'VICTORY'; sync();
        return clock._speedrunElapsedMs;
      } finally {
        if (nowDescriptor) Object.defineProperty(performance, 'now', nowDescriptor);
        else delete performance.now;
        if (hiddenDescriptor) Object.defineProperty(document, 'hidden', hiddenDescriptor);
        else delete document.hidden;
      }
    });
    assert.equal(elapsed, 2625, 'speedrun clock excludes pauses, background, and stage transitions');

    const runSubmissions = await page.evaluate(async () => {
      const submissions = [];
      window.PlayGamesServices.submitScore = async value => { submissions.push(['arcade', value]); return true; };
      window.PlayGamesServices.submitSpeedrunTime = async value => { submissions.push(['speedrun', value]); return true; };
      window.PlayGamesServices.submitSurvivalWave = async value => { submissions.push(['survival', value]); return true; };
      window.Highscores.isHighScore = async () => false;
      window.game._isCappedWebDemo = false;
      await window.game.startGame(2, 'arcade');
      const partialEligible = window.game._speedrunEligible;
      window.game.score = 222;
      window.game.victory();
      const partialSubmissions = submissions.splice(0);
      window.game._isCappedWebDemo = true;
      await window.game.startGame(0, 'arcade');
      const demoEligible = window.game._speedrunEligible;
      window.game._isCappedWebDemo = false;
      await window.game.startGame(0, 'arcade');
      const fullEligible = window.game._speedrunEligible;
      window.game._speedrunElapsedMs = 12345;
      window.game._speedrunStartedAt = null;
      window.game.score = 1234;
      window.game.victory();
      await window.game.startGame(0, 'survival');
      window.game.survivalWave = 7;
      window.game.lives = 1;
      window.game.player.health = 0;
      window.game.player.isDying = false;
      window.game._handlePlayerDeath();
      return { submissions, partialEligible, partialSubmissions, demoEligible, fullEligible };
    });
    assert.equal(runSubmissions.partialEligible, false);
    assert.deepEqual(runSubmissions.partialSubmissions, [['arcade', 222]]);
    assert.equal(runSubmissions.demoEligible, false);
    assert.equal(runSubmissions.fullEligible, true);
    assert.deepEqual(runSubmissions.submissions, [
      ['arcade', 1234], ['speedrun', 12345], ['survival', 7],
    ]);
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
