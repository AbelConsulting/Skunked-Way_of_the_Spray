'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildSync } = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const highscoresSource = buildSync({
    entryPoints: [path.join(ROOT, 'js', 'highscores.js')],
    bundle: true,
    write: false,
    format: 'iife',
}).outputFiles[0].text;

function runtime({ native = true, legacyPlugin = true } = {}) {
    const storage = new Map();
    const events = new Map();
    const documentEvents = new Map();
    const calls = [];
    const warnings = [];
    let playerId = 'player-one';
    let fail = false;
    const identity = async () => ({ isAuthenticated: true, playerId });
    const ctx = vm.createContext({
        console: { log() {}, warn(...args) { warnings.push(args); }, error() {} },
        localStorage: {
            getItem: key => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, value),
        },
        navigator: { onLine: true },
        document: {
            visibilityState: 'visible',
            addEventListener(name, fn) { documentEvents.set(name, fn); },
        },
        addEventListener(name, fn) { events.set(name, fn); },
        dispatchEvent() {},
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
        setTimeout() {},
    });
    ctx.window = ctx;
    if (native && legacyPlugin) {
        ctx.Capacitor = { Plugins: { PlayGamesServices: {
            signIn: identity,
            isAuthenticated: identity,
            async unlockAchievement(params) {
                calls.push({ playerId, ...params });
                if (fail) throw new Error('Play Games unavailable');
                return { unlocked: true };
            },
        } } };
    } else if (native) {
        ctx.Capacitor = {
            nativePromise(pluginName, methodName, options) {
                assert.equal(pluginName, 'PlayGamesServices');
                if (methodName === 'signIn' || methodName === 'isAuthenticated') return identity();
                if (methodName === 'unlockAchievement') {
                    calls.push({ playerId, ...options });
                    if (fail) return Promise.reject(new Error('Play Games unavailable'));
                    return Promise.resolve({ unlocked: true });
                }
                return Promise.resolve({});
            },
        };
    }
    vm.runInContext(highscoresSource, ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'playGames.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'achievements.js'), 'utf8'), ctx);
    return {
        ctx, calls, storage, warnings,
        fail(value) { fail = value; },
        player(value) { playerId = value; },
        async online() { await events.get('online')(); },
        async resume() {
            documentEvents.get('visibilitychange')();
            await new Promise(resolve => setImmediate(resolve));
        },
    };
}

test('a gameplay achievement is stored locally and sent to its Google Play ID', async () => {
    const r = runtime();
    r.ctx.Highscores.checkAchievements({ enemiesDefeated: 1 });
    await r.ctx.PlayGamesServices.syncAchievements();
    assert.equal(JSON.parse(r.storage.get('skunkfu_achievements_v1')).first_kill.unlocked, true);
    assert.deepEqual(r.calls, [{ playerId: 'player-one', achievementId: 'CgkI5NbknI4GEAIQAg' }]);
});

test('native bridge works when the custom plugin has no legacy JS proxy', async () => {
    const r = runtime({ legacyPlugin: false });
    assert.equal(r.ctx.PlayGamesServices.isAvailable(), true);
    await r.ctx.PlayGamesServices.signIn();
    r.ctx.Highscores.checkAchievements({ enemiesDefeated: 1 });
    await r.ctx.PlayGamesServices.syncAchievements();
    assert.deepEqual(r.calls, [{ playerId: 'player-one', achievementId: 'CgkI5NbknI4GEAIQAg' }]);
});

test('failed unlocks retry on reconnect and resume without repeating confirmed unlocks', async () => {
    const r = runtime();
    await r.ctx.PlayGamesServices.signIn();
    r.fail(true);
    r.ctx.Highscores.checkAchievements({ enemiesDefeated: 1 });
    await r.ctx.PlayGamesServices.syncAchievements();
    assert.ok(r.warnings.some(args => args[0].includes('unlockAchievement failed')));
    const failedCalls = r.calls.length;
    r.fail(false);
    await r.online();
    assert.equal(r.calls.length, failedCalls + 1);
    await r.resume();
    assert.equal(r.calls.length, failedCalls + 1);

    r.fail(true);
    r.ctx.Highscores.checkAchievements({ enemiesDefeated: 50 });
    await r.ctx.PlayGamesServices.syncAchievements();
    const beforeResume = r.calls.length;
    r.fail(false);
    await r.resume();
    assert.equal(r.calls.length, beforeResume + 1);
    assert.equal(r.calls.at(-1).achievementId, 'CgkI5NbknI4GEAIQAw');
});

test('sign-in restores existing local unlocks and syncs again for a different account', async () => {
    const r = runtime();
    r.storage.set('skunkfu_achievements_v1', JSON.stringify({ first_kill: { unlocked: true } }));
    r.storage.set('achievements', JSON.stringify(['enemy_slayer']));
    await r.ctx.PlayGamesServices.signIn();
    assert.deepEqual(r.calls.map(call => call.achievementId), ['CgkI5NbknI4GEAIQAg', 'CgkI5NbknI4GEAIQAw']);
    await r.ctx.PlayGamesServices.signIn();
    assert.equal(r.calls.length, 2);
    r.player('player-two');
    await r.ctx.PlayGamesServices.signIn();
    assert.equal(r.calls.length, 4);
    assert.ok(r.calls.slice(2).every(call => call.playerId === 'player-two'));
});

test('legacy achievement manager mirrors new unlocks and persists them for later sync', async () => {
    const r = runtime();
    vm.runInContext(`
        const achievements = new Achievements();
        achievements.showNextNotification = () => {};
        achievements.register('first_kill', 'First Blood', 'Defeat an enemy');
        achievements.unlock('first_kill');
    `, r.ctx);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(JSON.parse(r.storage.get('achievements')), ['first_kill']);
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0].achievementId, 'CgkI5NbknI4GEAIQAg');
    await r.ctx.PlayGamesServices.syncAchievements();
    assert.equal(r.calls.length, 1);
});

test('web unlocks remain local without requiring the native plugin', async () => {
    const r = runtime({ native: false });
    r.ctx.Highscores.checkAchievements({ enemiesDefeated: 1 });
    await r.online();
    await r.resume();
    assert.equal(await r.ctx.PlayGamesServices.unlockAchievement('first_kill'), false);
    assert.equal(r.ctx.Highscores.loadAchievements().first_kill.unlocked, true);
    assert.equal(r.calls.length, 0);
});
