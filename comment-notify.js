// comment-notify.js
// A toast (mid-right of the screen) when someone REPLIES to your comment.
// Stays until dismissed / clicked. Likes are ignored -- replies only.
//
// Loaded on EVERY page (game / homepage / category). On any page it opens a
// live listener on every game you've commented in (from userComments/<uid>),
// so:
//   - replies that arrived while you were away show up on the first load
//     (the listener's first fire diffs against a localStorage snapshot)
//   - replies that arrive while the page is open pop instantly -- including
//     on the homepage
//
// Reply targeting: a reply has parentId = ROOT id + replyTo / replyToUid =
// the exact comment answered. Notifications go to replyToUid (else the root
// author): P3 replying to P2 pings P2, not the thread owner.
//
// Pure client-side: reads your own userComments/ index + public comments/.
// No writes, no rules changes.

import { sleepWhenIdle } from "./firebase-sleep.js?v=z1";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-auth.js";
import {
    getDatabase, ref, get, onValue, query, orderByKey, startAt, startAfter
} from "https://www.gstatic.com/firebasejs/10.7.0/firebase-database.js";

const firebaseConfig = {
    apiKey: "AIzaSyAYvY8f0EsbWSljwZL1QkVDc2ALa9y875o",
    authDomain: "ubg88-comment.firebaseapp.com",
    databaseURL: "https://ubg88-comment-default-rtdb.firebaseio.com",
    projectId: "ubg88-comment",
    storageBucket: "ubg88-comment.firebasestorage.app",
    messagingSenderId: "204152945091",
    appId: "1:204152945091:web:d4de9212a72060276b2576"
};

// MUST share the app name with firebase-comment.js -> same anon uid.
const APP_NAME = "comment-app";
const app = getApps().find((a) => a.name === APP_NAME) || initializeApp(firebaseConfig, APP_NAME);
const auth = getAuth(app);
const database = getDatabase(app);
sleepWhenIdle(database);   // close the socket while the tab is unused (cost, 2026-11-06)

const BASE = "https://unblockedgames88.gitlab.io";
const SEEN_KEY = "ubg88_cmt_notif_seen_v2";
const MAX_TOASTS = 6;
const MAX_WATCHED_GAMES = 20; // cap live listeners so the homepage stays light

const DEBUG = /[?&]notifydebug=1/.test(location.search);
const log = (...a) => { if (DEBUG) console.log("[notify]", ...a); };

function currentGameId() {
    if (/^\/vote(\/|\/index\.html)?$/i.test(location.pathname || "")) return "vote-next-games";
    const m = (location.pathname || "").match(/\/game\/([^\/]+)\.html$/i);
    return m ? m[1].toLowerCase() : null;
}
const GAME_ID = currentGameId();

// ---- persistent snapshot -------------------------------------------------
let SEEN;
try { SEEN = JSON.parse(localStorage.getItem(SEEN_KEY) || "null"); } catch (e) { SEEN = null; }
const FIRST_EVER = !SEEN || typeof SEEN !== "object" || !Array.isArray(SEEN.replies);
if (FIRST_EVER) SEEN = { replies: [] };
function saveSeen() {
    // keep the seen-reply list from growing without bound
    if (SEEN.replies.length > 400) SEEN.replies = SEEN.replies.slice(-300);
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(SEEN)); } catch (e) {}
}

// toasted this session -> never toast the same reply twice
const TOASTED = new Set();
SEEN.replies.forEach((k) => TOASTED.add("reply:" + k));

let myUid = null;


// A first visit that opens two tabs at once (or a game page + the vote page)
// used to mint one anonymous user per tab: the last one saved to IndexedDB took
// over the other tab, whose modules kept the old uid, so every uid-scoped
// read/write there was a deny and posting a comment failed (reproduced
// 2026-10-28). Now one tab at a time creates the user, and a tab that had to
// wait for another picks up the user that tab just saved instead of minting one.
function anonSignInAcrossTabs() {
    const make = (waited) => auth.currentUser ? auth.currentUser
        : (waited ? otherTabUser(2500) : Promise.resolve(null))
            .then((u) => u || signInAnonymously(auth).then((r) => r.user));
    if (!navigator.locks) return make(false);
    const t0 = Date.now();
    return navigator.locks.request("ubg88-anon-signin", () => make(Date.now() - t0 > 30));
}

function otherTabUser(ms) {
    return new Promise((resolve) => {
        let timer = null;
        let off = null;
        const done = (u) => { clearTimeout(timer); if (off) off(); resolve(u); };
        timer = setTimeout(() => done(auth.currentUser), ms);
        off = onAuthStateChanged(auth, (u) => { if (u) done(u); });
    });
}

// ONE anonymous sign-in per page, shared with firebase-comment.js and
// live-players.js through window.__ubg88AnonSignIn -- parallel
// signInAnonymously calls used to mint a second anonymous user on a first
// visit (see the note in firebase-comment.js).
function signInOnce() {
    if (!window.__ubg88AnonSignIn) {
        window.__ubg88AnonSignIn = auth.authStateReady()
            .then(() => auth.currentUser || anonSignInAcrossTabs())
            // A school network that blocks Google's token refresh but not the
            // database: the persisted user's token has expired, so every
            // uid-scoped read/write below would be a deny (2026-10-27: ~160K
            // denies/day on school days only). getIdToken() returns the cached
            // token while valid and refreshes it otherwise -- if that fails, skip
            // the signed-in features for this visit instead of hitting the rules.
            .then((user) => user.getIdToken().then(() => user))
            .catch((err) => { window.__ubg88AnonSignIn = null; throw err; });
    }
    return window.__ubg88AnonSignIn;
}

// Only someone who has posted on this device can be replied to, so on the
// list pages (homepage, categories) skip everything -- no sign-in, no
// websocket, no userComments read -- for everyone else. That read used to run
// for every visitor of every page and was a deny for each one on a network
// that blocks the token refresh. Game pages and /vote/ load the comment app
// anyway. Same gate as Funny School.
function hasEverPosted() {
    try { return !!localStorage.getItem("ubg88_comment_namekey"); } catch (e) { return false; }
}

if (GAME_ID || hasEverPosted()) {
    signInOnce()
        .then((user) => { myUid = user.uid; log("uid", myUid); start(); })
        .catch((err) => console.warn("[notify] sign-in failed:", err));
}

// my own comment ids per game (userComments index): a reply without
// replyToUid is for me when its root is one of these
const MINE = {};

function start() {
    get(ref(database, `userComments/${myUid}`)).then((snap) => {
        const idx = snap.val() || {};
        Object.keys(idx).forEach((g) => { MINE[g] = new Set(Object.keys(idx[g] || {})); });
        const games = new Set(Object.keys(idx));
        // This page's own game is only watched once firebase-comment.js has
        // loaded its comments (see below) -- watching it unconditionally
        // downloaded the full comment tree on every game-page view, which is
        // exactly the download that lazy loading is there to avoid.
        if (GAME_ID && window.__ubg88CommentsActive) games.add(GAME_ID);
        const list = Array.from(games).slice(0, MAX_WATCHED_GAMES);
        log("watching games:", list);
        list.forEach(watchGame);
    }).catch((err) => console.warn("[notify] index read failed:", err));
}

// The comment section of this page just loaded (firebase-comment.js lazy
// start): now watch it too, so a reply to a comment posted in this visit
// still pops a toast.
window.addEventListener("ubg88-comments-active", () => {
    if (GAME_ID && myUid) watchGame(GAME_ID);
});

// ---- live listener on one game (works from any page) ------------------
// Only nodes NEWER than what this device already scanned are downloaded
// (SEEN.cursor[game] = newest key scanned; push keys are chronological),
// not the whole comment tree of every game you commented in -- that was
// a full download per game on every page view (2026-10-25). With no cursor
// yet, start at my oldest comment there: a reply is always newer than it.
const WATCHED = new Set();
// The 8-char time prefix of a push key for "a minute ago" (slack for clock
// skew): every comment pushed after it sorts above it.
function pushKeyNow() {
    const CH = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
    let t = Date.now() - 60000, s = "";
    for (let i = 0; i < 8; i++) { s = CH.charAt(t % 64) + s; t = Math.floor(t / 64); }
    return s;
}
function watchGame(gameId) {
    if (WATCHED.has(gameId)) return;
    WATCHED.add(gameId);
    if (!SEEN.cursor || typeof SEEN.cursor !== "object") SEEN.cursor = {};
    const cursor = SEEN.cursor[gameId];
    const mine = Array.from(MINE[gameId] || []).sort();
    let q;
    if (cursor) q = query(ref(database, `comments/${gameId}`), orderByKey(), startAfter(cursor));
    else if (mine.length) q = query(ref(database, `comments/${gameId}`), orderByKey(), startAt(mine[0]));
    else q = query(ref(database, `comments/${gameId}`), orderByKey(), startAfter(pushKeyNow()));
    let first = true;
    onValue(q, (snap) => {
        const tree = snap.val() || {};
        const keys = Object.keys(tree).sort();
        if (keys.length && (!SEEN.cursor[gameId] || keys[keys.length - 1] > SEEN.cursor[gameId])) {
            SEEN.cursor[gameId] = keys[keys.length - 1];
        }
        // first fire = current state. Silent only if this device has no
        // baseline at all; otherwise anything not yet in SEEN is a reply
        // that landed since last visit and worth a toast.
        const events = scanTree(gameId, tree, first ? FIRST_EVER : false);
        first = false;
        saveSeen();
        if (events.length) { log("events @" + gameId + ":", events); showToasts(events); }
    });
}

// ---- core: find replies aimed at me in one game's tree ----------------
function scanTree(gameId, tree, firstRun) {
    const events = [];
    let repliesToMe = 0;
    Object.keys(tree).forEach((id) => {
        const node = tree[id];
        // held back by the filter: no toast (it may come later, once approved)
        if (!node || !node.parentId || node.hidden) return;

        const root = tree[node.parentId];
        const notifyUid = node.replyToUid || (root && root.userId)
            || (MINE[gameId] && MINE[gameId].has(node.parentId) ? myUid : null);
        if (notifyUid !== myUid || !node.userId || node.userId === myUid) return;

        repliesToMe++;
        const rkey = gameId + "/" + id;
        if (!firstRun && !TOASTED.has("reply:" + rkey)) {
            TOASTED.add("reply:" + rkey);
            events.push({
                name: node.name || "Someone",
                game: gameId,
                cid: id,                     // scroll to the reply itself
                url: gameId === "vote-next-games" ? `${BASE}/vote/` : `${BASE}/game/${gameId}.html`
            });
        }
        if (SEEN.replies.indexOf(rkey) === -1) SEEN.replies.push(rkey);
    });
    if (DEBUG) log(`scan ${gameId}: replies-aimed-at-me=${repliesToMe}, firstRun=${firstRun} -> ${events.length} event(s)`);
    return events;
}

// ---- toast UI ----------------------------------------------------------
function ensureStack() {
    let c = document.getElementById("cmt-notif-stack");
    if (!c) {
        c = document.createElement("div");
        c.id = "cmt-notif-stack";
        c.className = "cmt-notif-stack";
        (document.body || document.documentElement).appendChild(c);
    }
    return c;
}
function esc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function showToasts(events) {
    const stack = ensureStack();
    const shown = events.slice(0, MAX_TOASTS);
    const extra = events.length - shown.length;

    shown.forEach((ev, i) => setTimeout(() => spawn(ev), i * 300));
    if (extra > 0) setTimeout(() => spawn({ more: extra }), shown.length * 300);

    // Toasts stay until the user dismisses (× or click-through) -- no timeout.
    function spawn(ev) {
        const el = document.createElement("div");
        el.className = "cmt-notif";
        const msg = ev.more
            ? `🔔 and ${ev.more} more repl${ev.more > 1 ? "ies" : "y"}`
            : `<strong>${esc(ev.name)}</strong> replied to your comment`;
        el.innerHTML = `
            <span class="cmt-notif-icon">💬</span>
            <span class="cmt-notif-msg">${msg}</span>
            <button class="cmt-notif-close" aria-label="Dismiss">&times;</button>`;
        if (ev.url) {
            el.classList.add("is-link");
            el.addEventListener("click", (e) => {
                if (e.target.closest(".cmt-notif-close")) return;
                // hand the scroll target to firebase-comment.js via sessionStorage
                // so the URL stays clean
                if (ev.game && ev.cid) {
                    try { sessionStorage.setItem("ubg88_cmt_scroll", ev.game + "|" + ev.cid); } catch (e2) {}
                }
                const samePage = location.pathname === new URL(ev.url).pathname;
                log("toast click -> stored", ev.game + "|" + ev.cid, "samePage:", samePage);
                dismiss(el); // the toast goes away once you've acted on it
                if (samePage) {
                    window.dispatchEvent(new Event("ubg88-cmt-scroll"));
                } else {
                    // Open in a NEW tab instead of navigating this one away.
                    // With 2+ toasts stacked, navigating the current tab used
                    // to wipe out every other still-unread notification along
                    // with it -- this tab (and its remaining toasts) now stays
                    // put so you can come back and click the rest.
                    const dest = DEBUG ? ev.url + "?notifydebug=1" : ev.url;
                    // sessionStorage isn't shared with the new tab, so hand
                    // the scroll target via the URL too (firebase-comment.js
                    // also checks ?cmtScroll=<id> as a fallback).
                    const destUrl = new URL(dest);
                    if (ev.cid) destUrl.searchParams.set("cmtScroll", ev.cid);
                    window.open(destUrl.href, "_blank", "noopener,noreferrer");
                }
            });
        }
        el.querySelector(".cmt-notif-close").addEventListener("click", (e) => { e.stopPropagation(); dismiss(el); });
        stack.appendChild(el);
        requestAnimationFrame(() => el.classList.add("is-in"));
    }
    function dismiss(el) {
        if (el._closing) return;
        el._closing = true;
        el.style.maxHeight = el.offsetHeight + "px"; // lock current height so it can animate to 0
        requestAnimationFrame(() => {
            el.classList.remove("is-in");
            el.classList.add("is-out");
            el.style.maxHeight = "";
        });
        setTimeout(() => el.remove(), 440);
    }
}
