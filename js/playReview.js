(function () {
    'use strict';

    const progressKey = 'skunkfu.review.completedStages';
    const lastAttemptKey = 'skunkfu.review.lastAttempt';
    const lastFailureKey = 'skunkfu.review.lastFailure';
    const cooldownMs = 90 * 24 * 60 * 60 * 1000;
    const failureCooldownMs = 24 * 60 * 60 * 1000;
    let requestInFlight = false;
    let scheduleId = 0;
    let activeScheduleId = 0;

    function plugin() {
        const cap = window.Capacitor;
        if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()
            || typeof cap.getPlatform !== 'function' || cap.getPlatform() !== 'android') return null;
        return cap.Plugins && cap.Plugins.PlayReview;
    }

    function recordStage() {
        if (!plugin()) return;
        try {
            const completed = Number(localStorage.getItem(progressKey)) || 0;
            localStorage.setItem(progressKey, String(Math.min(3, completed + 1)));
        } catch (error) {
            console.warn('[PlayReview] Could not save stage progress', error);
        }
    }

    function isMenuReady() {
        const menu = document.getElementById('start-menu-overlay');
        return document.visibilityState === 'visible' && window._startMenuVisible
            && menu && !menu.classList.contains('hidden')
            && menu.style.display !== 'none'
            && (!window.game || window.game.state === 'MENU');
    }

    // Called by the native bridge immediately before launching the Play dialog.
    function canLaunch() {
        return requestInFlight && activeScheduleId === scheduleId && !!isMenuReady();
    }

    async function maybeRequest(scheduled) {
        const review = plugin();
        if (!review || requestInFlight) return;
        try {
            const completed = Number(localStorage.getItem(progressKey)) || 0;
            const lastAttempt = Number(localStorage.getItem(lastAttemptKey)) || 0;
            const lastFailure = Number(localStorage.getItem(lastFailureKey)) || 0;
            if (completed < 3 || (lastAttempt && Date.now() - lastAttempt < cooldownMs)
                || (lastFailure && Date.now() - lastFailure < failureCooldownMs)) return;
            requestInFlight = true;
            activeScheduleId = scheduled;
            const result = await review.requestReview();
            if (result.launched) localStorage.setItem(lastAttemptKey, String(Date.now()));
        } catch (error) {
            console.warn('[PlayReview] Could not request a review', error);
            try {
                localStorage.setItem(lastFailureKey, String(Date.now()));
            } catch (storageError) {
                console.warn('[PlayReview] Could not save review failure', storageError);
            }
        } finally {
            requestInFlight = false;
        }
    }

    function scheduleRequest() {
        if (!plugin()) return;
        const scheduled = ++scheduleId;
        setTimeout(() => {
            if (scheduled === scheduleId && isMenuReady()) {
                maybeRequest(scheduled);
            }
        }, 2000);
    }

    function init() {
        const button = document.getElementById('menu-rate-game-btn');
        const review = plugin();
        const cap = window.Capacitor;
        if (!review && cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()
            && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android') {
            console.warn('[PlayReview] Native review plugin is unavailable');
        }
        if (button && review) {
            button.hidden = false;
            button.addEventListener('click', () => {
                scheduleId++;
                review.openStore().then(() => {
                    try {
                        localStorage.setItem(lastAttemptKey, String(Date.now()));
                    } catch (error) {
                        console.warn('[PlayReview] Could not save store visit', error);
                    }
                }).catch(error => {
                    console.warn('[PlayReview] Could not open Google Play', error);
                    window.alert('Unable to open Google Play. Please try again later.');
                });
            });
        }
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && isMenuReady()) scheduleRequest();
        });
        scheduleRequest();
    }

    window.PlayReview = { recordStage, scheduleRequest, canLaunch };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
}());
