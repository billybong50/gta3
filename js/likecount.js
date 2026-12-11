// likecount.js
// Like/Dislike feature for a game page (Poki-style action bar), backed by
// its own Firebase Realtime Database (project "ubg88-like", separate from
// the play-count project) over plain REST -- no SDK, no login screen.
//
// Deliberately simpler than playcount.js's auth: signs in anonymously
// once and just re-signs-up (a brand new anonymous identity) whenever the
// token is missing/expired, instead of refreshing it via
// securetoken.googleapis.com. That trades "the same anonymous identity
// forever" for "one less network call and no refresh-token bookkeeping" --
// a fine trade for a lightweight vote counter that's already rate-limited
// by a cooldown (below), not by a permanent per-device identity.
//
// Data model (see the "likeCounts / dislikeCounts / votes / lastVoteChange"
// rules handed to the user alongside this file):
//   likeCounts/<key>             -- number, public read, ONLY movable by
//                                    exactly +-1 in lockstep with a vote
//                                    transition (enforced server-side).
//   dislikeCounts/<key>          -- same, for dislikes.
//   votes/<uid>/<key>            -- "like" | "dislike" | (absent = no
//                                    vote). Private (own uid only). Can be
//                                    deleted (clicking the already-active
//                                    button un-votes) -- switching or
//                                    un-voting is instant, no cooldown (see
//                                    2026-08-26 note below).
//
// 2026-08-26: this used to also gate every vote change behind a 15-minute
// server-enforced cooldown (a "lastVoteChange/<uid>/<key>" timestamp node),
// but that blocked the toggle UX itself -- clicking an already-active
// button to un-vote, or the other button to switch, is *also* a "vote
// change" and got rejected by the same cooldown meant for spam. Removed
// entirely: the per-uid identity (persisted in localStorage, see below)
// combined with the likeCounts/dislikeCounts server-side validation
// (counts can only move +-1 in lockstep with an actual vote transition,
// checked in the Realtime Database rules) is the real protection --
// spamming still costs a full round trip per toggle and never lets the
// count drift out of sync with real vote state, cooldown or not. Only a
// short client-side "one request in flight at a time" guard remains,
// purely to stop a literal double-click from firing two overlapping
// requests -- not an anti-spam measure.
(function() {
    // This file is included from <head>, so the action-bar buttons in
    // <body> don't exist yet at parse time -- wait for DOMContentLoaded.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    function init() {
        var DB_URL = window.FIREBASE_LIKE_DB_URL;
        var API_KEY = window.FIREBASE_LIKE_API_KEY;

        var likeBtn = document.getElementById('btnLike');
        var dislikeBtn = document.getElementById('btnDislike');
        var likeCountEl = document.getElementById('likeCount');
        var dislikeCountEl = document.getElementById('dislikeCount');

        if (!likeBtn || !dislikeBtn || !DB_URL) return; // page has no like bar, or Firebase isn't configured yet

        var requestInFlight = false; // blocks a double-click from firing two overlapping writes

        function currentGameKey() {
            var m = window.location.pathname.match(/\/game\/([^\/]+)\.html$/i);
            return m ? m[1].toLowerCase() : null;
        }
        var gameKey = currentGameKey();
        if (!gameKey) return;

        function formatCompact(n) {
            n = Number(n) || 0;
            if (n < 1000) return String(n);
            function round1(v) {
                var s = v.toFixed(1);
                if (s.endsWith('.0')) s = s.slice(0, -2);
                return s;
            }
            if (n < 1000000) return round1(n / 1000) + 'k';
            return round1(n / 1000000) + 'M';
        }

        // ---- Anonymous auth (REST), no refresh -- see file header ----
        var AUTH_STORAGE_KEY = 'ubg88_like_anon_auth';

        function loadStoredAuth() {
            try {
                return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || 'null');
            } catch (e) {
                return null;
            }
        }

        function saveAuth(auth) {
            // Same asymmetry as playcount.js had: the read above is wrapped,
            // this write was not, so in a private window the sign-up went
            // through and then threw here instead of recording the like.
            try {
                localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
            } catch (e) {}
        }

        function signUpAnonymously() {
            return fetch('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + API_KEY, {
                method: 'POST',
                body: JSON.stringify({ returnSecureToken: true })
            }).then(function(r) { return r.json(); }).then(function(data) {
                var auth = {
                    idToken: data.idToken,
                    uid: data.localId,
                    expiresAt: Date.now() + (Number(data.expiresIn || 3600) * 1000)
                };
                saveAuth(auth);
                return auth;
            });
        }

        function getAuth() {
            if (!API_KEY) return Promise.resolve(null);
            var stored = loadStoredAuth();
            if (stored && stored.idToken && stored.expiresAt > Date.now() + 60000) {
                return Promise.resolve(stored);
            }
            // No refresh call -- just sign up fresh. A new anonymous UID
            // this rarely (only once per ~hour of continued use) is a
            // non-issue for a cooldown-limited vote counter.
            return signUpAnonymously();
        }

        // ---- Read-side: public counts + (once signed in) this device's vote ----
        var myVote = null; // 'like' | 'dislike' | null (null = hasn't voted, or un-voted)

        function refreshCounts() {
            fetch(DB_URL + '/likeCounts/' + gameKey + '.json')
                .then(function(r) { return r.json(); })
                .then(function(v) { likeCountEl.textContent = formatCompact(v || 0); })
                .catch(function() {});
            fetch(DB_URL + '/dislikeCounts/' + gameKey + '.json')
                .then(function(r) { return r.json(); })
                .then(function(v) { dislikeCountEl.textContent = formatCompact(v || 0); })
                .catch(function() {});
        }

        function updateButtonsUI() {
            likeBtn.classList.toggle('active', myVote === 'like');
            dislikeBtn.classList.toggle('active', myVote === 'dislike');
        }

        function loadMyVote(auth) {
            return fetch(DB_URL + '/votes/' + auth.uid + '/' + gameKey + '.json?auth=' + encodeURIComponent(auth.idToken))
                .then(function(r) { return r.json(); })
                .then(function(v) {
                    myVote = v || null;
                    updateButtonsUI();
                })
                .catch(function() {});
        }

        // ---- Write-side: cast / switch / remove a vote ----
        // Clicking the already-active button un-votes (target becomes
        // null); clicking the other button switches. Instant -- no
        // cooldown (see the file header for why that was removed).
        //
        // The "request in flight" lock is capped at LOCK_TIMEOUT_MS so a
        // slow/stalled connection can never leave the buttons stuck
        // unclickable for more than that -- it force-releases the lock
        // (letting the user try again) even if the original request is
        // still pending; that stale request's own result, whenever it
        // finally arrives, is applied normally and just no-ops on the
        // lock a second time.
        var LOCK_TIMEOUT_MS = 2000;

        function vote(clicked) {
            if (requestInFlight) return; // ignore a double-click mid-request

            var target = (myVote === clicked) ? null : clicked;
            var previousVote = myVote;
            myVote = target; // optimistic UI
            updateButtonsUI();
            requestInFlight = true;
            var unlockTimer = setTimeout(function() { requestInFlight = false; }, LOCK_TIMEOUT_MS);

            function unlock() {
                clearTimeout(unlockTimer);
                requestInFlight = false;
            }

            getAuth().then(function(auth) {
                if (!auth) { myVote = previousVote; updateButtonsUI(); unlock(); return; }

                var body = {};
                if (previousVote === 'like') body['likeCounts/' + gameKey] = { '.sv': { increment: -1 } };
                if (previousVote === 'dislike') body['dislikeCounts/' + gameKey] = { '.sv': { increment: -1 } };
                if (target === 'like') body['likeCounts/' + gameKey] = { '.sv': { increment: 1 } };
                if (target === 'dislike') body['dislikeCounts/' + gameKey] = { '.sv': { increment: 1 } };
                body['votes/' + auth.uid + '/' + gameKey] = target; // null deletes the node (un-vote)

                fetch(DB_URL + '/.json?auth=' + encodeURIComponent(auth.idToken), {
                    method: 'PATCH',
                    body: JSON.stringify(body)
                }).then(function(r) {
                    unlock();
                    if (!r.ok) {
                        console.warn('vote rejected:', r.status);
                        myVote = previousVote;
                        updateButtonsUI();
                        return;
                    }
                    refreshCounts();
                }).catch(function(err) {
                    unlock();
                    console.error('vote failed:', err);
                    myVote = previousVote;
                    updateButtonsUI();
                });
            });
        }

        likeBtn.addEventListener('click', function() { vote('like'); });
        dislikeBtn.addEventListener('click', function() { vote('dislike'); });

        refreshCounts();
        getAuth().then(function(auth) {
            if (auth) loadMyVote(auth);
        });
    }
})();
