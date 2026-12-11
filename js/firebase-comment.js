// firebase-comment.js
// Per-game comment system. Firebase Realtime Database + Anonymous Auth,
// ES module from gstatic (no bundler). One file for every game page;
// GAME_ID is derived from the URL (/game/1v1-lol.html -> "1v1-lol").
//
// Features: unique display names (usernames/ registry), owner "Admin"
// avatar, per-comment like/dislike (no self-react), edit / delete your
// own, cross-game rename (userComments/ index), threaded replies.
//
// A reply is a normal comment node with an extra field
//   parentId: <root comment id>   (+ replyTo / replyToUid = the exact
//   comment answered, so notifications route correctly)
// One root comment per game can be PINNED to the top of the list:
//   pinned/<gameId> = { cid, by, at }      (public read)
//   pinners/<uid>   = { name, nameKey, addedAt }
// Who may pin is a server-side list, not a name check in this file -- see
// the rules in firebase-comment-rules.json. The owner of the username
// "admin ubg88" can always pin and is the only one who may edit the
// pinners list (done from the admin panel).
//
// Replies always attach to the ROOT (2 levels max); replying to a reply
// prefills "@name". Long reply lists collapse behind a "View N replies"
// toggle. The whole comment list is ONE bounded scroll box that only
// scrolls once its content overflows (max-height in comment.css).
//
// Required DOM ids: cmtCount, cmtName, cmtText, cmtList. Post button
// calls the global submitComment().

import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.7.0/firebase-auth.js";
import {
    getDatabase, ref, push, onValue, remove, get, update, runTransaction, serverTimestamp,
    query, orderByKey, limitToLast, startAt, endBefore
} from "https://www.gstatic.com/firebasejs/10.7.0/firebase-database.js";
import { compile as compileFilter, isSevere, nameProblem } from "./comment-modfilter.js";

// ---------------------------------------------------------------------------
// 1. CONFIG
// ---------------------------------------------------------------------------
const firebaseConfig = {
    apiKey: "AIzaSyAYvY8f0EsbWSljwZL1QkVDc2ALa9y875o",
    authDomain: "ubg88-comment.firebaseapp.com",
    databaseURL: "https://ubg88-comment-default-rtdb.firebaseio.com",
    projectId: "ubg88-comment",
    storageBucket: "ubg88-comment.firebasestorage.app",
    messagingSenderId: "204152945091",
    appId: "1:204152945091:web:d4de9212a72060276b2576"
};
// Reuse the "comment-app" instance if another module (comment-notify.js)
// already created it -- they must share it so they share the anon uid.
const app = getApps().find((a) => a.name === "comment-app")
    || initializeApp(firebaseConfig, "comment-app");
const auth = getAuth(app);
const database = getDatabase(app);

// ---------------------------------------------------------------------------
// 2. GAME_ID
// ---------------------------------------------------------------------------
function computeGameId() {
    const path = window.location.pathname || "";
    // /vote/ (Vote Next Games) has one shared thread
    if (/^\/vote(\/|\/index\.html)?$/i.test(path)) return "vote-next-games";
    const m = path.match(/\/game\/([^\/]+)\.html$/i);
    if (m) return m[1].toLowerCase();
    const last = path.split("/").filter(Boolean).pop() || "";
    const slug = last.replace(/\.html$/i, "").toLowerCase();
    return slug && slug !== "index" ? slug : "homepage";
}
const GAME_ID = computeGameId();

// The one username that always has moderator rights. Declared up here rather
// than next to the avatar code that used to own it: the owner lookup on load
// reads it, and a `const` is in its temporal dead zone until its declaration
// runs -- with it further down the file the module threw
// "Cannot access 'ADMIN_NAMEKEY' before initialization" and no comments
// rendered at all.
const ADMIN_NAMEKEY = "admin ubg88";

// ---------------------------------------------------------------------------
// 3. Identity + unique display name (unchanged from v1)
// ---------------------------------------------------------------------------
const ANON_ANIMALS = [
    "Fox", "Panda", "Tiger", "Otter", "Wolf", "Falcon", "Koala", "Lynx",
    "Bear", "Hawk", "Shark", "Raven", "Bison", "Cobra", "Puma", "Moose",
    "Gecko", "Heron", "Locust", "Badger", "Ferret", "Marten"
];
const NAME_STORAGE_KEY = "ubg88_comment_name";
const NAMEKEY_STORAGE_KEY = "ubg88_comment_namekey";

function getStoredName() {
    try { return localStorage.getItem(NAME_STORAGE_KEY) || null; } catch (e) { return null; }
}
function getStoredNameKey() {
    try { return localStorage.getItem(NAMEKEY_STORAGE_KEY) || null; } catch (e) { return null; }
}
function storeName(name, key) {
    try {
        localStorage.setItem(NAME_STORAGE_KEY, name);
        if (key) localStorage.setItem(NAMEKEY_STORAGE_KEY, key);
    } catch (e) {}
}
function randomAnonName() {
    const animal = ANON_ANIMALS[Math.floor(Math.random() * ANON_ANIMALS.length)];
    return "Anonymous " + animal + " " + Math.floor(1000 + Math.random() * 9000);
}
function nameKeyOf(name) {
    return String(name || "")
        .toLowerCase()
        .replace(/[.$#\[\]/\x00-\x1f\x7f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40);
}

function showNameMsg(text, ok) {
    let msg = document.getElementById("cmtNameMsg");
    if (!msg) {
        const form = document.querySelector(".comment-form");
        if (!form) return;
        msg = document.createElement("div");
        msg.id = "cmtNameMsg";
        msg.className = "cmt-name-msg";
        const nameEl = document.getElementById("cmtName");
        (nameEl || form).insertAdjacentElement("afterend", msg);
    }
    msg.textContent = text || "";
    msg.classList.toggle("is-error", !ok);
    msg.hidden = !text;
}

// Resolves "ok" | "taken" | "denied". "denied" is transient -- in a fresh
// session (e.g. incognito) the RTDB connection can fire a write a beat
// before the just-issued anon auth token reaches the server.
function claimNameKey(key, attempt) {
    attempt = attempt || 0;
    if (!key || !userID) return Promise.resolve("denied");
    const kRef = ref(database, "usernames/" + key);
    return runTransaction(kRef, (cur) => {
        if (cur === null || cur === userID) return userID;
        return;
    }).then((res) => (res.committed && res.snapshot.val() === userID) ? "ok" : "taken")
      .catch((err) => {
          if (/permission|denied/i.test(String(err && err.message)) && attempt < 4) {
              return new Promise((r) => setTimeout(r, 400 + attempt * 400))
                  .then(() => claimNameKey(key, attempt + 1));
          }
          console.error("[comment] claim failed:", err);
          return "denied";
      });
}
function releaseNameKey(key) {
    if (!key) return Promise.resolve();
    return remove(ref(database, "usernames/" + key)).catch(() => {});
}
const NAME_RULES_MSG = "That name breaks our community rules. Please choose a different name.";
const NAME_RESERVED_MSG = "That name is reserved for the site team. Please choose a different name.";
function nameErrorMsg(reason, typed) {
    return reason === "bad" ? NAME_RULES_MSG
        : reason === "reserved" ? NAME_RESERVED_MSG
        : reason === "invalid" ? "That name can't be used, try another."
        : reason === "denied" ? "Couldn't connect — try again in a moment."
        : "\"" + typed + "\" is already taken, try another.";
}
function acquireName(preferred) {
    const wanted = (preferred || "").trim().slice(0, 40);
    if (wanted) {
        const key = nameKeyOf(wanted);
        if (!key) return Promise.resolve({ ok: false, reason: "invalid" });
        // bad words (severe or mild) or posing as the site team
        return loadFilter().then(() => {
            const problem = nameProblem(_filter, wanted, ADMIN_NAMEKEY);
            if (problem) return { ok: false, reason: problem };
            return claimNameKey(key).then((r) =>
                r === "ok" ? { ok: true, name: wanted, key } : { ok: false, reason: r });
        });
    }
    let attempts = 0;
    const tryOne = () => {
        attempts++;
        const cand = randomAnonName();
        return claimNameKey(nameKeyOf(cand)).then((r) => {
            if (r === "ok") return { ok: true, name: cand, key: nameKeyOf(cand) };
            if (r === "denied") return { ok: false, reason: "denied" }; // not a name collision
            if (attempts >= 6) return { ok: false, reason: "taken" };
            return tryOne();
        });
    };
    return tryOne();
}

function lockNameField(name) {
    const nameEl = document.getElementById("cmtName");
    if (!nameEl) return;
    nameEl.value = name;
    nameEl.disabled = true;
    nameEl.title = "Your name is set for this device";
    nameEl.placeholder = name;

    if (!document.getElementById("cmtChangeName")) {
        const link = document.createElement("button");
        link.type = "button";
        link.id = "cmtChangeName";
        link.className = "cmt-change-name";
        link.textContent = "Change name";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.id = "cmtCancelName";
        cancelBtn.className = "cmt-change-name cmt-cancel-name";
        cancelBtn.textContent = "Cancel";
        cancelBtn.hidden = true;

        let editing = false;
        function enterEdit() {
            editing = true;
            nameEl.disabled = false;
            nameEl.focus();
            nameEl.setSelectionRange(nameEl.value.length, nameEl.value.length);
            link.textContent = "Save";
            cancelBtn.hidden = false;
            showNameMsg("", true);
        }
        function leaveEdit(finalName) {
            editing = false;
            nameEl.value = finalName;
            nameEl.disabled = true;
            link.textContent = "Change name";
            cancelBtn.hidden = true;
        }
        link.addEventListener("click", () => {
            if (!editing) { enterEdit(); return; }
            const current = getStoredName() || "";
            const currentKey = getStoredNameKey();
            const next = nameEl.value.trim().slice(0, 40);
            if (!next || next === current) { leaveEdit(current); showNameMsg("", true); return; }
            if (nameKeyOf(next) === currentKey) {
                const problem = nameProblem(_filter, next, ADMIN_NAMEKEY);
                if (problem) { showNameMsg(nameErrorMsg(problem, next), false); nameEl.focus(); return; }
                storeName(next, currentKey);
                renameMyComments(next, currentKey);
                leaveEdit(next);
                showNameMsg("", true);
                return;
            }
            link.disabled = true;
            showNameMsg("Checking...", true);
            acquireName(next).then((r) => {
                link.disabled = false;
                if (!r.ok) {
                    showNameMsg(nameErrorMsg(r.reason, next), false);
                    nameEl.focus();
                    return;
                }
                if (currentKey && currentKey !== r.key) releaseNameKey(currentKey);
                storeName(r.name, r.key);
                renameMyComments(r.name, r.key);
                leaveEdit(r.name);
                showNameMsg("", true);
            });
        });
        cancelBtn.addEventListener("click", () => { leaveEdit(getStoredName() || nameEl.value); showNameMsg("", true); });

        nameEl.insertAdjacentElement("afterend", cancelBtn);
        nameEl.insertAdjacentElement("afterend", link);
    }
}

function renameMyComments(newName, newKey) {
    if (!userID) return;
    (_lastList || []).forEach((c) => {
        if (c.userId !== userID) return;
        if (c.name !== newName || c.nameKey !== newKey) {
            update(ref(database, `comments/${GAME_ID}/${c.id}`), { name: newName, nameKey: newKey })
                .catch((err) => console.error("[comment] rename failed:", err));
        }
        update(ref(database, `userComments/${userID}/${GAME_ID}`), { [c.id]: true }).catch(() => {});
    });
    get(ref(database, `userComments/${userID}`)).then((snap) => {
        const games = snap.val() || {};
        Object.keys(games).forEach((g) => {
            Object.keys(games[g] || {}).forEach((cid) => {
                if (g === GAME_ID) return;
                update(ref(database, `comments/${g}/${cid}`), { name: newName, nameKey: newKey })
                    .catch((err) => console.error("[comment] cross-game rename failed:", g, err));
            });
        });
    }).catch(() => {});
}

(function applyNameLockWhenReady() {
    const stored = getStoredName();
    if (!stored) return;
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => lockNameField(stored));
    } else {
        lockNameField(stored);
    }
})();

let userID = null;
const commentsRef = ref(database, `comments/${GAME_ID}`);

// ---- pinning -------------------------------------------------------------
// _pinnedCid is the id of the root comment pinned on THIS game, _pinners the
// uid allow-list, _ownerUid whoever currently holds the "admin ubg88" name.
// All three are public reads; the rules are what actually authorise a write,
// so a visitor editing these in devtools only fools their own screen.
const pinnedRef = ref(database, `pinned/${GAME_ID}`);
let _pinnedCid = null;
let _pinners = {};
let _ownerUid = null;

function canPin() {
    return !!userID && (userID === _ownerUid || _pinners[userID] === true);
}
function isOwner() {
    return !!userID && userID === _ownerUid;
}
// owner uid, or this browser signed in under the admin name (reserved)
function isAdmin() {
    return isOwner() || getStoredNameKey() === ADMIN_NAMEKEY;
}

function rerenderFromCache() {
    if (_lastList) { _prevMap = {}; renderComments(_lastList); }
}

window.togglePinComment = function (cid) {
    if (!canPin()) return;
    if (_pinnedCid === cid) {
        remove(pinnedRef).catch((err) => {
            console.error("[comment] unpin failed:", err);
            alert("Couldn't unpin — you may not have permission any more.");
        });
    } else {
        update(pinnedRef, { cid: cid, by: userID, at: Date.now() }).catch((err) => {
            console.error("[comment] pin failed:", err);
            alert("Couldn't pin — you may not have permission.");
        });
    }
};

// ---- moderation filter ---------------------------------------------------
// A comment (or edit) whose text or name hits a "severe" word from
// modConfig/severe is posted with hidden: true. Everyone else's list simply
// skips it; its author still sees it as normal, so they don't learn it was
// held back. Only the admin can clear the flag (rules), from the panel's
// "Chờ duyệt" tab. The defaults in comment-modfilter.js apply until the
// database list loads (or when it is empty). A Cloud Function re-checks
// every write, for anyone posting around this widget.
// The list is read only once the visitor touches the form (or posts / edits):
// reading it on every page view was the biggest Firebase download (~40-55%,
// profiled 02/11/2026), and almost nobody who views a page posts.
let _filter = compileFilter(null);
let _filterLoad = null;
function loadFilter() {
    if (!_filterLoad) {
        _filterLoad = get(ref(database, "modConfig")).then((snap) => {
            _filter = compileFilter(snap.val());
        }).catch(() => { _filterLoad = null; });
    }
    return _filterLoad;
}
document.addEventListener("focusin", (e) => {
    if (e.target.closest && e.target.closest(".comment-section")) loadFilter();
});

// ---- ban -----------------------------------------------------------------
// banned/<uid> = { at, by, until? } is written only from the admin panel.
// The RULES are what actually stop a banned uid from posting, replying or
// editing (until `until`, or for good without it); this just locks the form
// with a clear notice instead of letting every post fail with a vague error.
// Each visitor reads only their own entry (the rules allow nothing more), so
// it costs one tiny listener, and an unban reopens the form without a reload.
let _banned = false;
let _banTimer = null;
const BAN_MSG = "You have been banned from commenting.";

function applyBanUi() {
    const form = document.querySelector(".comment-form");
    const section = document.querySelector(".comment-section");
    if (section) section.classList.toggle("cmt-banned", _banned);
    if (!form) return;
    let note = document.getElementById("cmtBanNote");
    if (_banned && !note) {
        note = document.createElement("div");
        note.id = "cmtBanNote";
        note.className = "cmt-ban-note";
        form.insertAdjacentElement("afterbegin", note);
    } else if (!_banned && note) {
        note.remove();
    }
    if (_banned && note) {
        note.textContent = _banned === true ? BAN_MSG
            : "You can't comment until " + new Date(_banned).toLocaleString() + ".";
    }
    const textEl = document.getElementById("cmtText");
    if (textEl) textEl.disabled = _banned;
    const btn = form.querySelector(".btn-submit-comment");
    if (btn) btn.disabled = _banned;
}

function watchBan() {
    function evaluate(b) {
        clearTimeout(_banTimer);
        // _banned: false | true (permanent) | <until timestamp>
        if (!b) _banned = false;
        else if (typeof b.until === "number") {
            _banned = b.until > Date.now() ? b.until : false;
            // a timed ban lifts itself: re-check when it runs out (setTimeout
            // overflows past ~24.8 days, hence the cap + re-evaluate)
            if (_banned) {
                _banTimer = setTimeout(() => evaluate(b),
                    Math.min(_banned - Date.now() + 1000, 2147483647));
            }
        } else _banned = true;
        applyBanUi();
    }
    onValue(ref(database, `banned/${userID}`), (snap) => evaluate(snap.val()), () => {});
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

// ONE anonymous sign-in per page, shared by firebase-comment.js,
// comment-notify.js and live-players.js (same "comment-app" auth). Each
// module used to call signInAnonymously itself; on a first visit (nothing
// persisted yet) the parallel calls each created a NEW anonymous user, the
// last one won, and whatever had already captured the first uid -- the live
// presence write -- was denied for the rest of the visit. authStateReady()
// first, so a returning visitor's persisted user is reused, never replaced.
// Same helper, same global, in all three files.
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

// Sign in straight away: posting needs the uid, and live-players.js shares
// this app's auth for its presence write.
signInOnce()
    .then((user) => {
        userID = user.uid;
        watchBan();
        // warm up the authenticated DB connection now (a cheap own-uid read)
        // so the first write later doesn't race the auth handshake -- this
        // was the "permission_denied" seen on a fresh incognito session.
        get(ref(database, `commentRate/${userID}`)).catch(() => {});
        // The admin panel writes "admin ubg88" into localStorage on Google
        // sign-in; after a sign-out (or on a browser that never was admin)
        // that stored name would still show without the uid behind it. Drop
        // it unless this uid really owns the name.
        if (getStoredNameKey() === ADMIN_NAMEKEY) {
            get(ref(database, "usernames/" + ADMIN_NAMEKEY)).then((snap) => {
                if (snap.val() === userID) return;
                try {
                    localStorage.removeItem(NAME_STORAGE_KEY);
                    localStorage.removeItem(NAMEKEY_STORAGE_KEY);
                } catch (e) {}
                const nameEl = document.getElementById("cmtName");
                if (nameEl) { nameEl.value = ""; nameEl.disabled = false; nameEl.placeholder = "Your name (optional)"; nameEl.title = ""; }
                const link = document.getElementById("cmtChangeName");
                if (link) link.remove();
                const cancel = document.getElementById("cmtCancelName");
                if (cancel) cancel.remove();
            }).catch(() => {});
        }
    })
    .catch((err) => { console.error("[comment] anonymous sign-in failed:", err); });

// ---- lazy start ------------------------------------------------------------
// Database downloads are what the Blaze plan bills, and the whole comment
// tree of the game is by far the biggest one -- yet most visitors play and
// leave without ever scrolling down to the comments. So nothing below loads
// until the comment section is about to come into view, the visitor clicks
// into the form, or a notification asks to jump to a comment. comment-notify.js
// waits for the same signal before it watches this page's comments.
let _commentsActive = false;
// ---- paging: only the newest comments are downloaded ----------------------
// Firebase bills downloads, and loading every comment of a game on each
// visit was most of the bill (2026-10-25). Page 0 = the newest PAGE_SIZE
// nodes (comments + replies; push keys are chronological), "Load more" adds
// the MORE_SIZE before the oldest one loaded. Replies are always newer than
// their root, so a loaded root always has all its replies; a reply whose
// root is not loaded yet waits for it (renderComments skips it). A pinned or
// toast-target comment older than the loaded pages is fetched on its own.
const PAGE_SIZE = 10;      // first page
const MORE_SIZE = 20;      // each "Load more"
const _pages = [];        // [{ unsub, data: {id: node}, oldest, count, limited }]
const _extra = {};        // id -> { node } for single comments outside the pages
let _totalIds = null;     // every comment id of this game (shallow REST read), for the count
let _loadingMore = false;
const MORE_COOLDOWN_MS = 10000; // non-admins wait 10s between "Load more" clicks
let _moreCooldownUntil = 0, _moreCooldownTimer = null;
function startMoreCooldown() {
    _moreCooldownUntil = Date.now() + MORE_COOLDOWN_MS;
    clearInterval(_moreCooldownTimer);
    _moreCooldownTimer = setInterval(() => {
        if (Date.now() >= _moreCooldownUntil) { clearInterval(_moreCooldownTimer); _moreCooldownTimer = null; }
        updateLoadMore();
    }, 1000);
}

function mergedList() {
    const all = {};
    Object.keys(_extra).forEach((id) => { if (_extra[id].node) all[id] = _extra[id].node; });
    _pages.forEach((p) => Object.assign(all, p.data));
    return Object.keys(all).map((id) => Object.assign({ id }, all[id]));
}

function renderPaged() {
    const list = mergedList();
    renderComments(list);
    if (_totalIds) list.forEach((c) => _totalIds.add(c.id));
    const countEl = document.getElementById("cmtCount");
    if (countEl && _totalIds) countEl.textContent = Math.max(_totalIds.size, Number(countEl.textContent) || 0);
    updateLoadMore(list.length);
}

function subscribePage(i, q, size) {
    const page = _pages[i] = _pages[i] || { data: {}, oldest: null, count: 0 };
    if (size) page.size = size;
    if (page.unsub) page.unsub();
    page.limited = i === 0 && !_pages[1];
    page.unsub = onValue(q, (snap) => {
        const v = snap.val() || {};
        const keys = Object.keys(v).sort();
        page.data = v;
        page.count = keys.length;
        if (keys.length) page.oldest = keys[0];
        if (i === _pages.length - 1) _loadingMore = false;
        renderPaged();
    });
}

function loadMore() {
    const last = _pages[_pages.length - 1];
    if (_loadingMore || !last || !last.oldest) return;
    if (!isAdmin() && Date.now() < _moreCooldownUntil) return;
    _loadingMore = true;
    if (!isAdmin()) startMoreCooldown();
    updateLoadMore();
    const before = last.oldest;
    if (_pages.length === 1) {
        // Freeze page 0's lower edge: as a plain "newest N" query, a new
        // comment would push its oldest node into the gap above page 1.
        _pages[0].limited = false;
        subscribePage(0, query(commentsRef, orderByKey(), startAt(before)));
    }
    subscribePage(_pages.length, query(commentsRef, orderByKey(), endBefore(before), limitToLast(MORE_SIZE)), MORE_SIZE);
}

function ensureExtra(id) {
    if (!id || _extra[id] || !_commentsActive) return;
    _extra[id] = { node: null };
    onValue(ref(database, `comments/${GAME_ID}/${id}`), (snap) => {
        const v = snap.val();
        _extra[id].node = v;
        if (v && v.parentId) ensureExtra(v.parentId);
        renderPaged();
    }, () => {});
}

// Total for the count badge without downloading the comments: ids only.
function loadTotal() {
    fetch(`${firebaseConfig.databaseURL}/comments/${encodeURIComponent(GAME_ID)}.json?shallow=true`)
        .then((r) => (r.ok ? r.json() : null))
        .then((v) => { _totalIds = new Set(Object.keys(v || {})); renderPaged(); })
        .catch(() => {});
}

function updateLoadMore(loaded) {
    const listEl = document.getElementById("cmtList");
    if (!listEl || !listEl.parentNode) return;
    let btn = document.getElementById("cmtLoadMore");
    if (!btn) {
        if (!document.getElementById("cmtLoadMoreCss")) {
            const st = document.createElement("style");
            st.id = "cmtLoadMoreCss";
            st.textContent = ".comment-load-more[hidden]{display:none}.comment-load-more{display:block;margin:12px auto 4px;padding:9px 22px;border:1px solid rgba(255,255,255,.25);" +
                "border-radius:999px;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}" +
                ".comment-load-more:hover{background:rgba(255,255,255,.08)}.comment-load-more:disabled{opacity:.6;cursor:default}";
            document.head.appendChild(st);
        }
        btn = document.createElement("button");
        btn.type = "button";
        btn.id = "cmtLoadMore";
        btn.className = "comment-load-more";
        btn.addEventListener("click", loadMore);
        listEl.parentNode.insertBefore(btn, listEl.nextSibling);
    }
    if (loaded == null) loaded = mergedList().length;
    const last = _pages[_pages.length - 1];
    const more = !!last && last.count >= (last.size || PAGE_SIZE) && !(_totalIds && loaded >= _totalIds.size);
    btn.hidden = !more && !_loadingMore;
    const moreWait = Math.ceil((_moreCooldownUntil - Date.now()) / 1000);
    btn.disabled = _loadingMore || moreWait > 0;
    btn.textContent = _loadingMore ? "Loading..." : moreWait > 0 ? `Load more comments (${moreWait}s)` : "Load more comments";
}

function activateComments() {
    if (_commentsActive) return;
    _commentsActive = true;

    // load the cosmetic badge map (public read); re-render once it arrives
    get(ref(database, "badges")).then((snap) => {
        _badges = snap.val() || {};
        if (_lastList && _lastList.length) { _prevMap = {}; renderComments(_lastList); }
    }).catch(() => {});

    // Who owns the owner name, and who else may pin. onValue rather than get
    // on the pin itself: a pin made in another tab, or by another moderator,
    // should move on this page without a reload.
    // onValue, not a one-shot get: a get that resolves before the value is
    // readable (or fails once) would leave _ownerUid null and silently strip
    // the owner of the pin button until they reloaded.
    onValue(ref(database, "usernames/" + ADMIN_NAMEKEY), (snap) => {
        _ownerUid = snap.val() || null;
        rerenderFromCache();
    }, () => {});

    onValue(ref(database, "pinners"), (snap) => {
        const v = snap.val() || {};
        // stored as an object per uid; normalise to a plain truth map
        _pinners = {};
        Object.keys(v).forEach((uid) => { _pinners[uid] = true; });
        rerenderFromCache();
    }, () => {});

    onValue(pinnedRef, (snap) => {
        const v = snap.val();
        _pinnedCid = (v && typeof v === "object") ? (v.cid || null) : (v || null);
        ensureExtra(_pinnedCid);   // a pinned comment older than the loaded pages
        rerenderFromCache();
    }, () => {});

    subscribePage(0, query(commentsRef, orderByKey(), limitToLast(PAGE_SIZE)));
    loadTotal();

    window.__ubg88CommentsActive = true;
    window.dispatchEvent(new Event("ubg88-comments-active"));
}

(function watchForComments() {
    function arm() {
        const section = document.querySelector(".comment-section");
        if (!section || !("IntersectionObserver" in window)) { activateComments(); return; }
        // Start a little early so the list is there by the time it scrolls in.
        // Not more than ~200px: on short pages the section begins at about
        // 1400px (measured 2026-09-29), just under a 1080px screen, so a
        // bigger margin (800px was tried) loaded it on every desktop visit.
        const io = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) { io.disconnect(); activateComments(); }
        }, { rootMargin: "200px 0px" });
        io.observe(section);
        // clicking into the form (e.g. via keyboard) also counts
        section.addEventListener("focusin", activateComments, { once: true });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", arm);
    else arm();
})();

// ---------------------------------------------------------------------------
// 4. Identity gate shared by comment + reply posting
// ---------------------------------------------------------------------------
function ensureIdentity() {
    const n = getStoredName();
    const k = getStoredNameKey();
    if (n && k) return Promise.resolve({ name: n, key: k });
    const nameEl = document.getElementById("cmtName");
    const typed = (nameEl && !nameEl.disabled && nameEl.value.trim()) || "";
    return acquireName(typed).then((r) => {
        if (!r.ok) {
            showNameMsg(nameErrorMsg(r.reason, typed), false);
            if (nameEl) nameEl.focus();
            return null;
        }
        storeName(r.name, r.key);
        lockNameField(r.name);
        showNameMsg("", true);
        return { name: r.name, key: r.key };
    });
}

// Anti-spam: one comment / reply per this many ms, per device. Enforced
// server-side in the rules (commentRate/<uid>); the client check below is
// just so the user gets a friendly countdown instead of a silent reject.
const COOLDOWN_MS = 10 * 60 * 1000;
const LASTPOST_KEY = "ubg88_comment_lastpost";

function cooldownLeft() {
    if (getStoredNameKey() === "admin ubg88") return 0; // owner posts freely
    let last = 0;
    try { last = +localStorage.getItem(LASTPOST_KEY) || 0; } catch (e) {}
    return Math.max(0, COOLDOWN_MS - (Date.now() - last));
}
function fmtWait(ms) {
    const s = Math.ceil(ms / 1000);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m ? `${m}m ${r}s` : `${r}s`;
}
function markPosted() {
    try { localStorage.setItem(LASTPOST_KEY, String(Date.now())); } catch (e) {}
}

function postNode(fields) {
    const newRef = push(commentsRef);
    const key = newRef.key;
    const payload = Object.assign({ ts: Date.now(), userId: userID, likes: 0, dislikes: 0 }, fields);
    // The comment + the user index go together atomically. The rate-limit
    // stamp is a SEPARATE best-effort write -- decoupled so a commentRate
    // rule hiccup can never block posting; the cooldown just won't engage.
    return loadFilter().then(() => {
        // the admin skips every filter -- their replies are never held back
        if (!isAdmin() && isSevere(_filter, fields.text, fields.name)) payload.hidden = true;
        return update(ref(database), {
            [`comments/${GAME_ID}/${key}`]: payload,
            [`userComments/${userID}/${GAME_ID}/${key}`]: true
        });
    }).then(() => {
        markPosted();
        update(ref(database, "commentRate"), { [userID]: serverTimestamp() }).catch(() => {});
        return key;
    });
}

// ---------------------------------------------------------------------------
// 5. Post / reply / delete / edit / react
// ---------------------------------------------------------------------------
let _posting = false;

window.submitComment = function submitComment() {
    const textEl = document.getElementById("cmtText");
    if (!textEl || _posting) return;
    const text = (textEl.value || "").trim();
    if (!text) { textEl.focus(); return; }
    if (_banned) { showNameMsg(BAN_MSG, false); return; }
    if (!userID) { showNameMsg("Still connecting, try again in a moment.", false); return; }
    const wait = cooldownLeft();
    if (wait > 0) { showNameMsg("Slow down — you can comment again in " + fmtWait(wait) + ".", false); return; }

    _posting = true;
    ensureIdentity().then((idn) => {
        if (!idn) { _posting = false; return; }
        postNode({ name: idn.name, nameKey: idn.key, text: text.slice(0, 500) })
            .then(() => { textEl.value = ""; showNameMsg("", true); })
            .catch((err) => {
                console.error("[comment] post failed:", err);
                const perm = /permission|denied/i.test(String(err && err.message));
                showNameMsg(perm
                    ? "Couldn't post — you may be posting too fast, or be restricted."
                    : "Couldn't post — check your connection and try again.", false);
            })
            .finally(() => { _posting = false; });
    });
};

let _replying = false;
// target = { toId, toUid } -- the specific comment being answered (root itself,
// or a reply). Stored so notifications go to the right person even though
// parentId always points at the root.
function submitReply(rootId, text, onDone, target) {
    text = (text || "").trim();
    if (!text || !rootId || _replying) return;
    if (_banned) { showNameMsg(BAN_MSG, false); return; }
    if (!userID) { showNameMsg("Still connecting, try again in a moment.", false); return; }
    const wait = cooldownLeft();
    if (wait > 0) { showNameMsg("Slow down — you can post again in " + fmtWait(wait) + ".", false); return; }
    _replying = true;
    ensureIdentity().then((idn) => {
        if (!idn) { _replying = false; return; }
        const fields = { name: idn.name, nameKey: idn.key, text: text.slice(0, 500), parentId: rootId };
        if (target && target.toId) fields.replyTo = target.toId;
        if (target && target.toUid) fields.replyToUid = target.toUid;
        postNode(fields)
            .then(() => { _expanded.add(rootId); showNameMsg("", true); if (onDone) onDone(); })
            .catch((err) => {
                console.error("[comment] reply failed:", err);
                const perm = /permission|denied/i.test(String(err && err.message));
                showNameMsg(perm
                    ? "Couldn't post — you may be posting too fast, or be restricted."
                    : "Couldn't post — check your connection and try again.", false);
            })
            .finally(() => { _replying = false; });
    });
}

// Author deletes their own comment (+ their own replies under it). The admin
// can delete anyone's -- the rules allow the owner uid to remove any node.
window.deleteComment = function deleteComment(id) {
    if (!id) return;
    const c = (_lastList || []).find((x) => x.id === id);
    const mine = c && c.userId === userID;
    (_lastList || []).forEach((r) => {
        if (r.parentId === id && (r.userId === userID || isOwner())) window.deleteComment(r.id);
    });
    remove(ref(database, `comments/${GAME_ID}/${id}`)).catch((err) => console.error("[comment] delete failed:", err));
    if (userID && mine) remove(ref(database, `userComments/${userID}/${GAME_ID}/${id}`)).catch(() => {});
};

window.editComment = function editComment(id, newText) {
    if (!id || !newText || _banned) return;
    const nodeRef = ref(database, `comments/${GAME_ID}/${id}`);
    Promise.all([get(nodeRef), loadFilter()]).then(([snap]) => {
        const c = snap.val();
        if (!c || c.userId !== userID) return;
        const patch = { text: newText.slice(0, 500), editedAt: Date.now() };
        if (!isAdmin() && isSevere(_filter, patch.text, c.name)) patch.hidden = true;
        update(nodeRef, patch)
            .catch((err) => console.error("[comment] edit failed:", err));
    });
};

function react(id, kind) {
    if (!id) return;
    if (!userID) { console.warn("[comment] not signed in yet"); return; }
    const nodeRef = ref(database, `comments/${GAME_ID}/${id}`);
    get(nodeRef).then((snap) => {
        const c = snap.val();
        if (!c) return;
        if (c.userId && c.userId === userID) return;
        const likedBy = c.likedBy || {};
        const dislikedBy = c.dislikedBy || {};
        let likes = c.likes || 0, dislikes = c.dislikes || 0;
        if (kind === "like") {
            if (likedBy[userID]) { delete likedBy[userID]; likes--; }
            else { likedBy[userID] = true; likes++; if (dislikedBy[userID]) { delete dislikedBy[userID]; dislikes--; } }
        } else {
            if (dislikedBy[userID]) { delete dislikedBy[userID]; dislikes--; }
            else { dislikedBy[userID] = true; dislikes++; if (likedBy[userID]) { delete likedBy[userID]; likes--; } }
        }
        update(nodeRef, {
            likes: Math.max(0, likes),
            dislikes: Math.max(0, dislikes),
            likedBy: Object.keys(likedBy).length ? likedBy : null,
            dislikedBy: Object.keys(dislikedBy).length ? dislikedBy : null
        }).catch((err) => console.error("[comment] react failed:", err));
    });
}
window.toggleCommentLike = (id) => react(id, "like");
window.toggleCommentDislike = (id) => react(id, "dislike");

// ---------------------------------------------------------------------------
// 6. Rendering
// ---------------------------------------------------------------------------
const REPLY_COLLAPSE_THRESHOLD = 3;   // >= this many replies collapse behind "View N replies"
let _prevMap = {};
let _lastList = [];
const _expanded = new Set();   // root ids whose replies are shown

function escapeHtml(s) {
    return String(s || "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/\n/g, "<br>");
}
function avatarColor(name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
    /* 28%, not 45%. The letter on top is white, and white on hsl(h,62%,45%)
       runs from 10:1 down to 2.07:1 depending where the name's hash lands the
       hue -- yellows and greens were unreadable. Sweeping all 360 hues, 28%
       is the lightest value at which every one of them still clears 4.5:1
       (worst case 4.96). */
    return `hsl(${h}, 62%, 28%)`;
}
const ADMIN_AVATAR = "https://unblockedgames88.gitlab.io/assets/images/ubg88.png";

// Cosmetic-only badge/avatar/name-colour for specific usernames. Data lives
// in RTDB `badges/<nameKey> = { badge, avatar, color }` (console-edited,
// .write:false). Purely visual -- no permission change, still hits the same
// rules. `admin ubg88` is built in; everything else comes from `_badges`.
let _badges = {};
function safeColor(v) {
    v = String(v || "").trim();
    /* Only used for colours coming from RTDB `badges`, which stay literals --
       the built-in admin style sets its own var() and never passes through
       here. Widening this to accept var() would let a console-edited badge
       inject arbitrary CSS into a style attribute. */
    return /^#[0-9a-fA-F]{3,8}$/.test(v) || /^[a-z]{3,20}$/.test(v) ? v : "";
}
function safeUrl(v) {
    v = String(v || "").trim();
    return /^https:\/\/[^\s"'<>]+$/.test(v) ? v : "";
}
function customStyleFor(c) {
    const key = c.nameKey || nameKeyOf(c.name);
    /* A CSS variable, not a literal: this colour is written into an inline
       style attribute, so it cannot be themed from a stylesheet afterwards.
       #ec6090 measured 2.66:1 against the light theme's comment card. */
    if (key === ADMIN_NAMEKEY) return { badge: "Admin", avatar: ADMIN_AVATAR, color: "var(--ubg-accent-strong)" };
    const b = _badges[key];
    if (b && typeof b === "object") {
        return {
            badge: String(b.badge || "").slice(0, 16),
            avatar: safeUrl(b.avatar),
            color: safeColor(b.color)
        };
    }
    return null;
}
function timeAgo(ts) {
    const d = Date.now() - (ts || 0);
    const s = Math.floor(d / 1000);
    if (s < 45) return "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return m + "m ago";
    const h = Math.floor(m / 60);
    if (h < 24) return h + "h ago";
    const days = Math.floor(h / 24);
    if (days < 7) return days + "d ago";
    return new Date(ts).toLocaleDateString();
}

function reactionSig(c) {
    return [
        c.likes || 0, c.dislikes || 0, c.text, c.name, c.editedAt || 0,
        !!(c.likedBy && userID && c.likedBy[userID]),
        !!(c.dislikedBy && userID && c.dislikedBy[userID]),
        // pin state and pin rights both change what this node renders, so
        // they belong in the key the reconciler diffs on -- without them a
        // pin would not appear until something else forced a rebuild.
        _pinnedCid === c.id,
        canPin(),
        isOwner(),
        !!c.hidden
    ].join("|");
}

function buildCommentElement(c, isReply) {
    const el = document.createElement("div");
    el.className = "comment-item" + (isReply ? " comment-item-reply" : "");
    el.dataset.id = c.id;
    el.id = "c-" + c.id; // just a DOM id so getElementById can find it; not put in the URL
    const letter = (c.name || "?").trim().charAt(0).toUpperCase() || "?";
    const liked = c.likedBy && userID && c.likedBy[userID];
    const disliked = c.dislikedBy && userID && c.dislikedBy[userID];
    const isMine = c.userId && userID && c.userId === userID;
    const canDelete = isMine || isOwner();
    const dis = isMine ? " is-disabled" : "";
    const mineTip = isMine ? ' title="You can\'t react to your own comment"' : "";
    const editedMark = c.editedAt ? ' <span class="comment-edited">(edited)</span>' : "";
    // Only a root comment can be pinned -- a reply hoisted out of its thread
    // would lose the comment it is answering.
    const isPinned = !isReply && _pinnedCid === c.id;
    const showPin = !isReply && canPin();
    const pinnedTag = (isPinned ? ' <span class="comment-pinned-tag">Pinned</span>' : "") +
        // only the admin is told; the author must not learn it was held back
        (c.hidden && isOwner() && !isMine ? ' <span class="comment-hidden-tag" title="Hidden from visitors until approved in the admin panel">Hidden</span>' : "");
    const cs = customStyleFor(c);
    const avatarHtml = (cs && cs.avatar)
        ? `<div class="comment-avatar comment-avatar-custom"${cs.color ? ` style="color:${cs.color}"` : ""}><img src="${cs.avatar}" alt=""></div>`
        : `<div class="comment-avatar" style="background:${avatarColor(c.name || "?")}">${escapeHtml(letter)}</div>`;
    const nameStyle = (cs && cs.color) ? ` style="color:${cs.color}"` : "";
    const badgeHtml = (cs && cs.badge)
        ? ` <span class="comment-badge"${cs.color ? ` style="background:${cs.color}"` : ""}>${escapeHtml(cs.badge)}</span>`
        : "";

    el.innerHTML = `
        ${avatarHtml}
        <div class="comment-body">
            <div class="comment-meta">
                <span class="comment-name"${nameStyle}>${escapeHtml(c.name || "Anonymous")}</span>${badgeHtml}
                <span class="comment-time">${timeAgo(c.ts)}${editedMark}</span>${pinnedTag}
            </div>
            <div class="comment-text">${escapeHtml(c.text)}</div>
            <div class="comment-reactions">
                <button class="cmt-react-btn${liked ? " react-liked" : ""}${dis}" data-act="like"${mineTip}>
                    <i class="fa-solid fa-thumbs-up"></i><span>${c.likes || 0}</span>
                </button>
                <button class="cmt-react-btn${disliked ? " react-disliked" : ""}${dis}" data-act="dislike"${mineTip}>
                    <i class="fa-solid fa-thumbs-down"></i><span>${c.dislikes || 0}</span>
                </button>
                <button class="comment-reply-btn" data-act="reply">Reply</button>
                ${isMine ? '<button class="comment-edit" data-act="edit">Edit</button>' : ""}
                ${canDelete ? '<button class="comment-delete" data-act="delete">Delete</button>' : ""}
                ${showPin ? `<button class="comment-pin${isPinned ? " is-pinned" : ""}" data-act="pin">${isPinned ? "Unpin" : "Pin"}</button>` : ""}
            </div>
        </div>`;

    if (!isMine) {
        el.querySelector('[data-act="like"]').addEventListener("click", () => window.toggleCommentLike(c.id));
        el.querySelector('[data-act="dislike"]').addEventListener("click", () => window.toggleCommentDislike(c.id));
    }
    const del = el.querySelector('[data-act="delete"]');
    if (del) del.addEventListener("click", () => {
        if (!isMine && !confirm("Delete this comment by " + (c.name || "Anonymous") + "?")) return;
        window.deleteComment(c.id);
    });
    const edit = el.querySelector('[data-act="edit"]');
    if (edit) edit.addEventListener("click", () => startInlineEdit(el, c));
    const pin = el.querySelector('[data-act="pin"]');
    if (pin) pin.addEventListener("click", () => window.togglePinComment(c.id));
    el.querySelector('[data-act="reply"]').addEventListener("click", () => {
        const rootId = c.parentId || c.id;
        const thread = document.querySelector(`.comment-thread[data-root-id="${rootId}"]`);
        // answering this exact comment -- could be the root or a reply
        const target = { toId: c.id, toUid: c.userId || "" };
        // "@name " only when replying to someone else's reply -- not the root,
        // and not your own comment/reply
        const mine = c.userId && userID && c.userId === userID;
        const prefill = (c.parentId && !mine) ? "@" + (c.name || "") + " " : "";
        if (thread) openReplyForm(thread, rootId, prefill, target);
    });
    return el;
}

function startInlineEdit(el, c) {
    if (el.querySelector(".comment-edit-box")) return;
    const textDiv = el.querySelector(".comment-text");
    const reactions = el.querySelector(".comment-reactions");
    textDiv.hidden = true;
    reactions.hidden = true;
    const box = document.createElement("div");
    box.className = "comment-edit-box";
    box.innerHTML = `
        <textarea class="comment-edit-input" maxlength="500"></textarea>
        <div class="comment-edit-actions">
            <button class="btn-cmt-save">Save</button>
            <button class="btn-cmt-cancel">Cancel</button>
        </div>`;
    box.querySelector(".comment-edit-input").value = c.text || "";
    textDiv.after(box);
    const ta = box.querySelector(".comment-edit-input");
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    function close() { box.remove(); textDiv.hidden = false; reactions.hidden = false; }
    box.querySelector(".btn-cmt-cancel").addEventListener("click", close);
    box.querySelector(".btn-cmt-save").addEventListener("click", () => {
        const next = ta.value.trim();
        if (!next) { ta.focus(); return; }
        if (next === (c.text || "")) { close(); return; }
        window.editComment(c.id, next);
        close();
    });
}

// ---- reply form -----------------------------------------------------------
function openReplyForm(threadEl, rootId, prefill, target) {
    const slot = threadEl.querySelector(".comment-reply-form-slot");
    if (!slot) return;
    _expanded.add(rootId);
    applyCollapseState(threadEl, rootId);
    prefill = prefill || "";
    let box = slot.querySelector(".comment-reply-box");
    if (box) {
        const ta = box.querySelector("textarea");
        // swap the leading "@name " mention: drop the previous one, add the new
        // one -> only ever one @mention, always the person last clicked.
        const oldPrefill = box._prefill || "";
        if (oldPrefill && ta.value.startsWith(oldPrefill)) {
            ta.value = ta.value.slice(oldPrefill.length);
        }
        if (prefill && !ta.value.startsWith(prefill)) ta.value = prefill + ta.value;
        box._prefill = prefill;
        box._target = target;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
        return;
    }
    box = document.createElement("div");
    box.className = "comment-reply-box";
    box._target = target;
    box._prefill = prefill;
    box.innerHTML = `
        <textarea class="comment-reply-input" maxlength="500" placeholder="Write a reply..."></textarea>
        <div class="comment-reply-actions">
            <button class="btn-cmt-save btn-reply-post">Reply</button>
            <button class="btn-cmt-cancel btn-reply-cancel">Cancel</button>
        </div>`;
    slot.appendChild(box);
    const ta = box.querySelector("textarea");
    ta.value = prefill;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    requestAnimationFrame(() => box.classList.add("is-open"));

    function close() { box.classList.remove("is-open"); setTimeout(() => box.remove(), 180); }
    box.querySelector(".btn-reply-cancel").addEventListener("click", close);
    box.querySelector(".btn-reply-post").addEventListener("click", () => {
        const t = ta.value.trim();
        if (!t) { ta.focus(); return; }
        submitReply(rootId, t, close, box._target || target);
    });
    ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); box.querySelector(".btn-reply-post").click(); }
        if (e.key === "Escape") close();
    });
}

function applyCollapseState(threadEl, rootId) {
    const wrap = threadEl.querySelector(".comment-replies");
    if (!wrap) return;
    const listEl = wrap.querySelector(".comment-reply-list");
    const toggle = wrap.querySelector(".comment-replies-toggle");
    const count = listEl ? listEl.children.length : 0;
    const collapsible = count >= REPLY_COLLAPSE_THRESHOLD;
    const open = _expanded.has(rootId) || !collapsible;

    wrap.classList.toggle("has-replies", count > 0);
    toggle.hidden = !collapsible;
    toggle.textContent = open
        ? "Hide replies"
        : `View ${count} ${count === 1 ? "reply" : "replies"}`;
    toggle.classList.toggle("is-open", open);
    listEl.classList.toggle("is-collapsed", collapsible && !open);
    // no inner scroll box -- an expanded reply list just grows to its
    // natural height; the ONE outer .comment-list scroll box handles it.
}

// ---- main render ---------------------------------------------------------
function renderComments(fullList) {
    _lastList = fullList;
    // Held-back comments (hidden: true) are skipped for everyone except
    // their own author -- who sees them as normal -- and the admin.
    const list = fullList.filter((c) => !c.hidden || (userID && c.userId === userID) || isOwner());
    const listEl = document.getElementById("cmtList");
    const countEl = document.getElementById("cmtCount");
    if (!listEl) return;
    if (countEl) countEl.textContent = list.length;

    const byId = {};
    list.forEach((c) => { byId[c.id] = c; });
    const roots = list.filter((c) => !c.parentId).sort((a, b) => (b.ts || 0) - (a.ts || 0));
    // Hoist the pinned root. A pin whose comment has since been deleted just
    // finds nothing here and the list renders normally -- no need to repair
    // the stored pin from every visitor's browser.
    if (_pinnedCid) {
        const pi = roots.findIndex((c) => c.id === _pinnedCid);
        if (pi > 0) roots.unshift(roots.splice(pi, 1)[0]);
    }
    const repliesByRoot = {};
    list.forEach((c) => {
        if (c.parentId && byId[c.parentId]) {
            (repliesByRoot[c.parentId] = repliesByRoot[c.parentId] || []).push(c);
        }
    });
    Object.keys(repliesByRoot).forEach((k) =>
        repliesByRoot[k].sort((a, b) => (a.ts || 0) - (b.ts || 0)));

    if (!roots.length) {
        listEl.innerHTML = '<p class="comment-empty">No comments yet. Be the first to say something!</p>';
        _prevMap = {};
        return;
    }
    if (listEl.querySelector(".comment-empty")) listEl.innerHTML = "";

    const keepThreads = {};
    roots.forEach((root) => { keepThreads[root.id] = true; });
    Array.from(listEl.querySelectorAll(".comment-thread")).forEach((t) => {
        if (!keepThreads[t.dataset.rootId]) t.remove();
    });

    roots.forEach((root, idx) => {
        let thread = listEl.querySelector(`.comment-thread[data-root-id="${root.id}"]`);
        if (!thread) {
            thread = document.createElement("div");
            thread.className = "comment-thread";
            thread.dataset.rootId = root.id;
            thread.innerHTML = `
                <div class="comment-thread-root"></div>
                <div class="comment-replies">
                    <button type="button" class="comment-replies-toggle" hidden></button>
                    <div class="comment-reply-list"></div>
                    <div class="comment-reply-form-slot"></div>
                </div>`;
            thread.querySelector(".comment-replies-toggle").addEventListener("click", () => {
                if (_expanded.has(root.id)) _expanded.delete(root.id);
                else _expanded.add(root.id);
                applyCollapseState(thread, root.id);
            });
        }
        if (listEl.children[idx] !== thread) {
            listEl.insertBefore(thread, listEl.children[idx] || null);
        }
        thread.classList.toggle("is-pinned-thread", root.id === _pinnedCid);

        // root comment
        const rootSlot = thread.querySelector(".comment-thread-root");
        reconcileItem(rootSlot, root, false);

        // replies
        const replyListEl = thread.querySelector(".comment-reply-list");
        const replies = repliesByRoot[root.id] || [];
        const keepReplies = {};
        replies.forEach((r) => { keepReplies[r.id] = true; });
        Array.from(replyListEl.children).forEach((n) => {
            if (!keepReplies[n.dataset.id]) n.remove();
        });
        replies.forEach((r, ri) => {
            let node = replyListEl.querySelector(`.comment-item[data-id="${r.id}"]`);
            const sig = reactionSig(r);
            if (node) {
                if (!node.querySelector(".comment-edit-box") && _prevMap[r.id] !== sig) {
                    node.replaceWith(buildCommentElement(r, true));
                }
            } else {
                node = buildCommentElement(r, true);
                replyListEl.insertBefore(node, replyListEl.children[ri] || null);
            }
            _prevMap[r.id] = sig;
        });

        applyCollapseState(thread, root.id);
    });

    // prune _prevMap
    const alive = {};
    list.forEach((c) => { alive[c.id] = true; });
    Object.keys(_prevMap).forEach((k) => { if (!alive[k]) delete _prevMap[k]; });

    // the list is a bounded scroll box (max-height in comment.css); it only
    // actually shows a scrollbar once its content overflows
    listEl.classList.add("is-scroll");
}

// ── Jump to a comment from a notification toast ───────────────────────────
// The toast stores  sessionStorage['ubg88_cmt_scroll'] = "<game>|<id>"  and
// navigates to the plain game URL (never touches the address bar). We poll
// for that comment element until it renders, then expand its thread, scroll
// it to centre (a few times, because a still-loading page shifts layout),
// and flash it. Works both same-page (via the ubg88-cmt-scroll event) and
// after a cross-page navigation.
function jumpToComment(id, fromHash) {
    if (!id) return;
    activateComments(); // the target can't render until the list is loaded
    ensureExtra(id);    // it may be older than the loaded pages
    try { sessionStorage.removeItem("ubg88_cmt_scroll"); } catch (e) {}
    let tries = 0;
    const find = setInterval(() => {
        tries++;
        const target = document.getElementById("c-" + id);
        if (!target) { if (tries > 45) clearInterval(find); return; } // ~14s then give up
        clearInterval(find);
        if (fromHash) {
            try {
                const url = new URL(location.href);
                url.hash = "";
                url.searchParams.delete("cmtScroll");
                history.replaceState(null, "", url.pathname + url.search);
            } catch (e) {}
        }
        const thread = target.closest(".comment-thread");
        if (thread && thread.dataset.rootId) {
            _expanded.add(thread.dataset.rootId);
            applyCollapseState(thread, thread.dataset.rootId);
        }
        let n = 0;
        const scroll = setInterval(() => {
            target.scrollIntoView({ behavior: n === 0 ? "smooth" : "auto", block: "center" });
            if (++n >= 5) clearInterval(scroll);
        }, 260);
        target.classList.add("comment-hilite");
        setTimeout(() => target.classList.remove("comment-hilite"), 3000);
    }, 300);
}

function jumpFromStoredTarget() {
    let id = null, fromHash = false;
    try {
        const raw = sessionStorage.getItem("ubg88_cmt_scroll");
        if (raw) {
            const i = raw.indexOf("|");
            if (raw.slice(0, i) === GAME_ID) id = raw.slice(i + 1);
            else sessionStorage.removeItem("ubg88_cmt_scroll"); // meant for another game
        }
    } catch (e) {}
    if (!id) {
        // A notification toast opened in a brand-new tab (window.open) has
        // no sessionStorage from the tab that spawned it, so it falls back
        // to a ?cmtScroll=<id> query param instead.
        try {
            const q = new URLSearchParams(location.search).get("cmtScroll");
            if (q) {
                id = q;
                fromHash = true; // reuse the same "strip it from the URL" cleanup
            }
        } catch (e) {}
    }
    if (!id) {
        const m = (location.hash || "").match(/^#c-(.+)$/);
        if (m) { id = m[1]; fromHash = true; }
    }
    if (id) jumpToComment(id, fromHash);
}

// on load (covers a cross-page navigation) and on a same-page toast click
jumpFromStoredTarget();
window.addEventListener("ubg88-cmt-scroll", jumpFromStoredTarget);

function reconcileItem(slot, c, isReply) {
    let node = slot.firstElementChild;
    const sig = reactionSig(c);
    if (node && node.dataset.id === c.id) {
        if (!node.querySelector(".comment-edit-box") && _prevMap[c.id] !== sig) {
            node.replaceWith(buildCommentElement(c, isReply));
        }
    } else {
        slot.innerHTML = "";
        slot.appendChild(buildCommentElement(c, isReply));
    }
    _prevMap[c.id] = sig;
}

// Enter-to-post on the main box
document.addEventListener("keydown", (e) => {
    if (e.target && e.target.id === "cmtText" && e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        window.submitComment();
    }
});

// ---- Power Mode invite ------------------------------------------------------
// One line above the comment form inviting to the site's own Chrome extension
// (typing effects). Desktop Chrome / Chromebook only; never shown again once
// the extension is seen on the page (it adds <canvas data-power-mode> to
// <html> when a text box gets focus -- so it also disappears the moment an
// installed user clicks into the comment box) or after the visitor closes it.
(function pmInvite() {
    const KEY = "pm-installed", OFF = "pm-invite-off";
    const ua = navigator.userAgent;
    if (!/Chrome\//.test(ua) || /Edg\/|OPR\/|Mobile|Android|iPhone|iPad/.test(ua)) return;
    const has = () => { try { if (localStorage.getItem(KEY)) return true; } catch (e) {} return !!document.querySelector("html>[data-power-mode],html>[data-power-mode-hud]"); };
    try { if (Date.now() < +localStorage.getItem(OFF)) return; } catch (e) {}
    const form = document.querySelector(".comment-section .comment-form");
    if (!form || has()) return;
    const st = document.createElement("style");
    st.textContent = ".pm-invite{display:flex;align-items:center;gap:10px;margin:0 0 12px;padding:9px 12px;border-radius:12px;font-size:13.5px;line-height:1.4;" +
        "color:inherit;background:rgba(0,242,254,.07);border:1px dashed rgba(0,242,254,.4)}" +
        ".pm-invite>i{flex:0 0 auto;font-size:17px;color:#ec6090}.pm-invite span{flex:1;min-width:0;opacity:.92}" +
        ".pm-invite a{flex:0 0 auto;padding:6px 12px;border-radius:999px;font-weight:700;font-size:13px;text-decoration:none;white-space:nowrap;color:#fff;background:#ec6090}" +
        ".pm-invite a:hover{filter:brightness(1.08);color:#fff}" +
        ".pm-invite button{flex:0 0 auto;border:0;background:none;color:inherit;opacity:.55;font-size:18px;line-height:1;cursor:pointer;padding:0 2px}" +
        ".pm-invite button:hover{opacity:1}@media(max-width:575px){.pm-invite{flex-wrap:wrap}.pm-invite span{flex-basis:calc(100% - 40px)}}";
    document.head.appendChild(st);
    const box = document.createElement("div");
    box.className = "pm-invite";
    box.innerHTML = '<i class="fas fa-keyboard"></i><span><b>Make your typing explode!</b> Sparks, combos &amp; keyboard sounds while you write &ndash; Power Mode, our free Chrome extension.</span>' +
        '<a href="https://chromewebstore.google.com/detail/lbcdcpmnfabimjkoekbidiglmpneehmf?utm_source=ubg&amp;utm_medium=comment" target="_blank" rel="noopener">Add to Chrome</a>' +
        '<button type="button" aria-label="Close">&times;</button>';
    form.parentNode.insertBefore(box, form);
    const obs = new MutationObserver(() => { if (has()) gone(true); });
    function gone(installed) {
        try { if (installed) localStorage.setItem(KEY, "1"); else localStorage.setItem(OFF, String(Date.now() + 30 * 864e5)); } catch (e) {}
        box.remove(); obs.disconnect();
    }
    box.querySelector("button").onclick = () => gone(false);
    obs.observe(document.documentElement, { childList: true });
})();
