/* ============================================================================
   settings.js -- injects the gear button and the Settings drawer, plus the
   session play timer and the 5-minute suggestion card. Pairs with
   css/settings.css.

   IMPORTANT -- this file does NOT apply the saved settings on load.
   That job belongs to js/settings-boot.js, loaded as a synchronous
   <script src> in each page's <head>. This file is loaded at the end of
   <body> like the site's other scripts, which is far too late:
   first-contentful-paint happens before it runs, so a visitor who chose
   Light would see a flash of the dark background on every page load. The
   boot script sets the attributes before the first paint; this file only
   builds the UI and handles clicks afterwards.

   The line to keep in <head> of every page (see game/1v1-lol.html) -- no
   defer, no async:

     <script src="https://unblockedgames88.gitlab.io/assets/js/settings-boot.js?v=b1"></script>

   Storage: ONE key holding the preferences, so the head snippet is a single
   read and the options can never drift out of sync with each other.
       localStorage["app_settings_v1"]
         = {"theme":"dark","theater":"off","suggest":"on","pointer":"granny"}
       "pointer" = mouse cursor (game-icon cursors, 11/2026). Older records may
       still carry "cursor"/"cursorColor"/"trail" from the removed wand cursor
       + mouse trail; they are ignored, so everyone starts on the new default.

   The play timer lives in a SECOND key on purpose. It is session state, not a
   preference: it is rewritten every few seconds, it is reset by a long gap,
   and it must never end up in the <head> snippet's hot path.
       localStorage["ubg88_session_v1"]
         = {"activeMs":123456,"lastSeen":1758...,"nextPopupAt":600000,
            "shown":{"slope":1,"hobo":1}}

   The card stops glowing after a couple of seconds and, 2 minutes after it
   appears (not while the mouse is on it), folds into the small bubble -- same
   as Funny School (user 20/11/2026). The bubble brings it back.

   Every localStorage access is wrapped in try/catch -- in a private window, or
   with site data blocked, even *reading* it throws, and an uncaught throw here
   would take the rest of the page's scripts down with it.
   ========================================================================= */

(function () {
    "use strict";

    var KEY = "app_settings_v1";
    var SESSION_KEY = "ubg88_session_v1";

    /* Shared with search.js, which fetches and caches the same catalogue.
       Reusing its key means the suggestion card usually costs no request. */
    var GAMES_URL = "https://unblockedgames88.gitlab.io/assets/json/allGames.json";
    var GAMES_CACHE_KEY = "ubg88_games_cache_v1";
    var DISCORD_URL = "https://discord.gg/rU3GTeuxPv";

    var POPUP_AFTER_MS = 5 * 60 * 1000;    // 5 minutes of ACTIVE play
    var SESSION_GAP_MS = 30 * 60 * 1000;   // no activity this long = new session
    var TICK_MS = 1000;
    var SUGGEST_COUNT = 6;   // a 3 x 2 grid (was 3, one row)
    /* Same pool the homepage's "Popular Games" row draws from
       (loadallgames.js:60), so the card suggests what is actually being
       played rather than a hand-set flag. */
    var POPULAR_POOL = 240;

    var DEFAULTS = {
        theme: "dark",
        theater: "off",
        suggest: "on",       /* the 5-minute card, on unless switched off */
        pointer: "granny"    /* this site's own cursor */
    };

    /* Images live in /assets/images/cursors/cursor-<id>.png; settings-boot.js
       and apply() set --site-cursor from the id, so adding a cursor = adding
       the image + a line here. Order = the picker (default first, then the
       site's most-played games from playCounts, then the extras). */
    var CURSORS = [
        { id: "granny", label: "Granny" },
        { id: "brotato", label: "Brotato" },
        { id: "retrobowl", label: "Retro Bowl" },
        { id: "bitlife", label: "BitLife" },
        { id: "gladihoppers", label: "Gladihoppers" },
        { id: "eaglercraft", label: "Eaglercraft" },
        { id: "hollowknight", label: "Hollow Knight" },
        { id: "polytrack", label: "PolyTrack" },
        { id: "geometry", label: "Geo Dash" },
        { id: "ragdollarchers", label: "Ragdoll Archers" },
        { id: "aquapark", label: "Aquapark" },
        { id: "spacewaves", label: "Space Waves" },
        { id: "ragdollhit", label: "Ragdoll Hit" },
        { id: "leveldevil", label: "Level Devil" },
        { id: "footballbros", label: "Football Bros" },
        { id: "waverider", label: "Wave Rider" },
        { id: "getyoked", label: "Get Yoked" },
        { id: "kartbros", label: "Kart Bros" },
        { id: "escaperoad", label: "Escape Road" },
        { id: "twovtwo", label: "2v2.io" },
        { id: "kickthebuddy", label: "Kick the Buddy" },
        { id: "baldi", label: "Baldi" },
        { id: "amongus", label: "Among Us" },
        { id: "freddy", label: "Freddy" },
        { id: "brainrot", label: "Brainrot" },
        { id: "chillguy", label: "Chill Guy" },
        { id: "classic", label: "Classic" },
        { id: "system", label: "System" }
    ];

    /* `bg` is only used to keep the <meta name="theme-color"> tag in step
       with the page; the palettes themselves live in settings.css. */
    var THEMES = [
        { id: "dark",  label: "Dark",  bg: "#100d28" },
        { id: "light", label: "Light", bg: "#f4f5fa" }
    ];

    var GEAR_SVG =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
        '<circle cx="12" cy="12" r="3.2"/>' +
        '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' +
        "</svg>";

    function has(list, prop, val) {
        for (var i = 0; i < list.length; i++) {
            if (list[i][prop] === val) return true;
        }
        return false;
    }

    /* ---------------------------------------------------------- preferences */

    function read() {
        var s = {};
        try {
            s = JSON.parse(localStorage.getItem(KEY)) || {};
        } catch (e) {
            s = {};
        }
        if (typeof s !== "object" || s === null) s = {};
        return {
            theme: has(THEMES, "id", s.theme) ? s.theme : DEFAULTS.theme,
            theater: s.theater === "on" ? "on" : "off",
            /* default ON: only an explicit "off" turns it off, so a record
               written before this option existed keeps the card. */
            suggest: s.suggest === "off" ? "off" : "on",
            /* boot picked a random one; if storage is blocked, keep what it drew */
            pointer: has(CURSORS, "id", s.pointer) ? s.pointer
                : (has(CURSORS, "id", document.documentElement.getAttribute("data-cursor"))
                    ? document.documentElement.getAttribute("data-cursor") : DEFAULTS.pointer)
        };
    }

    function write(s) {
        try {
            localStorage.setItem(KEY, JSON.stringify(s));
        } catch (e) {
            /* Private window / blocked storage: the option still applies for
               this page view, it just will not survive a reload. */
        }
    }

    /* Applies to <html>, exactly like the head snippet does -- same attributes,
       same custom property, so the two can never disagree. */
    function apply(s) {
        var d = document.documentElement;
        d.setAttribute("data-theme", s.theme);
        d.style.colorScheme = s.theme;
        d.setAttribute("data-theater", s.theater);
        d.setAttribute("data-cursor", s.pointer);
        if (s.pointer === "system") d.style.removeProperty("--site-cursor");
        else d.style.setProperty("--site-cursor", "url(/assets/images/cursors/cursor-" + s.pointer + ".png)");
        /* leftovers from the removed wand/dot cursor (older settings-boot.js) */
        d.removeAttribute("data-cursor-color");
        d.style.removeProperty("--cursor-color");

        /* Keep the browser UI (address bar on mobile) in step with the page. */
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) {
            for (var i = 0; i < THEMES.length; i++) {
                if (THEMES[i].id === s.theme) { meta.setAttribute("content", THEMES[i].bg); break; }
            }
        }
    }

    /* ------------------------------------------------------- session timer */

    function readSession() {
        var s = null;
        try {
            s = JSON.parse(localStorage.getItem(SESSION_KEY));
        } catch (e) {
            s = null;
        }
        var now = Date.now();
        if (!s || typeof s !== "object" ||
            typeof s.activeMs !== "number" || typeof s.lastSeen !== "number" ||
            s.activeMs < 0 || now - s.lastSeen > SESSION_GAP_MS) {
            /* No session yet, corrupt data, or the visitor has been away long
               enough that this counts as a fresh sitting. */
            return { activeMs: 0, lastSeen: now, nextPopupAt: POPUP_AFTER_MS, shown: {} };
        }
        /* nextPopupAt is the activeMs the card is due at. It replaced a
           popupShown boolean when the card went from once-per-session to
           every POPUP_AFTER_MS; a record written by the old build has the
           boolean and no number, so carry it over rather than firing the card
           immediately at whatever the visitor's total happens to be. */
        var next = s.nextPopupAt;
        if (typeof next !== "number") {
            next = (s.popupShown === true)
                ? s.activeMs + POPUP_AFTER_MS
                : POPUP_AFTER_MS;
        }
        return {
            activeMs: s.activeMs, lastSeen: now, nextPopupAt: next,
            /* which games have already been suggested this session, so the
               next card picks different ones */
            shown: (s.shown && typeof s.shown === "object") ? s.shown : {}
        };
    }

    function writeSession(s) {
        try {
            localStorage.setItem(SESSION_KEY, JSON.stringify(s));
        } catch (e) {}
    }

    /* "180 minutes" is arithmetic the reader should not have to do. Past the
       hour this says "3 hours" / "1 hour 5 minutes" instead. Singulars are
       spelled out because "1 hours" on an English page looks like a bug. */
    function formatPlayed(mins) {
        if (mins < 60) return mins + (mins === 1 ? " minute" : " minutes");
        var h = Math.floor(mins / 60);
        var m = mins % 60;
        var hs = h + (h === 1 ? " hour" : " hours");
        if (!m) return hs;
        return hs + " " + m + (m === 1 ? " minute" : " minutes");
    }

    function formatDuration(ms) {
        var total = Math.floor(ms / 1000);
        var h = Math.floor(total / 3600);
        var m = Math.floor((total % 3600) / 60);
        var sec = total % 60;
        var pad = function (n) { return n < 10 ? "0" + n : String(n); };
        return h > 0 ? h + ":" + pad(m) + ":" + pad(sec) : m + ":" + pad(sec);
    }

    /* ------------------------------------------------------------------- UI */

    var state = read();
    var session = readSession();
    var btn, overlay, panel, closeBtn, timerValue;
    var tickHandle = null;
    var lastTickAt = Date.now();

    function segGroup(label, name, options, hint) {
        var html = '<span class="ubg-set-label" id="ubg-lbl-' + name + '">' + label + "</span>" +
            '<div class="ubg-seg" role="group" aria-labelledby="ubg-lbl-' + name + '">';
        for (var i = 0; i < options.length; i++) {
            html += '<button type="button" data-set="' + name + '" data-val="' + options[i].id +
                '" aria-pressed="false">' + options[i].label + "</button>";
        }
        html += "</div>";
        if (hint) html += '<p class="ubg-set-hint">' + hint + "</p>";
        return html;
    }

    function cursorGroup() {
        var html = '<span class="ubg-set-label" id="ubg-lbl-pointer">Mouse cursor</span>' +
            '<div class="ubg-cursors" role="group" aria-labelledby="ubg-lbl-pointer">';
        for (var i = 0; i < CURSORS.length; i++) {
            var c = CURSORS[i];
            html += '<button type="button" data-set="pointer" data-val="' + c.id +
                '" aria-pressed="false" title="' + c.label + '">' +
                (c.id === "system"
                    ? '<span class="ubg-cur-sys" aria-hidden="true">OS</span>'
                    : '<img src="/assets/images/cursors/cursor-' + c.id + '.png" alt="" width="32" height="32">') +
                '<span class="ubg-cur-name">' + c.label + "</span></button>";
        }
        return html + "</div>" +
            '<p class="ubg-set-hint">Everyone starts with a random game cursor. Pick any you like, or System for your normal mouse.</p>';
    }

    /* An actual clock face rather than a bar: the hands make the panel feel
       live at a glance, and the ring around the outside carries the second
       piece of information (how far through to the next suggestion) without
       needing a second control. viewBox is 100x100 so every number below is
       a percentage of the dial and it scales to any rendered size.
       r=45 ring -> circumference 2*pi*45 = 282.74, which renderTimer() uses
       for the dash offset. */
    function clockSvg() {
        var ticks = "";
        for (var i = 0; i < 60; i++) {
            var major = i % 5 === 0;
            var a = (i / 60) * 2 * Math.PI;
            var r1 = major ? 30.5 : 33.5;
            var r2 = 36;
            ticks += '<line class="' + (major ? "ubg-tick ubg-tick-major" : "ubg-tick") + '"' +
                ' x1="' + (50 + r1 * Math.sin(a)).toFixed(2) + '"' +
                ' y1="' + (50 - r1 * Math.cos(a)).toFixed(2) + '"' +
                ' x2="' + (50 + r2 * Math.sin(a)).toFixed(2) + '"' +
                ' y2="' + (50 - r2 * Math.cos(a)).toFixed(2) + '"/>';
        }
        return '' +
            '<div class="ubg-clock">' +
                '<svg viewBox="0 0 100 100" aria-hidden="true">' +
                    '<circle class="ubg-clock-ring-track" cx="50" cy="50" r="45"/>' +
                    '<circle class="ubg-clock-ring" id="ubgClockRing" cx="50" cy="50" r="45"/>' +
                    '<circle class="ubg-clock-face" cx="50" cy="50" r="39"/>' +
                    '<g class="ubg-clock-ticks">' + ticks + "</g>" +
                    '<line class="ubg-hand ubg-hand-h" id="ubgHandH" x1="50" y1="50" x2="50" y2="30"/>' +
                    '<line class="ubg-hand ubg-hand-m" id="ubgHandM" x1="50" y1="50" x2="50" y2="20"/>' +
                    '<line class="ubg-hand ubg-hand-s" id="ubgHandS" x1="50" y1="54" x2="50" y2="17"/>' +
                    '<circle class="ubg-clock-pin" cx="50" cy="50" r="3"/>' +
                "</svg>" +
            "</div>";
    }

    function build() {
        var nav = document.querySelector(".header-area .main-nav");
        if (!nav || document.querySelector(".ubg-settings-btn")) return;

        /* --- gear button. Injected rather than added to all 493 game pages by
               hand; the flex `order` in settings.css puts it between the search
               box and the nav links in both layouts. --- */
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ubg-settings-btn";
        btn.setAttribute("aria-label", "Settings");
        btn.setAttribute("aria-expanded", "false");
        btn.setAttribute("aria-controls", "ubgSettingsPanel");
        btn.innerHTML = GEAR_SVG;
        nav.appendChild(btn);

        /* --- overlay + drawer --- */
        overlay = document.createElement("div");
        overlay.className = "ubg-settings-overlay";

        panel = document.createElement("div");
        panel.className = "ubg-settings-panel";
        panel.id = "ubgSettingsPanel";
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-modal", "true");
        panel.setAttribute("aria-labelledby", "ubgSettingsTitle");

        panel.innerHTML =
            '<div class="ubg-settings-head">' +
                '<h2 class="ubg-settings-title" id="ubgSettingsTitle">Settings</h2>' +
                '<button type="button" class="ubg-settings-close" aria-label="Close settings">&#10005;</button>' +
            "</div>" +
            '<div class="ubg-settings-body">' +
                '<div class="ubg-set-group">' +
                    segGroup("Theme", "theme", THEMES) +
                "</div>" +
                '<div class="ubg-set-group">' +
                    cursorGroup() +
                "</div>" +
                '<div class="ubg-set-group" id="ubgTheaterGroup">' +
                    segGroup("Theater mode", "theater",
                        [{ id: "off", label: "Off" }, { id: "on", label: "On" }],
                        "Dims the page around the game so only the game stands out. Applies on game pages.") +
                "</div>" +
                '<div class="ubg-set-group">' +
                    segGroup("Game suggestions", "suggest",
                        [{ id: "on", label: "On" }, { id: "off", label: "Off" }],
                        "Every 5 minutes, a small card in the bottom-right corner " +
                        "suggests " + SUGGEST_COUNT + " popular games. It never pauses or covers your game.") +
                "</div>" +
                '<span class="ubg-set-label">This session</span>' +
                '<div class="ubg-session">' +
                    clockSvg() +
                    '<div class="ubg-session-meta">' +
                        '<span class="ubg-session-label">Time played</span>' +
                        '<span class="ubg-session-value" id="ubgSessionValue">0:00</span>' +
                        '<span class="ubg-session-next" id="ubgSessionNext"></span>' +
                    "</div>" +
                "</div>" +
            "</div>";

        document.body.appendChild(overlay);
        document.body.appendChild(panel);

        closeBtn = panel.querySelector(".ubg-settings-close");
        timerValue = panel.querySelector("#ubgSessionValue");

        btn.addEventListener("click", function () {
            if (panel.classList.contains("is-open")) close(); else open();
        });
        closeBtn.addEventListener("click", close);
        overlay.addEventListener("click", close);

        panel.addEventListener("click", function (ev) {
            var t = ev.target.closest ? ev.target.closest("[data-set]") : null;
            if (!t) return;
            var key = t.getAttribute("data-set");
            state[key] = t.getAttribute("data-val");
            /* Applied immediately -- there is no Save button. */
            apply(state);
            write(state);
            sync();
            if (key === "suggest") {
                /* Switching it off should take the card that is already on
                   screen with it, otherwise the setting reads as broken. And
                   switching back on re-arms from the current total rather than
                   firing instantly on a milestone that passed while it was off. */
                if (state.suggest === "off") {
                    var open = document.querySelector(".ubg-suggest");
                    if (open && open.parentNode) open.parentNode.removeChild(open);
                    pendingMs = 0;
                    hideBubble();
                } else {
                    /* A FULL interval from now, not the next multiple of it.
                       Arming to the next multiple leaves a gap of anywhere
                       between nothing and a full cycle -- switch the setting
                       on a few seconds before a boundary and the card fires
                       instantly, which reads as the toggle misbehaving.
                       (Caught by the toggle test flipping between pass and
                       fail depending on where the clock happened to sit.) */
                    session.nextPopupAt = session.activeMs + POPUP_AFTER_MS;
                    writeSession(session);
                }
                renderTimer();
            }
        });

        document.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && panel.classList.contains("is-open")) {
                ev.preventDefault();
                close();
            } else if (ev.key === "Tab" && panel.classList.contains("is-open")) {
                trap(ev);
            }
        });

        sync();
    }

    /* Reflects `state` back into the controls: aria-pressed on the selected
       button of each group, and the groups that only make sense in context. */
    function sync() {
        var all = panel.querySelectorAll("[data-set]");
        for (var i = 0; i < all.length; i++) {
            var el = all[i];
            var on = state[el.getAttribute("data-set")] === el.getAttribute("data-val");
            el.setAttribute("aria-pressed", on ? "true" : "false");
        }
        /* Theater mode is shown everywhere on purpose: it used to be hidden on
           pages with no game frame, which meant a visitor who switched it on
           inside a game and then went back to the homepage had no way to switch
           it off. The setting is global, so the control has to be too. (The
           styling is scoped to game pages in settings.css section 8, so leaving
           it on costs nothing elsewhere.) */
    }

        var RING_C = 2 * Math.PI * 45;      /* the r=45 ring in clockSvg() */

    function renderTimer() {
        var ms = session.activeMs;
        if (timerValue) timerValue.textContent = formatDuration(ms);

        /* Hands show the session length itself -- a minute hand that has gone
           round six times reads as "I have been here a while" faster than any
           number does. */
        var totalS = Math.floor(ms / 1000);
        var sec = totalS % 60;
        var min = Math.floor(totalS / 60) % 60;
        var hr = Math.floor(totalS / 3600) % 12;
        setHand("ubgHandS", sec * 6);
        setHand("ubgHandM", min * 6 + sec * 0.1);
        setHand("ubgHandH", hr * 30 + min * 0.5);

        /* Ring + countdown: progress through the current suggestion cycle. */
        var into = ms % POPUP_AFTER_MS;
        var ring = document.getElementById("ubgClockRing");
        if (ring) {
            ring.style.strokeDasharray = RING_C.toFixed(2);
            ring.style.strokeDashoffset = (RING_C * (1 - into / POPUP_AFTER_MS)).toFixed(2);
        }
        var next = document.getElementById("ubgSessionNext");
        if (next) {
            next.hidden = state.suggest !== "on";
            next.textContent = "Next game picks in " + formatDuration(POPUP_AFTER_MS - into);
        }
        /* With suggestions off the ring has nothing to count towards, so it
           tracks the minute instead of sitting on a frozen fraction. */
        if (ring && state.suggest !== "on") {
            var m = (ms % 60000) / 60000;
            ring.style.strokeDashoffset = (RING_C * (1 - m)).toFixed(2);
        }
    }

    function setHand(id, deg) {
        var el = document.getElementById(id);
        if (el) el.setAttribute("transform", "rotate(" + deg.toFixed(2) + " 50 50)");
    }

    /* ------------------------------------------------------- open / close */

    function open() {
        overlay.classList.add("is-open");
        panel.classList.add("is-open");
        btn.setAttribute("aria-expanded", "true");
        document.documentElement.classList.add("ubg-no-scroll");
        renderTimer();
        closeBtn.focus();
    }

    function close() {
        overlay.classList.remove("is-open");
        panel.classList.remove("is-open");
        btn.setAttribute("aria-expanded", "false");
        document.documentElement.classList.remove("ubg-no-scroll");
        btn.focus();   /* focus goes back to the gear, not to the top of the page */
    }

    function trap(ev) {
        var f = panel.querySelectorAll("button:not([disabled])");
        /* querySelectorAll walks into the hidden groups too, and a
           display:none button cannot take focus -- filter them out or Tab
           lands in a dead spot. */
        var list = [];
        for (var i = 0; i < f.length; i++) {
            if (f[i].offsetParent !== null) list.push(f[i]);
        }
        if (!list.length) return;
        var first = list[0], last = list[list.length - 1];
        if (ev.shiftKey && document.activeElement === first) {
            ev.preventDefault();
            last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
            ev.preventDefault();
            first.focus();
        }
    }

    /* -------------------------------------------------- the 5-minute card */

    function currentGameKey() {
        var m = window.location.pathname.match(/\/game\/([^\/]+)\.html$/i);
        return m ? m[1].toLowerCase() : null;
    }

    function loadGames() {
        var cached = null;
        try {
            cached = JSON.parse(sessionStorage.getItem(GAMES_CACHE_KEY));
        } catch (e) {
            cached = null;
        }
        if (Array.isArray(cached) && cached.length) return Promise.resolve(cached);

        return fetch(GAMES_URL).then(function (r) {
            return r.json();
        }).then(function (data) {
            if (!Array.isArray(data)) return [];
            try { sessionStorage.setItem(GAMES_CACHE_KEY, JSON.stringify(data)); } catch (e) {}
            return data;
        }).catch(function () {
            return [];
        });
    }

    /* Mirrors loadallgames.js:20 -- the play counter keys games by URL slug. */
    function gameKeyFromLink(link) {
        if (!link) return "";
        var m = String(link).match(/\/game\/([^\/]+)\.html/i);
        if (m) return m[1].toLowerCase();
        var path = String(link).replace(/^https?:\/\/[^\/]+/i, "");
        var segs = path.split("/").filter(Boolean);
        return segs.length ? segs[segs.length - 1].toLowerCase() : "";
    }

    var _countsPromise = null;
    function loadPlayCounts() {
        if (_countsPromise) return _countsPromise;
        var base = window.FIREBASE_DB_URL;
        if (!base) return (_countsPromise = Promise.resolve(null));
        /* Reuse playcount.js's cached table when it is on the page (2026-11-28). */
        _countsPromise = (window.ubg88PlayCountsReady ||
                fetch(base + "/playCounts.json").then(function (r) { return r.json(); }))
            .then(function (v) { return (v && typeof v === "object") ? v : null; })
            .catch(function () { return null; });   // offline -> fall back below
        return _countsPromise;
    }

    /* The suggestion pool: the POPULAR_POOL most-played games, exactly how
       the homepage builds its Popular Games row. If the counts cannot be
       fetched, fall back to the catalogue's own star:"Hot" flag so the card
       still has something to show rather than appearing empty. */
    /* allGames.json is not purely games -- it also carries the Discord invite
       as a tile (playcount.js:166 skips it for the same reason). Suggesting
       "Discord" as a game to play, directly above this card's own Discord
       button, is the kind of thing only a real render shows you. The 113
       entries on raw embed paths like /w1/waterworld/ ARE games and stay. */
    function isPlayable(g) {
        return !!(g && g.title && g.link && g.image &&
                  String(g.link).indexOf("unblockedgames88.gitlab.io") !== -1);
    }

    function buildPool(games, counts) {
        if (!counts) {
            return games.filter(function (g) { return isPlayable(g) && g.star === "Hot"; });
        }
        return games
            .filter(isPlayable)
            .map(function (g) { return { g: g, n: counts[gameKeyFromLink(g.link)] || 0 }; })
            .sort(function (a, b) { return b.n - a.n; })
            .slice(0, POPULAR_POOL)
            .map(function (e) { return e.g; });
    }

    function pickHotGames(pool, count) {
        var here = currentGameKey();
        var seen = session.shown || {};
        var fresh = [], repeat = [];
        for (var i = 0; i < pool.length; i++) {
            var g = pool[i];
            if (!g || !g.title || !g.link || !g.image) continue;
            var key = gameKeyFromLink(g.link) || String(g.key || "").toLowerCase();
            if (here && key === here) continue;         // never suggest the open game
            (seen[key] ? repeat : fresh).push(g);
        }
        /* Fisher-Yates over a copy. `fresh` first so each card in a session
           shows games the previous ones did not; `repeat` only backfills once
           the pool has been exhausted, which stops the card going empty on a
           very long session. */
        function shuffle(a) {
            for (var j = a.length - 1; j > 0; j--) {
                var k = Math.floor(Math.random() * (j + 1));
                var t = a[j]; a[j] = a[k]; a[k] = t;
            }
            return a;
        }
        var out = shuffle(fresh).slice(0, count);
        if (out.length < count) out = out.concat(shuffle(repeat).slice(0, count - out.length));
        return out;
    }

    function rememberShown(picks) {
        session.shown = session.shown || {};
        picks.forEach(function (g) {
            var k = gameKeyFromLink(g.link);
            if (k) session.shown[k] = 1;
        });
        writeSession(session);
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    }

        /* No special handling for fullscreen. While the game is fullscreen the
       card is built and slides in unseen (only the fullscreen element's own
       subtree is painted), and it is simply there when the visitor comes back
       out -- which is the behaviour asked for, and a good deal less machinery
       than deferring it. */
    /* Each tile carries a play badge so it reads as "click to play", not as a
       picture, and --i staggers the tiles' pop-in so the eye follows the grid. */
    function gameTilesHtml(picks) {
        var cards = "";
        for (var i = 0; i < picks.length; i++) {
            cards +=
                '<a class="ubg-suggest-game" style="--i:' + i + '" href="' + escapeHtml(picks[i].link) + '">' +
                    '<span class="ubg-suggest-thumb">' +
                        '<img src="' + escapeHtml(picks[i].image) + '" alt="" loading="lazy">' +
                        '<span class="ubg-suggest-play" aria-hidden="true">' +
                            '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>' +
                        "</span>" +
                    "</span>" +
                    '<span class="ubg-suggest-name">' + escapeHtml(picks[i].title) + "</span>" +
                "</a>";
        }
        return cards;
    }

    /* Re-run the arrival glow on a card that is already on screen, so a swap
       reads as "something changed" rather than the visitor wondering whether
       they misremembered the titles. Clearing the inline animation and
       forcing a reflow is what actually restarts it -- removing .is-settled
       alone does nothing once the animation has finished. */
    function reglow(card) {
        card.classList.remove("is-settled");
        card.style.animation = "none";
        void card.offsetWidth;
        card.style.animation = "";
        setTimeout(function () { card.classList.add("is-settled"); }, 2600);
    }

    var lastSuggestMs = 0;
    var MINI_AFTER_MS = 2 * 60 * 1000;   // card folds into the bubble after this
    var miniTimer = 0;

    function scheduleMini() {
        clearTimeout(miniTimer);
        miniTimer = setTimeout(function check() {
            var open = document.querySelector(".ubg-suggest.is-open");
            if (!open) return;
            if (open.matches(":hover")) { miniTimer = setTimeout(check, 5000); return; }
            foldToBubble(open);
        }, MINI_AFTER_MS);
    }

    function foldToBubble(open) {
        clearTimeout(miniTimer);
        open.classList.remove("is-open");
        setTimeout(function () { if (open.parentNode) open.parentNode.removeChild(open); }, 300);
        pendingMs = lastSuggestMs || POPUP_AFTER_MS;
        autoOnReturn = false;
        showBubble();
    }

    function showSuggestCard(reachedMs) {
        lastSuggestMs = reachedMs || POPUP_AFTER_MS;
        if (bubble) bubble.classList.remove("is-on");
        var mins = Math.max(1, Math.round((reachedMs || POPUP_AFTER_MS) / 60000));

        Promise.all([loadGames(), loadPlayCounts()]).then(function (res) {
            var picks = pickHotGames(buildPool(res[0], res[1]), SUGGEST_COUNT);
            rememberShown(picks);
            var cards = gameTilesHtml(picks);

            /* A card left open is refreshed in place at the next milestone --
               old games out, new ones in -- rather than being skipped or
               stacked with a second card. */
            var open = document.querySelector(".ubg-suggest");
            if (open) {
                var sub = open.querySelector(".ubg-suggest-sub");
                if (sub) sub.textContent = "You have been playing for " + formatPlayed(mins);
                var slot = open.querySelector(".ubg-suggest-games");
                if (slot && cards) {
                    slot.innerHTML = cards;
                    slot.classList.remove("is-swapped");
                    void slot.offsetWidth;
                    slot.classList.add("is-swapped");
                }
                reglow(open);
                scheduleMini();
                return;
            }

            var card = document.createElement("div");
            card.className = "ubg-suggest";
            /* Not role="dialog"/aria-modal: this must NOT trap focus or block
               the page. It can appear in the middle of a match, and a modal
               there would steal pointer lock and get someone killed in game.
               A polite live region announces it without moving focus. */
            card.setAttribute("role", "region");
            card.setAttribute("aria-label", "Suggestions");
            card.innerHTML =
                '<button type="button" class="ubg-suggest-close" aria-label="Dismiss">&#10005;</button>' +
                '<p class="ubg-suggest-title">Try these games next' +
                    '<svg class="ubg-suggest-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
                    'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                    '<path d="M5 12h13M12 5l7 7-7 7"/></svg>' +
                "</p>" +
                '<p class="ubg-suggest-sub">You have been playing for ' + formatPlayed(mins) + '</p>' +
                (cards ? '<div class="ubg-suggest-games">' + cards + "</div>" : "") +
                /* Discord's own blurple + logo, a two-line label and a light
                   sweep (settings.css) -- it has to read as the main button
                   on the card, not as a footer link. */
                '<a class="ubg-suggest-discord" href="' + DISCORD_URL + '" target="_blank" rel="noopener">' +
                    '<i class="fa-brands fa-discord ubg-suggest-discord-logo" aria-hidden="true"></i>' +
                    '<span class="ubg-suggest-discord-text">' +
                        "<strong>Join our Discord</strong>" +
                        "<small>Play with others, new games first</small>" +
                    "</span>" +
                    '<svg class="ubg-suggest-discord-go" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
                    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                    '<path d="M5 12h14M13 6l6 6-6 6"/></svg>' +
                "</a>";

            document.body.appendChild(card);
            /* (18/11/2026: the homepage "Check New Games" button is gone, so the
               card no longer lifts itself above it -- same corner on every page.) */

            /* Next frame, so the slide-in transition has a start state. */
            requestAnimationFrame(function () { card.classList.add("is-open"); });
            /* The glow is a one-shot: it draws the eye as the card arrives and
               then stops, so it is not a light pulsing next to someone's game
               for as long as they leave the card up. */
            setTimeout(function () { card.classList.add("is-settled"); }, 2600);
            scheduleMini();

            var dismiss = function () {
                clearTimeout(miniTimer);
                card.classList.remove("is-open");
                setTimeout(function () {
                    if (card.parentNode) card.parentNode.removeChild(card);
                }, 300);
            };
            card.querySelector(".ubg-suggest-close").addEventListener("click", dismiss);
            /* Leaving for Discord or a game also counts as dealing with it. */
            card.addEventListener("click", function (ev) {
                if (ev.target.closest("a")) dismiss();
            });
        });
    }

    /* ------------------------------------------- not on top of a live game */

    /* Player report 18/11: the card landed on Just Shapes & Beats mid-song
       and closing it meant leaving the game (unpaused). "Playing" = keyboard
       focus is inside the game iframe: then only a small bubble appears (if it
       clears the game frame) and the card waits until they come back to the
       page. Any full screen (API, F11) defers everything until it ends. */
    var pendingMs = 0;        // a milestone waiting to be shown
    var autoOnReturn = false; // show the card by itself when they come back
    var bubble = null;

    function gameFrame() {
        var f = document.getElementById("frame-game");
        if (f && f.tagName !== "IFRAME") f = f.querySelector("iframe");
        return f;
    }

    function inFullscreen() {
        if (document.fullscreenElement || document.webkitFullscreenElement) return true;
        try { return window.matchMedia("(display-mode: fullscreen)").matches; } catch (e) { return false; }
    }

    function playingGame() {
        var f = gameFrame();
        return !!f && document.activeElement === f;
    }

    function overlapsGame(el) {
        var f = gameFrame();
        if (!f || !el) return false;
        var a = f.getBoundingClientRect(), b = el.getBoundingClientRect();
        return b.width > 0 && a.width > 0 &&
            b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top;
    }

    function hideBubble() {
        if (bubble) bubble.classList.remove("is-on");
    }

    function showBubble() {
        if (!bubble) {
            bubble = document.createElement("button");
            bubble.type = "button";
            bubble.className = "ubg-suggest-bubble";
            bubble.setAttribute("aria-label", "Show game suggestions");
            bubble.title = "Game suggestions";
            bubble.innerHTML = '<span aria-hidden="true">&#127918;</span>';
            bubble.addEventListener("click", function () {
                var ms = pendingMs || POPUP_AFTER_MS;
                pendingMs = 0;
                autoOnReturn = false;
                hideBubble();
                showSuggestCard(ms);
            });
            document.body.appendChild(bubble);
        }
        bubble.classList.add("is-on");
        if (overlapsGame(bubble)) bubble.classList.remove("is-on");
    }

    function deliverSuggest(ms) {
        if (inFullscreen()) { pendingMs = ms; autoOnReturn = true; return; }
        if (playingGame()) { pendingMs = ms; autoOnReturn = true; showBubble(); return; }
        pendingMs = 0;
        autoOnReturn = false;
        hideBubble();
        showSuggestCard(ms);
    }

    function onReturn() {
        if (!pendingMs || state.suggest !== "on") return;
        setTimeout(function () {
            if (!pendingMs || inFullscreen()) return;
            if (playingGame()) { showBubble(); return; }
            if (autoOnReturn) deliverSuggest(pendingMs);
            else showBubble();
        }, 450);
    }

    window.addEventListener("focus", onReturn);
    document.addEventListener("focusin", onReturn);
    window.addEventListener("resize", onReturn);
    document.addEventListener("fullscreenchange", onReturn);
    document.addEventListener("webkitfullscreenchange", onReturn);

    /* Card open and the player clicks back into the game: fold it into the
       bubble at once (no auto re-open; the bubble brings it back). */
    window.addEventListener("blur", function () {
        setTimeout(function () {
            var open = document.querySelector(".ubg-suggest.is-open");
            if (!open || !playingGame() || open.matches(":hover")) return;
            foldToBubble(open);
        }, 0);
    });

    /* ------------------------------------------------------------ the tick */

    /* Only counts time while the tab is actually being looked at. A tab left
       open overnight in the background must not bank eight hours and fire the
       card the moment it is focused again. */
    function tick() {
        var now = Date.now();
        var delta = now - lastTickAt;
        lastTickAt = now;

        /* Clamp: a laptop waking from sleep reports one huge delta, and a
           throttled background timer can too. */
        if (delta > TICK_MS * 5) delta = TICK_MS;

        if (document.visibilityState === "visible") {
            session.activeMs += delta;
            session.lastSeen = now;
            writeSession(session);
            if (panel && panel.classList.contains("is-open")) renderTimer();

            if (state.suggest === "on" && session.activeMs >= session.nextPopupAt) {
                /* Re-arm from the milestone just passed, not from "now": a tab
                   that was hidden across several intervals then comes back
                   should show the card once and carry on, not fire a burst of
                   them. */
                var missed = Math.floor(session.activeMs / POPUP_AFTER_MS);
                session.nextPopupAt = (missed + 1) * POPUP_AFTER_MS;
                writeSession(session);
                deliverSuggest(missed * POPUP_AFTER_MS);
            }
        }
    }

    function startTicking() {
        if (tickHandle !== null) return;
        lastTickAt = Date.now();
        tickHandle = setInterval(tick, TICK_MS);
    }

    document.addEventListener("visibilitychange", function () {
        /* Reset the baseline so the hidden stretch is not counted when the
           visitor comes back. */
        lastTickAt = Date.now();
        if (document.visibilityState === "visible") session.lastSeen = Date.now();
    });

    /* -------------------------------------------------------------- start */

    /* Re-apply on load as well as in <head>: this is what repairs the page if
       the stored JSON was malformed (read() falls back per-field) and it keeps
       the theme-color meta tag in step. It is a no-op in the normal case. */
    apply(state);

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () {
            build();
            startTicking();
        });
    } else {
        build();
        startTicking();
    }
})();

/* ============================================================================
   Tab cloak + panic key (2026-12-08). Settings drawer section "Privacy".
   - Tab cloak: the tab shows a school page's name + icon (Google Classroom,
     Docs, Drive, Khan Academy, Google, or your own). Only the tab label and
     icon change: the page, its games and its ads load exactly as before.
     Re-applied if a script changes the title; switching it off restores the
     real title + icon. No about:blank mode on purpose (ads can't serve there).
   - Panic key: one key (default `) sends this tab to a page you pick, with
     location.replace so Back does not land on the game. Also listens inside
     same-origin game frames (our own /x/ repos); typing in an input,
     textarea or contenteditable never triggers it.
   Storage: localStorage[STX.key] = {cloak, ctitle, cicon, panic, key, url}
   Deep link: <page>#privacy opens the drawer at this section (NEWS link).
   ========================================================================= */
(function () {
    "use strict";
    var STX = {
        key: "ubg88_stealth_v1",
        body: "#ubgSettingsPanel .ubg-settings-body",
        after: ".ubg-set-group",
        gear: ".ubg-settings-btn",
        isOpen: function () { var p = document.getElementById("ubgSettingsPanel"); return !!(p && p.classList.contains("is-open")); },
        segClass: "ubg-seg",
        segBtnClass: "",
        onClass: "",
        wrap: function (inner) {
            return '<div class="ubg-set-group stx-box"><span class="stx-head"><i class="fa-solid fa-user-secret"></i> Privacy</span>' + inner + "</div>";
        },
        row: function (label, hint, ctl) {
            return '<div class="stx-row"><span class="ubg-set-label">' + label + "</span>" + ctl + '<p class="ubg-set-hint">' + hint + "</p></div>";
        },
        css: ".stx-box{border-radius:14px;padding:12px;margin-left:-12px;margin-right:-12px;transition:box-shadow .4s,background .4s}" +
            ".stx-box.stx-flash{background:var(--ubg-fill);box-shadow:0 0 0 2px var(--ubg-accent)}" +
            ".stx-head{display:block;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ubg-accent);margin-bottom:8px}" +
            ".stx-row+.stx-row{margin-top:14px}" +
            ".stx-seg{flex-wrap:wrap}.stx-seg button{flex:1 1 28%!important}" +
            ".stx-fields{display:flex;flex-direction:column;gap:8px;margin-top:8px}.stx-fields[hidden]{display:none}" +
            ".stx-fields input{width:100%;box-sizing:border-box;padding:9px 11px;border-radius:10px;border:1px solid var(--ubg-border);background:var(--ubg-fill);color:var(--ubg-text);font:inherit;font-size:13.5px}" +
            ".stx-fields input[hidden]{display:none}" +
            ".stx-fields input:focus{outline:2px solid var(--ubg-accent);outline-offset:-1px}" +
            ".stx-line{display:flex;align-items:center;gap:10px;font-size:13.5px;color:var(--ubg-text-dim)}.stx-line>span{min-width:58px}" +
            ".stx-line-col{flex-direction:column;align-items:stretch;gap:6px}" +
            ".stx-key{min-width:150px;padding:8px 12px;border-radius:10px;border:1px dashed var(--ubg-accent);background:var(--ubg-fill);color:var(--ubg-text);font:inherit;font-weight:700;cursor:pointer}" +
            ".stx-msg{margin:0;font-size:12.5px;color:var(--ubg-accent);min-height:0}.stx-msg:empty{display:none}"
    };
    var ICON = function (d) { return "https://www.google.com/s2/favicons?sz=64&domain=" + d; };
    var CLOAKS = [
        { id: "classroom", label: "Classroom", title: "Classes", icon: ICON("classroom.google.com") },
        { id: "docs", label: "Docs", title: "Untitled document - Google Docs", icon: ICON("docs.google.com") },
        { id: "drive", label: "Drive", title: "My Drive - Google Drive", icon: ICON("drive.google.com") },
        { id: "khan", label: "Khan", title: "Dashboard | Khan Academy", icon: ICON("khanacademy.org") },
        { id: "google", label: "Google", title: "Google", icon: ICON("google.com") }
    ];
    var DESTS = [
        { id: "classroom", label: "Classroom", url: "https://classroom.google.com/" },
        { id: "docs", label: "Docs", url: "https://docs.google.com/document/u/0/" },
        { id: "google", label: "Google", url: "https://www.google.com/" },
        { id: "khan", label: "Khan", url: "https://www.khanacademy.org/" }
    ];
    // keys games use all the time (or the browser needs) can't be the panic key
    var BAD_KEYS = /^([a-z0-9 ]|Tab|Enter|Escape|Shift|Control|Alt|Meta|CapsLock|Arrow\w+|Backspace|F5|F11|F12|Dead|Unidentified|Process)$/i;

    function findBy(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
    function str(v, n) { return typeof v === "string" ? v.slice(0, n) : ""; }
    function isUrl(v) { return /^https?:\/\/[^\s"<>]+$/i.test(v || ""); }

    function read() {
        var s = {};
        try { s = JSON.parse(localStorage.getItem(STX.key)) || {}; } catch (e) { s = {}; }
        if (typeof s !== "object" || !s) s = {};
        var cloak = s.cloak === "custom" || findBy(CLOAKS, s.cloak) ? s.cloak : "off";
        return {
            cloak: cloak,
            ctitle: str(s.ctitle, 80),
            cicon: isUrl(s.cicon) ? str(s.cicon, 500) : "",
            panic: s.panic === "on" ? "on" : "off",
            key: str(s.key, 20) && !BAD_KEYS.test(s.key) ? s.key : "`",
            // physical key too, so it still fires on layouts where the character differs (e.g. ` as a dead key)
            code: str(s.key, 20) && !BAD_KEYS.test(s.key) ? (str(s.code, 30) || (s.key === "`" ? "Backquote" : "")) : "Backquote",
            url: isUrl(s.url) ? str(s.url, 500) : DESTS[0].url
        };
    }
    var st = read();
    function save() { try { localStorage.setItem(STX.key, JSON.stringify(st)); } catch (e) {} }

    /* ------------------------------------------------------------ tab cloak */
    var orig = null;        // { title, icons: [<link>] } while cloaked
    var mine = null;        // our <link rel="icon">
    var guard = false, obs = null;

    function want() {
        if (st.cloak === "off") return null;
        if (st.cloak === "custom") {
            return { title: st.ctitle || "Classes", icon: st.cicon || CLOAKS[0].icon };
        }
        return findBy(CLOAKS, st.cloak);
    }
    function iconLinks() {
        return Array.prototype.filter.call(document.querySelectorAll('link[rel~="icon"],link[rel="shortcut icon"],link[rel="apple-touch-icon"]'),
            function (l) { return l !== mine; });
    }
    function applyCloak() {
        var c = want();
        guard = true;
        try {
            if (!c) {
                if (orig) {
                    document.title = orig.title;
                    if (mine && mine.parentNode) mine.parentNode.removeChild(mine);
                    orig.icons.forEach(function (l) { document.head.appendChild(l); });
                    orig = null; mine = null;
                }
                if (obs) { obs.disconnect(); obs = null; }
                return;
            }
            if (!orig) orig = { title: document.title, icons: [] };
            iconLinks().forEach(function (l) { orig.icons.push(l); l.parentNode.removeChild(l); });
            if (!mine) { mine = document.createElement("link"); mine.rel = "icon"; }
            if (mine.getAttribute("href") !== c.icon) mine.setAttribute("href", c.icon);
            if (!mine.parentNode) document.head.appendChild(mine);
            if (document.title !== c.title) document.title = c.title;
        } finally { guard = false; }
        if (!obs && window.MutationObserver) {
            obs = new MutationObserver(function () {
                if (guard || !orig) return;
                var c2 = want();
                if (!c2) return;
                // another script renamed the tab (e.g. a notification count): remember it as the
                // real title for when the cloak is switched off, then put the cloak back
                if (document.title !== c2.title) orig.title = document.title;
                applyCloak();
            });
            obs.observe(document.head, { childList: true, subtree: true, characterData: true });
        }
    }

    /* ------------------------------------------------------------ panic key */
    var binding = false;
    function editable(t) {
        if (!t || !t.tagName) return false;
        var n = t.tagName;
        return n === "INPUT" || n === "TEXTAREA" || n === "SELECT" || !!t.isContentEditable;
    }
    function onKey(e) {
        if (binding || st.panic !== "on" || e.ctrlKey || e.metaKey || e.altKey) return;
        if (!(e.key === st.key || (st.code && e.code === st.code)) || editable(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        try { window.top.location.replace(st.url); } catch (err) { location.replace(st.url); }
    }
    function hookWin(w) {
        try {
            if (!w || w.__stxHooked) return;
            w.__stxHooked = true;
            w.addEventListener("keydown", onKey, true);
        } catch (e) { /* cross-origin frame: not reachable, by design */ }
        try { Array.prototype.forEach.call(w.document.querySelectorAll("iframe"), hookFrame); } catch (e) {}
    }
    function hookFrame(f) {
        if (!f.__stxF) {
            f.__stxF = true;
            f.addEventListener("load", function () { hookWin(f.contentWindow); });
        }
        hookWin(f.contentWindow);
    }
    hookWin(window);
    setInterval(function () { if (st.panic === "on") hookWin(window); }, 2000);

    /* ------------------------------------------------------------ drawer UI */
    function keyName(k) {
        if (k === "`") return "` (key above Tab)";
        if (k === "~") return "~";
        if (k === "\\") return "\\ (backslash)";
        return k.length === 1 ? k : k.replace(/([a-z])([A-Z])/g, "$1 $2");
    }
    function esc(v) {
        return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    }

    var box = null;
    function sync() {
        if (!box) return;
        Array.prototype.forEach.call(box.querySelectorAll("[data-stx]"), function (b) {
            var k = b.getAttribute("data-stx"), v = b.getAttribute("data-val");
            var on = k === "url" ? (v === "custom" ? !findDest() : (findBy(DESTS, v) || {}).url === st.url) : st[k] === v;
            b.setAttribute("aria-pressed", on ? "true" : "false");
            if (STX.onClass) b.classList.toggle(STX.onClass, on);
        });
        box.querySelector('[data-stx-part="custom"]').hidden = st.cloak !== "custom";
        box.querySelector('[data-stx-part="panic"]').hidden = st.panic !== "on";
        box.querySelector('[data-stx-part="curl"]').hidden = !!findDest() && !box.__curlOpen;
        var kb = box.querySelector("[data-stx-bind]");
        if (!binding) kb.textContent = keyName(st.key);
        var ct = box.querySelector('[data-stx-in="ctitle"]'); if (document.activeElement !== ct) ct.value = st.ctitle;
        var ci = box.querySelector('[data-stx-in="cicon"]'); if (document.activeElement !== ci) ci.value = st.cicon;
        var cu = box.querySelector('[data-stx-in="url"]'); if (document.activeElement !== cu) cu.value = findDest() ? "" : st.url;
    }
    function findDest() { for (var i = 0; i < DESTS.length; i++) if (DESTS[i].url === st.url) return DESTS[i]; return null; }

    function seg(name, opts) {
        var h = '<div class="' + STX.segClass + ' stx-seg" role="group">';
        opts.forEach(function (o) {
            h += '<button type="button" class="' + STX.segBtnClass + '" data-stx="' + name + '" data-val="' + o.id + '" aria-pressed="false">' + esc(o.label) + "</button>";
        });
        return h + "</div>";
    }

    function markup() {
        var cloakOpts = [{ id: "off", label: "Off" }].concat(CLOAKS).concat([{ id: "custom", label: "Custom" }]);
        var destOpts = DESTS.concat([{ id: "custom", label: "Custom" }]);
        return STX.wrap(
            STX.row("Tab cloak",
                "Makes this tab look like a school page: the tab shows another name and icon while the site, your games and everything else work as usual.",
                seg("cloak", cloakOpts) +
                '<div class="stx-fields" data-stx-part="custom" hidden>' +
                    '<input type="text" maxlength="80" placeholder="Tab name, e.g. Classes" data-stx-in="ctitle">' +
                    '<input type="url" maxlength="500" placeholder="Icon image URL (optional)" data-stx-in="cicon">' +
                "</div>") +
            STX.row("Panic key",
                "Press one key and this tab jumps straight to a school page. It works on game pages too, and is ignored while you type in a search or comment box.",
                seg("panic", [{ id: "off", label: "Off" }, { id: "on", label: "On" }]) +
                '<div class="stx-fields" data-stx-part="panic" hidden>' +
                    '<div class="stx-line"><span>Key</span><button type="button" class="stx-key" data-stx-bind>`</button></div>' +
                    '<div class="stx-line stx-line-col"><span>Goes to</span>' + seg("url", destOpts) + "</div>" +
                    '<input type="url" maxlength="500" placeholder="https://..." data-stx-in="url" data-stx-part="curl" hidden>' +
                    '<p class="stx-msg" data-stx-msg></p>' +
                "</div>")
        );
    }

    function msg(t) {
        var m = box && box.querySelector("[data-stx-msg]");
        if (m) m.textContent = t || "";
    }

    function mount() {
        var body = document.querySelector(STX.body);
        if (!body || document.getElementById("stxPrivacy")) return !!body;
        var css = document.createElement("style");
        css.textContent = STX.css;
        document.head.appendChild(css);
        var holder = document.createElement("div");
        holder.innerHTML = markup();
        box = holder.firstChild;
        box.id = "stxPrivacy";
        var after = STX.after ? body.querySelector(STX.after) : null;
        if (after && after.nextSibling) body.insertBefore(box, after.nextSibling); else body.insertBefore(box, body.firstChild);

        box.addEventListener("click", function (e) {
            var b = e.target.closest ? e.target.closest("[data-stx]") : null;
            if (b) {
                e.stopPropagation();
                var k = b.getAttribute("data-stx"), v = b.getAttribute("data-val");
                if (k === "url") {
                    if (v === "custom") { box.__curlOpen = true; }
                    else { box.__curlOpen = false; st.url = findBy(DESTS, v).url; }
                } else {
                    st[k] = v;
                }
                save(); applyCloak(); sync(); msg("");
                if (k === "url" && v === "custom") { var cu = box.querySelector('[data-stx-in="url"]'); cu.hidden = false; cu.focus(); }
                return;
            }
            if (e.target.closest && e.target.closest("[data-stx-bind]")) {
                e.stopPropagation();
                binding = true;
                e.target.closest("[data-stx-bind]").textContent = "Press a key...";
                msg("Press the key you want to use (Esc cancels).");
            }
        });
        box.addEventListener("input", function (e) {
            var k = e.target.getAttribute && e.target.getAttribute("data-stx-in");
            if (!k) return;
            var v = e.target.value.trim();
            if (k === "ctitle") st.ctitle = v.slice(0, 80);
            else if (k === "cicon") st.cicon = isUrl(v) ? v : "";
            else if (k === "url") { if (isUrl(v)) st.url = v; else return; }
            save(); applyCloak();
        });
        // key binding: grab the next key anywhere on the page
        document.addEventListener("keydown", function (e) {
            if (!binding) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            binding = false;
            if (e.key === "Escape") { msg(""); sync(); return; }
            if (BAD_KEYS.test(e.key)) {
                msg("That key is used in games or by the browser. Try ` or \\ or a symbol key.");
                sync();
                return;
            }
            st.key = e.key;
            st.code = e.code || "";
            save(); sync();
            msg("Panic key set to " + keyName(e.key) + ".");
        }, true);
        sync();
        return true;
    }

    function openAtPrivacy() {
        if (location.hash !== "#privacy") return;
        var gear = document.querySelector(STX.gear);
        if (!gear || !box) return;
        if (!(STX.isOpen && STX.isOpen())) gear.click();
        setTimeout(function () {
            box.scrollIntoView({ block: "start", behavior: "smooth" });
            box.classList.add("stx-flash");
            setTimeout(function () { box.classList.remove("stx-flash"); }, 1800);
        }, 250);
        try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
    }

    applyCloak();
    var tries = 0;
    (function wait() {
        if (mount()) { openAtPrivacy(); return; }
        if (++tries < 40) setTimeout(wait, 150);
    })();
    window.addEventListener("hashchange", openAtPrivacy);
    window.SiteStealth = { get: function () { return JSON.parse(JSON.stringify(st)); }, apply: applyCloak };
})();
