// live-players.js
// "LIVE N+" pill in the game page's .poki-actionbar: how many people have
// this game open right now, Poki-style.
//
// Presence pattern: every open tab writes live/<gameId>/<uid> = <server
// time> and registers onDisconnect().remove(), so the Firebase SERVER deletes
// the entry when the tab closes, the network drops or the device sleeps.
//
// 2026-10-17: that alone was not enough. Entries used to be a bare `true`,
// and every one whose onDisconnect never fired (a flaky school network, a
// phone put to sleep mid-reconnect, the 2026-09-29 deny storm) stayed
// forever: drive-mad showed "LIVE 45+" from 46 entries that did not change
// once in 3 minutes. Now each open tab refreshes its timestamp every
// HEARTBEAT_MS, only entries fresher than STALE_MS are counted, and any
// visitor deletes the ones older than PRUNE_MS (or legacy `true` ones) --
// the rules allow exactly that delete, nothing else -- so ghosts clean
// themselves up instead of piling up.
//
// Runs on the comment database's existing "comment-app" connection
// (firebase-comment.js), so it adds no extra websocket per visitor. Keyed by
// uid, not per tab, so one person can't inflate the count by opening tabs.
// Rules: see the "live" block in firebase-comment-rules.json.

import { sleepWhenIdle } from "./firebase-sleep.js?v=z1";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-auth.js";
import {
    getDatabase, ref, set, remove, onValue, get, onDisconnect, serverTimestamp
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
const app = getApps().find((a) => a.name === "comment-app")
    || initializeApp(firebaseConfig, "comment-app");
const auth = getAuth(app);
const database = getDatabase(app);
sleepWhenIdle(database);   // close the socket while the tab is unused (cost, 2026-11-06)

const m = (window.location.pathname || "").match(/\/game\/([^\/]+)\.html$/i);
const gameId = m ? m[1].toLowerCase() : null;

// Under 10 the exact count ("1" ... "9"); from 10 up, steps of 5:
// 10-14 -> "10+", 15-19 -> "15+" ... The viewer is always one of the
// players, so it never reads 0.
function tierLabel(n) {
    if (n < 10) return String(n);
    return (Math.floor(n / 5) * 5).toLocaleString("en-US") + "+";
}

function buildPill() {
    const bar = document.querySelector(".poki-actionbar");
    if (!bar || document.getElementById("livePlayers")) return null;
    const pill = document.createElement("div");
    pill.className = "poki-live";
    pill.id = "livePlayers";
    pill.title = "Players on this game right now";
    pill.innerHTML =
        '<span class="poki-live-icon"><i class="fa-solid fa-user-group"></i><span class="poki-live-dot"></span></span>' +
        '<span class="poki-live-text"><span class="poki-live-label">Live</span>' +
        '<span class="poki-live-count" id="livePlayersCount">1</span></span>';
    bar.appendChild(pill); // last, after the share button
    return pill;
}

// 2026-10-22 cost fix. The first version (Oct 17) re-stamped every 60 s from
// EVERY open tab, hidden ones included, and re-registered onDisconnect each
// time: Firebase allows went 0.5M -> 1.3M/day and downloads 0.5 -> 1.2 GB/day
// (each stamp is pushed to every viewer of that game: N tabs = N^2 messages),
// plus ~190K denies/day from long-lived tabs whose token refresh is blocked
// (see the write guard). Now: one stamp per 5 min and only while the tab is
// visible, onDisconnect once per connection, back-off on refusals. On-close
// removal is still instant via onDisconnect; the stamps only exist to catch
// the ghosts it misses, so minutes of slack are fine.
const HEARTBEAT_MS = 2 * 60 * 1000;  // an ACTIVE visible tab re-stamps itself this often (5 min -> 2 min, 2026-10-27)
const STALE_MS = 5 * 60 * 1000;      // not counted once older (two missed beats + slack; was 11 min)
const PRUNE_MS = 6 * 60 * 1000;      // deleted once older (rules allow from 5 min)
const REREAD_AFTER_MS = 2 * 60 * 1000; // back on the tab after this long -> read the count again

function start(uid) {
    const pill = buildPill();
    if (!pill) return;
    const countEl = document.getElementById("livePlayersCount");
    const gameRef = ref(database, `live/${gameId}`);
    const meRef = ref(database, `live/${gameId}/${uid}`);
    let connected = false;
    let serverOffset = 0;            // server clock - this device's clock
    const serverNow = () => Date.now() + serverOffset;

    onValue(ref(database, ".info/serverTimeOffset"), (snap) => { serverOffset = snap.val() || 0; });

    // Write guard. A denied write is rolled back locally, which fires the
    // live/<game> listener again WITHOUT our uid -- and an old version wrote
    // straight back from that listener: an unthrottled deny loop per tab
    // (9.2M denies/day on 2026-09-29). Typical cause: a school network that
    // blocks Google's token refresh but not the database, so after the 1 h
    // token lifetime the session can never pass `auth.uid === $uid`.
    //   - at most one announce per 15 s per tab, whatever triggers it
    //   - after a refusal, back off 1, 2, 4 ... 30 min. NOT reset by a
    //     reconnect: on those networks the socket drops and comes back all
    //     the time, and resetting on reconnect was one deny per reconnect.
    const visible = () => document.visibilityState !== "hidden";
    let lastAnnounce = 0;
    let failures = 0;
    let retryAt = 0;
    let odSet = false;               // onDisconnect registered on this connection
    // 2026-10-28: ubg88 denies jumped 160K -> 621K/day the day step-out
    // shipped. Once a tab's session can no longer pass the rules (token
    // expired, refresh blocked by the school network) the announce back-off
    // held, but stepOut's remove() had no guard at all: one deny per idle
    // (30 s) / hidden (10 s) cycle, all lesson long. Now every LIVE write
    // first checks the token -- cached while valid, so no network -- and the
    // first refusal stops LIVE writes for the rest of the visit.
    let dead = false;
    const isDenied = (e) => /permission/i.test((e && (e.code || e.message)) || "");
    function canWrite() {
        const u = auth.currentUser;
        if (dead || !connected || !u || u.uid !== uid) return Promise.reject(new Error("live writes off"));
        return u.getIdToken();
    }
    function announce(force) {
        if (!connected || dead) return;
        const now = Date.now();
        if (now < retryAt) return;
        if (!force && now - lastAnnounce < 15000) return;
        lastAnnounce = now;
        // onDisconnect first (once per connection -- the server keeps it until
        // the socket closes), so a tab that drops right after writing never
        // leaves a ghost behind; if one slips through, the stamp ages out.
        canWrite()
            .then(() => odSet || onDisconnect(meRef).remove().then(() => { odSet = true; }))
            .then(() => set(meRef, serverTimestamp()))
            .then(() => { failures = 0; })
            .catch((e) => {
                if (isDenied(e)) dead = true;
                failures++;
                retryAt = Date.now() + Math.min(30 * 60 * 1000, 60 * 1000 * Math.pow(2, failures - 1));
                console.warn("[live] presence write refused, backing off:", e.code || e);
            });
    }

    // Declared before the .info/connected listener: on a game page the comment
    // module has already connected, so that listener fires at once -- reading
    // `away` before its `let` threw (TDZ) and skipped the first announce.
    let away = false;
    let lastInput = Date.now();
    let hiddenAt = visible() ? 0 : Date.now();
    onValue(ref(database, ".info/connected"), (snap) => {
        connected = snap.val() === true;
        odSet = false;               // a new connection needs its own onDisconnect
        if (!connected) return;
        lastAnnounce = 0; // a fresh connection may announce immediately
        if (!away) announce();
    });

    // 2026-10-27: "ghost players" at busy times (brotato LIVE 20+): a tab that
    // was hidden kept counting until its stamp went stale (up to 11 min), and
    // a visible tab nobody touched counted forever (it re-stamps itself). Now
    // a tab steps out of the count itself -- removes its own entry -- once it
    // has been hidden for HIDDEN_MS or idle for IDLE_MS, and steps back in on
    // the next input / when shown again. Input inside the game iframe counts:
    // the sources are same-origin, so we listen inside it; for a cross-origin
    // frame, keyboard focus being in it counts as playing. One write each way,
    // so tab switching back and forth costs little (HIDDEN_MS grace).
    const HIDDEN_MS = 10 * 1000;     // user: 1 min -> 10 s
    const IDLE_MS = 30 * 1000;       // user: 3 min -> 30 s
    function stepOut() {
        if (away) return;
        away = true;
        if (connected && !dead) canWrite().then(() => remove(meRef)).catch((e) => { if (isDenied(e)) dead = true; });
    }
    function stepIn() {
        lastInput = Date.now();
        if (!away || !visible()) return;
        away = false;
        announce(true);
    }
    const INPUTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];
    let lastMove = 0;
    function onInput(e) {
        if (e.type === "pointermove") {      // cheap: at most one check per 5 s
            const now = Date.now();
            if (now - lastMove < 5000) return;
            lastMove = now;
        }
        stepIn();
    }
    INPUTS.forEach((t) => window.addEventListener(t, onInput, { capture: true, passive: true }));
    const hooked = new WeakSet();
    function hookFrames() {
        document.querySelectorAll("iframe").forEach((f) => {
            try {
                const w = f.contentWindow;
                if (!w || hooked.has(w) || !w.document) return;   // throws when cross-origin
                hooked.add(w);
                INPUTS.forEach((t) => w.addEventListener(t, onInput, { capture: true, passive: true }));
            } catch (e) {}
            if (!f.__liveHook) { f.__liveHook = true; f.addEventListener("load", hookFrames); }
        });
    }
    hookFrames();
    setTimeout(hookFrames, 3000);
    // keyboard focus inside a frame we can't listen to = probably playing in it
    const focusInFrame = () => {
        const a = document.activeElement;
        if (!a || a.tagName !== "IFRAME") return false;
        try { return !a.contentWindow.document; } catch (e) { return true; }
    };
    setInterval(() => {
        const now = Date.now();
        if (!visible()) { if (hiddenAt && now - hiddenAt > HIDDEN_MS) stepOut(); return; }
        if (focusInFrame()) { lastInput = now; return; }
        if (now - lastInput > IDLE_MS) stepOut();
    }, 5000);

    // Heartbeat, active visible tabs only; the stamps only catch the ghosts
    // that onDisconnect / step-out miss (crashed tab, dead network).
    setInterval(() => { if (visible() && !away) announce(true); }, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", () => {
        if (!visible()) { hiddenAt = Date.now(); return; }
        const awayFor = hiddenAt ? Date.now() - hiddenAt : 0;
        hiddenAt = 0;
        if (awayFor > REREAD_AFTER_MS) readCount();
        if (away) { stepIn(); return; }
        if (Date.now() - lastAnnounce > HEARTBEAT_MS) announce(true);
    });

    // Ghost cleanup. Each key is tried once per page load, and the first
    // refusal (e.g. the rules have not been published yet) stops it for the
    // rest of the visit -- no retry loops, see the write guard above.
    const pruned = new Set();
    let pruneOff = false;
    function prune(val) {
        if (pruneOff || dead || !connected) return;
        const now = serverNow();
        // One at a time, in random order: visitors who open the page together
        // read the same ghosts, and deleting one another visitor already
        // deleted is a deny (rules see data == null). The first refusal ends it.
        const ghosts = Object.keys(val).filter((k) => {
            const v = val[k];
            return k !== uid && !pruned.has(k) && (typeof v === "number" && now - v > PRUNE_MS);
        }).sort(() => Math.random() - 0.5).slice(0, 25);   // spread a big backlog over several visitors
        const next = () => {
            const k = ghosts.shift();
            if (!k || pruneOff || dead) return;
            pruned.add(k);
            canWrite().then(() => remove(ref(database, `live/${gameId}/${k}`))).then(next).catch(() => { pruneOff = true; });
        };
        next();
    }

    // 2026-10-27 cost cut (user's choice): the count is READ ONCE when the
    // page opens, and again only when the visitor comes back to the tab after
    // REREAD_AFTER_MS away -- no live listener on live/<game> any more. With
    // a listener every join / step-out / heartbeat of any player was pushed
    // to every viewer of that game (N players -> N^2 downloads); a one-off
    // read costs ~60 bytes per player, once. The presence writes above still
    // keep the list accurate for whoever reads it next.
    let shown = false;
    let reading = false;
    function render(val, readAt) {
        let n = 0;
        for (const k of Object.keys(val)) {
            const v = val[k];
            if (k === uid || (typeof v === "number" && readAt - v < STALE_MS)) n++;
        }
        if (!(uid in val)) n++;    // we are here even if our write hasn't landed yet
        const label = tierLabel(Math.max(1, n));
        if (countEl.textContent !== label && shown) {
            pill.classList.remove("poki-live-bump");
            void pill.offsetWidth; // restart the animation
            pill.classList.add("poki-live-bump");
        }
        countEl.textContent = label;
        if (!shown) { pill.classList.add("is-ready"); shown = true; }
    }

    function readCount() {
        if (reading) return;
        reading = true;
        get(gameRef).then((snap) => {
            const val = snap.val() || {};
            render(val, serverNow());
            prune(val);
        }).catch((e) => console.warn("[live] read failed:", e.code || e))
            .finally(() => { reading = false; });
    }
    readCount();
}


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
// comment-notify.js through window.__ubg88AnonSignIn. Capturing the uid from
// the first onAuthStateChanged used to go stale on a first visit: the other
// modules' parallel signInAnonymously calls minted a second user, the
// database connection switched to it, and our write for the first uid was
// denied (the source of the 2026-09-29 deny storm).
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

if (gameId) {
    signInOnce()
        .then((user) => start(user.uid))
        .catch((e) => console.warn("[live] sign-in failed:", e.code || e));
}
