// playcount.js
// Reads/writes per-game play counts in Firebase Realtime Database, over
// its plain REST API (no SDK). Writes are authenticated with an anonymous
// Firebase Auth UID (also via REST).
//
// Two jobs:
//   1) On a /game/<key>.html page, count a play — every real re-visit still
//      counts (same day, next day, whenever), but a device is rate-limited
//      to at most 1 counted play per game per PLAY_COOLDOWN_MS, so
//      refresh-spam/scripted loops can't inflate a game's count. Enforced
//      server-side via Realtime Database Rules (a "lastPlayed/<uid>/<key>"
//      timestamp + a matching ".write" condition on "playCounts"), not
//      just client-side — see firebase-play-count-plan memory for the
//      full Rules JSON and why each clause is there (patched after real
//      vulnerabilities were found in an earlier draft of this pattern).
//   2) Fill every "[data-playcount]" badge on the page (grids of game
//      cards) with that game's play count, formatted like "1.2k Plays".
(function() {
    var DB_URL = window.FIREBASE_DB_URL;
    var API_KEY = window.FIREBASE_WEB_API_KEY;

    function formatPlayCount(n) {
        n = Number(n) || 0;
        if (n < 1000) return n + " Plays";

        function round1(v) {
            var s = v.toFixed(1);
            if (s.endsWith(".0")) s = s.slice(0, -2);
            return s;
        }

        if (n < 1000000) return round1(n / 1000) + "k Plays";
        return round1(n / 1000000) + "M Plays";
    }
    window.formatPlayCount = formatPlayCount;

    // 2026-11-28: one shared promise for the { gameKey: count } table, so
    // loadallgames.js (Popular Games row) and settings.js (5-min suggestions)
    // reuse this script's cached copy instead of each downloading /playCounts
    // again. Resolves to null if the table is unavailable.
    var _countsReadyResolve;
    window.ubg88PlayCountsReady = new Promise(function(res) { _countsReadyResolve = res; });

    if (!DB_URL) {
        _countsReadyResolve(null);
        // Not configured yet — leave badges with their fallback text.
        return;
    }

    // ---- Anonymous auth (REST), so writes can carry a stable device UID ----
    var AUTH_STORAGE_KEY = "ubg88_anon_auth";

    function loadStoredAuth() {
        try {
            return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || "null");
        } catch (e) {
            return null;
        }
    }

    function saveAuth(auth) {
        // 2026-09-23: loadStoredAuth() above was wrapped but this was not, so
        // in a private window the pair failed asymmetrically -- the read
        // returned null, signUpAnonymously() ran, and then the write threw a
        // SecurityError out of the promise chain, so the play was never
        // recorded. Failing to persist the UID is fine (the next load just
        // signs up again); throwing is not.
        try {
            localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
        } catch (e) {}
    }

    function signUpAnonymously() {
        return fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + API_KEY, {
            method: "POST",
            body: JSON.stringify({ returnSecureToken: true })
        }).then(function(r) { return r.json(); }).then(function(data) {
            var auth = {
                idToken: data.idToken,
                refreshToken: data.refreshToken,
                uid: data.localId,
                expiresAt: Date.now() + (Number(data.expiresIn || 3600) * 1000)
            };
            saveAuth(auth);
            return auth;
        });
    }

    function refreshAuth(stored) {
        return fetch("https://securetoken.googleapis.com/v1/token?key=" + API_KEY, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(stored.refreshToken)
        }).then(function(r) { return r.json(); }).then(function(data) {
            if (!data.id_token) return signUpAnonymously(); // refresh token invalid — start over
            var auth = {
                idToken: data.id_token,
                refreshToken: data.refresh_token,
                uid: data.user_id,
                expiresAt: Date.now() + (Number(data.expires_in || 3600) * 1000)
            };
            saveAuth(auth);
            return auth;
        }).catch(function() {
            return signUpAnonymously();
        });
    }

    function getAuth() {
        if (!API_KEY) return Promise.resolve(null);
        var stored = loadStoredAuth();
        if (stored && stored.idToken && stored.expiresAt > Date.now() + 60000) {
            return Promise.resolve(stored);
        }
        if (stored && stored.refreshToken) {
            return refreshAuth(stored);
        }
        return signUpAnonymously();
    }

    // ---- 1) Count a play every time this game page loads ----
    function currentGameKey() {
        var m = window.location.pathname.match(/\/game\/([^\/]+)\.html$/i);
        return m ? m[1].toLowerCase() : null;
    }

    // Client-side mirror of the rules' 15 s cooldown (16 s, for clock skew
    // between this device and the server). A reload inside the window used
    // to send the PATCH anyway: the rules refused it (by design, the count is
    // unchanged) but every such refusal showed as a red "401 (Unauthorized)"
    // in the console and was a wasted request. Only an ACCEPTED write
    // stamps the time, so a refused or failed one never blocks a real play.
    var CLIENT_COOLDOWN_MS = 16000;
    var LASTPLAY_PREFIX = "ubg88_lastplay_";

    function recentlyCounted(key) {
        try {
            return Date.now() - Number(localStorage.getItem(LASTPLAY_PREFIX + key) || 0) < CLIENT_COOLDOWN_MS;
        } catch (e) {
            return false;
        }
    }

    function markCounted(key) {
        try { localStorage.setItem(LASTPLAY_PREFIX + key, String(Date.now())); } catch (e) {}
    }

    function recordPlay(key) {
        if (recentlyCounted(key)) return;
        getAuth().then(function(auth) {
            if (!auth) return; // Anonymous auth not configured yet

            // One atomic multi-path write: bumps playCounts/<key> AND
            // stamps lastPlayed/<uid>/<key> with the server's own clock in
            // the same request. Rules require the write timestamp to equal
            // "now" exactly (can't be faked) and reject the whole update
            // if less than the cooldown has passed since the last one —
            // so a rejected request here just means "too soon", not a bug.
            var body = {};
            body["playCounts/" + key] = { ".sv": { "increment": 1 } };
            body["lastPlayed/" + auth.uid + "/" + key] = { ".sv": "timestamp" };

            // print=silent: server answers 204 instead of echoing the body back.
            fetch(DB_URL + "/.json?print=silent&auth=" + encodeURIComponent(auth.idToken), {
                method: "PATCH",
                body: JSON.stringify(body),
                // Survives the page navigating away right after the
                // request starts — needed for the click-tracking case
                // below, where the browser leaves this page immediately.
                keepalive: true
            }).then(function(r) {
                if (r.ok) { markCounted(key); bumpLocalCount(key); }
                if (!r.ok && r.status !== 401) {
                    console.warn("playcount record rejected:", r.status);
                }
            }).catch(function(err) {
                console.error("playcount record failed:", err);
            });
        });
    }

    // ---- 1b) Count a play on click, for games with no /game/<key>.html
    // page of their own (older catalog entries whose card links straight
    // to their raw embed folder, e.g. "/t1/tabletennisworldtour/" — we
    // don't control that folder's files, so it can't run this script on
    // load like a normal game page does). Any rendered card carrying
    // data-game-key gets this; skipped for /game/ links since that page's
    // own load-time recordPlay() already counts it — this avoids double
    // counting the same play twice.
    var GAME_PAGE_RE = /\/game\/[^\/]+\.html(?:[?#]|$)/i;

    document.addEventListener("click", function(e) {
        var a = e.target.closest("a[data-game-key]");
        if (!a) return;
        var key = a.getAttribute("data-game-key");
        if (!key) return;
        var href = a.getAttribute("href") || "";
        if (href.indexOf("unblockedgames88.gitlab.io") === -1) return; // not our own game (e.g. Discord, Request Game forms.gle link)
        if (GAME_PAGE_RE.test(href)) return; // that page counts it itself on load
        recordPlay(key);
    });

    var gameKey = currentGameKey();
    if (gameKey) recordPlay(gameKey);

    // ---- 2) Fill in play-count badges as game cards get rendered ----
    var latestCounts = null;

    // 2026-11-29: a play the server ACCEPTED is also added to the 24 h cached
    // table (no extra Firebase traffic), so it still shows after going back to
    // the home page -- it used to live only in that page's memory until the
    // cache expired. Other people's plays still arrive with the next 24 h fetch.
    function bumpLocalCount(key) {
        try {
            var c = JSON.parse(localStorage.getItem(COUNTS_KEY) || "null");
            if (c && c.data) {
                c.data[key] = (c.data[key] || 0) + 1;
                localStorage.setItem(COUNTS_KEY, JSON.stringify(c));
            }
        } catch (e) {}
        if (latestCounts) latestCounts[key] = (latestCounts[key] || 0) + 1;
        var els = document.querySelectorAll('[data-playcount="' + key + '"]');
        for (var i = 0; i < els.length; i++) els[i].removeAttribute("data-playcount-done");
        applyCounts();
    }

    function applyCounts() {
        if (!latestCounts) return;
        var nodes = document.querySelectorAll("[data-playcount]:not([data-playcount-done])");
        nodes.forEach(function(el) {
            var key = el.getAttribute("data-playcount");
            var val = latestCounts[key] || 0;
            el.innerHTML = formatPlayCount(val) + ' <i class="fa-solid fa-gamepad"></i>';
            el.setAttribute("data-playcount-done", "1");
        });
    }

    // Reading play counts is public — no auth needed.
    // 2026-11-28: the whole /playCounts table (~14 KB, not gzipped) used to be
    // downloaded on EVERY page view (home, categories, every game page) and
    // that was ~100% of this project's Realtime Database bill. Now one copy is
    // kept in localStorage for COUNTS_TTL_MS, so a visitor downloads it at most
    // once per 24 h; the badges are a little stale, which nobody notices.
    var COUNTS_KEY = "ubg88_playcounts_cache";
    var COUNTS_TTL_MS = 24 * 3600 * 1000; // 24 h (user 2026-11-28; was 6 h)

    function useCounts(data) {
        latestCounts = data || {};
        applyCounts();
        // Shared with new-badge.js (POPULAR badge = top games by these
        // counts), so it never has to download playCounts a second time.
        window.__ubg88PlayCounts = latestCounts;
        _countsReadyResolve(latestCounts);
        window.dispatchEvent(new Event("ubg88-playcounts"));
    }

    var cached = null;
    try { cached = JSON.parse(localStorage.getItem(COUNTS_KEY) || "null"); } catch (e) {}
    if (cached && cached.data && Date.now() - cached.t < COUNTS_TTL_MS) {
        useCounts(cached.data);
    } else {
        fetch(DB_URL + "/playCounts.json")
            .then(function(r) { return r.json(); })
            .then(function(data) {
                try { localStorage.setItem(COUNTS_KEY, JSON.stringify({ t: Date.now(), data: data || {} })); } catch (e) {}
                useCounts(data);
            })
            .catch(function(err) {
                console.error("playcount fetch failed:", err);
                if (cached && cached.data) useCounts(cached.data); // stale is better than "0 Plays"
                else _countsReadyResolve(null);
            });
    }

    // Game grids render async (fetch + jQuery .html()), so watch the DOM
    // and stamp counts onto badges as soon as they appear.
    //
    // This script is loaded from <head> without "defer", so it can run
    // before <body> exists yet — document.body would be null and
    // observer.observe() would throw, silently killing the observer (and
    // with it, any badge rendered after the initial playCounts fetch
    // resolves stays stuck at "0 Plays" forever). Wait for body if needed.
    function startObserving() {
        var observer = new MutationObserver(applyCounts);
        observer.observe(document.body, { childList: true, subtree: true });
    }

    if (document.body) {
        startObserving();
    } else {
        document.addEventListener("DOMContentLoaded", startObserving);
    }
})();
// update test firebase play count
