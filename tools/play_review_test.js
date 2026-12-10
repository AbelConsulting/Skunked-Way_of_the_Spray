'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'playReview.js'), 'utf8');

function runtime({ platform = 'android', native = true, requestReview, openStore } = {}) {
    let now = 10000000000;
    const storage = new Map();
    const timers = [];
    const calls = { request: 0, launch: 0, store: 0 };
    const events = {};
    const button = {
        hidden: true,
        addEventListener(name, fn) { this[name] = fn; }
    };
    const menu = {
        hidden: false,
        classList: { contains: name => name === 'hidden' && menu.hidden },
        style: { display: '' }
    };
    const ctx = vm.createContext({
        console: { warn() {} },
        document: {
            readyState: 'complete', visibilityState: 'visible',
            getElementById: id => id === 'menu-rate-game-btn' ? button : id === 'start-menu-overlay' ? menu : null,
            addEventListener: (name, fn) => { events[name] = fn; }
        },
        localStorage: {
            getItem: key => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, value)
        },
        setTimeout: fn => timers.push(fn),
        Date: class extends Date { static now() { return now; } },
        alert() {},
        _startMenuVisible: true,
        game: { state: 'MENU' },
        Capacitor: {
            isNativePlatform: () => native,
            getPlatform: () => platform,
            Plugins: { PlayReview: {
                requestReview: async () => {
                    calls.request++;
                    if (requestReview) await requestReview();
                    const launched = ctx.PlayReview.canLaunch();
                    if (launched) calls.launch++;
                    return { launched };
                },
                openStore: () => { calls.store++; return openStore ? openStore() : Promise.resolve(); }
            } }
        }
    });
    ctx.window = ctx;
    vm.runInContext(source, ctx);
    return {
        ctx, calls, button, menu, storage, events,
        runTimers() { for (const fn of timers.splice(0)) fn(); },
        advance(ms) { now += ms; }
    };
}

test('prompts on the menu after three completed stages and respects the 90-day cooldown', async () => {
    const r = runtime();
    r.ctx.PlayReview.recordStage();
    r.ctx.PlayReview.recordStage();
    r.runTimers();
    assert.equal(r.calls.request, 0);
    r.ctx.PlayReview.recordStage();
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 1);
    assert.equal(r.calls.launch, 1);
    await new Promise(resolve => setImmediate(resolve));
    r.advance(90 * 24 * 60 * 60 * 1000 - 1);
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 1);
    r.advance(1);
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 2);
});

test('does not interrupt gameplay or a backgrounded app, and retries on a later menu visit', () => {
    const r = runtime();
    for (let i = 0; i < 3; i++) r.ctx.PlayReview.recordStage();
    r.ctx.game.state = 'PLAYING';
    r.runTimers();
    r.ctx.game.state = 'MENU';
    r.ctx.document.visibilityState = 'hidden';
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 0);
    r.ctx.document.visibilityState = 'visible';
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 1);
});

test('manual button opens the store and cancels a pending automatic prompt', () => {
    const r = runtime();
    for (let i = 0; i < 3; i++) r.ctx.PlayReview.recordStage();
    assert.equal(r.button.hidden, false);
    r.button.click();
    r.runTimers();
    assert.equal(r.calls.store, 1);
    assert.equal(r.calls.request, 0);
});

test('other platforms neither expose the button nor record progress or prompt', () => {
    for (const options of [{ native: false }, { platform: 'ios' }]) {
        const r = runtime(options);
        r.ctx.PlayReview.recordStage();
        r.ctx.PlayReview.scheduleRequest();
        r.runTimers();
        assert.equal(r.button.hidden, true);
        assert.equal(r.storage.size, 0);
        assert.equal(r.calls.request, 0);
    }
});

test('failed automatic requests retry after a day and manual failures notify the player', async () => {
    const r = runtime({
        requestReview: () => Promise.reject(new Error('unavailable')),
        openStore: () => Promise.reject(new Error('unavailable'))
    });
    let alerts = 0;
    r.ctx.alert = () => alerts++;
    for (let i = 0; i < 3; i++) r.ctx.PlayReview.recordStage();
    r.runTimers();
    await new Promise(resolve => setImmediate(resolve));
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 1);
    r.advance(24 * 60 * 60 * 1000);
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 2);
    r.button.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(alerts, 1);
});

test('does not prompt over a sub-menu and rechecks after returning to the hub', () => {
    const r = runtime();
    for (let i = 0; i < 3; i++) r.ctx.PlayReview.recordStage();
    r.menu.hidden = true;
    r.runTimers();
    assert.equal(r.calls.request, 0);
    r.menu.hidden = false;
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.launch, 1);
});

test('cancels a slow request if the player leaves the menu before Play is ready', async () => {
    let finish;
    const r = runtime({ requestReview: () => new Promise(resolve => { finish = resolve; }) });
    for (let i = 0; i < 3; i++) r.ctx.PlayReview.recordStage();
    r.runTimers();
    r.ctx.game.state = 'PLAYING';
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.calls.launch, 0);
    assert.equal(r.storage.has('skunkfu.review.lastAttempt'), false);
    r.ctx.game.state = 'MENU';
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.calls.launch, 1);
});

test('a successful manual store visit cancels pending requests and suppresses automatic prompts', async () => {
    let finish;
    const r = runtime({ requestReview: () => new Promise(resolve => { finish = resolve; }) });
    for (let i = 0; i < 3; i++) r.ctx.PlayReview.recordStage();
    r.runTimers();
    r.button.click();
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.calls.launch, 0);
    r.ctx.PlayReview.scheduleRequest();
    r.runTimers();
    assert.equal(r.calls.request, 1);
});

test('rechecks when the app returns to the foreground on the main menu', () => {
    const r = runtime();
    for (let i = 0; i < 3; i++) r.ctx.PlayReview.recordStage();
    r.ctx.document.visibilityState = 'hidden';
    r.runTimers();
    r.ctx.document.visibilityState = 'visible';
    r.events.visibilitychange();
    r.runTimers();
    assert.equal(r.calls.launch, 1);
});
