/* new-badge.js -- "NEW" and "POPULAR" badges on game cards, wherever a game
   shows up on the site:
     - Popular / category lists / Similar Games   (.item > a)
     - Recently Played                             (a.game-history-item)
     - Favorite Games                              (a.fav-link)
     - the 5-minute suggestion card                (a.ubg-suggest-game)
     - the header search dropdown                  (a.search-item, inline pills)

   NEW     = the game is in lastestGames.json. Request Game and Discord sit in
             that JSON too but are links, not games, so they never get one.
             Not shown inside the New Games list (#allgames) or the "Check
             New Games" popup -- everything there is new already.
   POPULAR = one of the POPULAR_TOP most-played games, ranked the same way
             the homepage builds its Popular Games list (loadallgames.js:
             allGames.json entries on this site, sorted by play count). The
             counts come from playcount.js (window.__ubg88PlayCounts), which
             already downloads them on every page that has it -- so this
             costs no extra Firebase read. Pages without playcount.js (About,
             Contact...) simply show no POPULAR badges.

   None of those lists know about this file: one MutationObserver on <body>
   marks matching cards whenever any list renders or re-renders. The CSS is
   injected from here too, so the whole feature lives in this one file. */
(function () {
    "use strict";

    var SITE = "https://unblockedgames88.gitlab.io";
    var LATEST_URL = SITE + "/assets/json/lastestGames.json";
    var ALL_URL = SITE + "/assets/json/allGames.json";
    var CACHE_KEY = "ubg88_newgame_keys";
    var CACHE_MS = 10 * 60 * 1000;          // GitLab Pages caches the JSON ~10 min anyway
    var POPULAR_TOP = 80;                   // a third of the 240-game Popular list
    var SKIP = { requestgame: true, discord: true };
    var NO_NEW_IN = "#allgames, #game-news-popup";
    // The homepage Popular Games list is itself the popular list, so a
    // POPULAR badge on its cards would just repeat the section title.
    var NO_POP_IN = "#populargames";

    // Same rule as loadallgames.js / playcount.js: the key is the URL slug,
    // never the JSON "key" field (the two drift apart, e.g. eggycar/eggy-car).
    function keyFromLink(link) {
        if (!link) return "";
        var m = String(link).match(/\/game\/([^\/?#]+)\.html/i);
        if (m) return m[1].toLowerCase();
        var path = String(link).replace(/^https?:\/\/[^\/]+/i, "").replace(/[?#].*$/, "");
        var segs = path.split("/").filter(Boolean);
        return segs.length ? segs[segs.length - 1].toLowerCase() : "";
    }

    function isSiteGame(g) {
        return !!(g && g.title && g.link && !SKIP[g.key] &&
                  String(g.link).indexOf("unblockedgames88.gitlab.io") !== -1);
    }

    /* Each kind of game card: how to find it, and where the badges go.
       host  = element the corner badge stack is appended to;
       after = element the inline badge row is inserted after (search). */
    var TARGETS = [
        { sel: ".item > a[data-game-key]", host: function (a) { return a; } },
        { sel: "a.game-history-item", host: function (a) { return a.querySelector(".item"); } },
        { sel: "a.fav-link", host: function (a) { return a.querySelector(".fav-thumb"); } },
        { sel: "a.ubg-suggest-game", host: function (a) { return a.querySelector(".ubg-suggest-thumb"); } },
        { sel: "a.search-item", after: function (a) { return a.querySelector(".search-name"); } }
    ];

    var CSS =
        ".most-popular .item>a{position:relative;display:block}" +
        ".fav-thumb{position:relative}" +
        /* the stack in the thumbnail's top-left corner */
        ".ubg-badges{position:absolute;top:7px;left:7px;z-index:3;display:flex;flex-direction:column;" +
            "align-items:flex-start;gap:4px;pointer-events:none}" +
        ".ubg-badges.nb-inline{position:relative;top:auto;left:auto;flex:0 0 auto;flex-direction:row;gap:4px}" +
        /* shared pill */
        ".new-badge,.pop-badge{position:relative;display:inline-flex;align-items:center;gap:4px;" +
            "padding:4px 9px 4px 7px;border-radius:999px;font:800 10px/1 'Poppins',sans-serif;" +
            "letter-spacing:.1em;text-transform:uppercase;white-space:nowrap;overflow:hidden;" +
            "animation:nbIn .4s cubic-bezier(.34,1.56,.64,1) both}" +
        ".new-badge svg,.pop-badge svg{width:9px;height:9px;flex:0 0 auto}" +
        ".new-badge::after,.pop-badge::after{content:'';position:absolute;inset:0;" +
            "background:linear-gradient(110deg,transparent 30%,rgba(255,255,255,.6) 50%,transparent 70%);" +
            "transform:translateX(-130%);animation:nbShine 3.2s ease-in-out infinite}" +
        /* NEW: pink -> orange, glowing yellow bolt */
        ".new-badge{color:#fff;border:1px solid rgba(255,255,255,.4);" +
            "background:linear-gradient(135deg,#ff3d7f 0%,#ff7a3d 100%);" +
            "box-shadow:0 4px 14px rgba(255,61,127,.5),inset 0 1px 0 rgba(255,255,255,.35);" +
            "text-shadow:0 1px 2px rgba(0,0,0,.3)}" +
        ".new-badge svg{fill:#fff3a3;filter:drop-shadow(0 0 3px rgba(255,236,140,.95));" +
            "animation:nbPulse 1.6s ease-in-out infinite}" +
        /* POPULAR: gold, dark ink, red flame that flickers */
        ".pop-badge{color:#3b1300;border:1px solid rgba(255,248,214,.7);" +
            "background:linear-gradient(135deg,#ffe066 0%,#ffb020 55%,#ff8a00 100%);" +
            "box-shadow:0 4px 14px rgba(255,170,0,.5),inset 0 1px 0 rgba(255,255,255,.6)}" +
        ".pop-badge svg{fill:#e8290b;filter:drop-shadow(0 0 2px rgba(255,90,0,.7));" +
            "transform-origin:50% 90%;animation:nbFlicker 1.2s ease-in-out infinite}" +
        ".pop-badge::after{animation-delay:1.6s}" +
        /* per-place fine tuning */
        "#game-history-list .item>.ubg-badges{top:15px;left:13px}" +
        ".fav-thumb>.ubg-badges,.ubg-suggest-thumb>.ubg-badges{top:5px;left:5px;gap:3px}" +
        ".fav-thumb>.ubg-badges>b,.ubg-suggest-thumb>.ubg-badges>b,.ubg-badges.nb-inline>b{" +
            "padding:3px 7px 3px 6px;font-size:9px}" +
        ".ubg-badges.nb-inline>b{box-shadow:0 2px 8px rgba(0,0,0,.3)}" +
        "@media (max-width:575px){.most-popular .item>a>.ubg-badges{top:5px;left:5px;gap:3px}" +
            ".most-popular .item>a>.ubg-badges>b{padding:3px 7px 3px 6px;font-size:9px}}" +
        "@keyframes nbIn{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:scale(1)}}" +
        "@keyframes nbPulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.25);opacity:.8}}" +
        "@keyframes nbFlicker{0%,100%{transform:scale(1) rotate(0)}25%{transform:scale(1.15,1.25) rotate(-6deg)}" +
            "50%{transform:scale(.95,1.05) rotate(4deg)}75%{transform:scale(1.1,1.2) rotate(-3deg)}}" +
        "@keyframes nbShine{0%,55%{transform:translateX(-130%)}100%{transform:translateX(130%)}}" +
        "@media (prefers-reduced-motion:reduce){.new-badge,.pop-badge,.new-badge svg,.pop-badge svg{animation:none}" +
            ".new-badge::after,.pop-badge::after{display:none}}";

    // Inline SVG icons, so the badges don't depend on Font Awesome being on the page.
    var BOLT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z"/></svg>';
    var FLAME = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c1 3.5-1.6 5.3-3.1 7.3C7.4 11.3 6 13.2 6 15.6 6 19.1 8.7 22 12 22s6-2.9 6-6.4c0-2.5-1.2-4.2-2.4-5.6-.2 1.5-1 2.6-2.2 3 .6-3.7-.3-8.2-1.4-11z"/></svg>';

    var newKeys = null;      // { key: true } once lastestGames.json is in
    var popKeys = null;      // { key: true } once counts + catalogue are in
    var version = 0;         // bumped whenever either set changes -> rescan everything

    function makeBadge(kind) {
        // <b>, not <span>: ".most-popular .item span" (main.css + a light-theme
        // override in settings.css) recolours every span inside a game card.
        var b = document.createElement("b");
        b.className = kind === "new" ? "new-badge" : "pop-badge";
        b.innerHTML = kind === "new" ? BOLT + "NEW" : FLAME + "POPULAR";
        return b;
    }

    // The badge container for this card, created on first use.
    function stackFor(a, spec) {
        var box;
        if (spec.after) {
            var ref = spec.after(a);
            if (!ref) return null;
            box = ref.nextElementSibling;
            if (box && box.classList.contains("ubg-badges")) return box;
            box = document.createElement("b");
            box.className = "ubg-badges nb-inline";
            ref.insertAdjacentElement("afterend", box);
            return box;
        }
        var host = spec.host(a);
        if (!host) return null;
        box = host.querySelector(":scope > .ubg-badges");
        if (box) return box;
        box = document.createElement("b");
        box.className = "ubg-badges";
        host.appendChild(box);
        return box;
    }

    function scan() {
        if (!newKeys && !popKeys) return;
        for (var t = 0; t < TARGETS.length; t++) {
            var spec = TARGETS[t];
            var links = document.querySelectorAll(spec.sel);
            for (var i = 0; i < links.length; i++) {
                var a = links[i];
                if (a.__nbv === version) continue;
                a.__nbv = version;
                var key = a.getAttribute("data-game-key") || keyFromLink(a.getAttribute("href"));
                if (!key) continue;
                var wantNew = !!(newKeys && newKeys[key]) && !a.closest(NO_NEW_IN);
                var wantPop = !!(popKeys && popKeys[key]) && !a.closest(NO_POP_IN);
                if (!wantNew && !wantPop) continue;
                var box = stackFor(a, spec);
                if (!box) continue;
                // NEW always above POPULAR, whichever set arrived first
                if (wantNew && !box.querySelector(".new-badge")) box.insertBefore(makeBadge("new"), box.firstChild);
                if (wantPop && !box.querySelector(".pop-badge")) box.appendChild(makeBadge("pop"));
            }
        }
    }

    var queued = false;
    function queueScan() {
        if (queued) return;
        queued = true;
        (window.requestAnimationFrame || setTimeout)(function () { queued = false; scan(); });
    }

    function toSet(list) {
        var o = {};
        for (var i = 0; i < list.length; i++) o[list[i]] = true;
        return o;
    }

    function loadNew() {
        try {
            var c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
            if (c && Date.now() - c.t < CACHE_MS && c.k && c.k.length) {
                newKeys = toSet(c.k); version++; queueScan(); return;
            }
        } catch (e) {}
        fetch(LATEST_URL)
            .then(function (r) { return r.json(); })
            .then(function (latest) {
                var list = [];
                (latest || []).forEach(function (g) {
                    if (!isSiteGame(g)) return;
                    var k = keyFromLink(g.link);
                    if (k) list.push(k);
                });
                try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), k: list })); } catch (e) {}
                newKeys = toSet(list); version++; queueScan();
            })
            .catch(function () {});
    }

    // Top POPULAR_TOP site games by play count. allGames.json is a static
    // GitLab file (browser-cached, no Firebase cost); the counts are the ones
    // playcount.js already fetched for the "N Plays" badges.
    function loadPopular() {
        var started = false;
        function go() {
            if (started || !window.__ubg88PlayCounts) return;
            started = true;
            var counts = window.__ubg88PlayCounts;
            fetch(ALL_URL)
                .then(function (r) { return r.json(); })
                .then(function (games) {
                    var seen = {};
                    var ranked = (games || [])
                        .filter(isSiteGame)
                        .map(function (g) { return keyFromLink(g.link); })
                        .filter(function (k) { if (!k || seen[k]) return false; seen[k] = true; return (counts[k] || 0) > 0; })
                        .sort(function (x, y) { return (counts[y] || 0) - (counts[x] || 0); })
                        .slice(0, POPULAR_TOP);
                    popKeys = toSet(ranked); version++; queueScan();
                })
                .catch(function () {});
        }
        go();
        window.addEventListener("ubg88-playcounts", go);
    }

    function start() {
        var style = document.createElement("style");
        style.id = "ubg-new-badge-css";
        style.textContent = CSS;
        document.head.appendChild(style);
        new MutationObserver(queueScan).observe(document.body, { childList: true, subtree: true });
        loadNew();
        loadPopular();
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
})();
