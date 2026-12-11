/* search.js -- game search in the header.
   Replaces searchgames.js. Improvements:
   - fetches allGames.json once (module cache + sessionStorage), not per keystroke
   - debounced input
   - ranked matches (exact > title-prefix > key-prefix > contains), capped list
   - match highlighting, result count, empty / error / loading states
   - keyboard nav (Up/Down/Enter/Esc), outside-click + resize to close
   - single DOM write per render (DocumentFragment) */
(function () {
    "use strict";

    var JSON_URL = "https://unblockedgames88.gitlab.io/assets/json/allGames.json?v=20261121";
    // v2 = {t, data} with an expiry. v1 had none, so a tab opened before a
    // deploy kept searching the old list (old links) until it was closed.
    var CACHE_KEY = "ubg88_games_cache_v3"; // v3 21/11/2026: drop lists cached before Drive Mad was removed
    var CACHE_TTL_MS = 10 * 60 * 1000; // matches GitLab Pages' max-age=600
    var MAX_RESULTS = 24;
    var DEBOUNCE_MS = 130;

    function init() {
        var input = document.getElementById("searchText");
        var wrap = document.querySelector(".search-input");
        var resultsEl = document.getElementById("result_search") || document.querySelector(".result_search");
        var notFoundEl = document.getElementById("not_found") || document.querySelector(".not_found");
        var form = document.getElementById("search");
        if (!input || !resultsEl) return;

        // Hand control of visibility to CSS (.is-open); drop the inline display:none.
        resultsEl.style.display = "";
        resultsEl.classList.add("search-panel");
        if (notFoundEl) notFoundEl.style.display = "none";
        if (form) form.addEventListener("submit", function (e) { e.preventDefault(); });

        var gamesPromise = null;
        function loadGames() {
            if (gamesPromise) return gamesPromise;
            try {
                sessionStorage.removeItem("ubg88_games_cache_v1");
                sessionStorage.removeItem("ubg88_games_cache_v2");
                var cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
                if (cached && Date.now() - cached.t < CACHE_TTL_MS && Array.isArray(cached.data)) {
                    gamesPromise = Promise.resolve(cached.data);
                    return gamesPromise;
                }
            } catch (e) {}
            gamesPromise = fetch(JSON_URL)
                .then(function (r) { return r.json(); })
                .then(function (data) {
                    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data: data })); } catch (e) {}
                    return data;
                })
                .catch(function (err) { gamesPromise = null; throw err; });
            return gamesPromise;
        }

        var currentItems = [];
        var activeIndex = -1;

        function esc(s) {
            return String(s == null ? "" : s)
                .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
        }
        function highlight(text, q) {
            var i = text.toLowerCase().indexOf(q);
            if (i === -1) return esc(text);
            return esc(text.slice(0, i)) + "<mark>" + esc(text.slice(i, i + q.length)) + "</mark>" + esc(text.slice(i + q.length));
        }
        function rank(g, q) {
            var t = (g.title || "").toLowerCase();
            var k = (g.key || "").toLowerCase();
            if (t === q || k === q) return 0;
            if (t.indexOf(q) === 0) return 1;
            if (k.indexOf(q) === 0) return 2;
            if (t.indexOf(q) !== -1) return 3;
            if (k.indexOf(q) !== -1) return 4;
            return 99;
        }

        function open() { resultsEl.classList.add("is-open"); }
        function close() {
            resultsEl.classList.remove("is-open");
            resultsEl.removeAttribute("data-state");
            currentItems = [];
            activeIndex = -1;
        }
        function setActive(i) {
            if (!currentItems.length) return;
            if (i < 0) i = currentItems.length - 1;
            if (i >= currentItems.length) i = 0;
            for (var j = 0; j < currentItems.length; j++) {
                currentItems[j].classList.toggle("is-active", j === i);
            }
            activeIndex = i;
            currentItems[i].scrollIntoView({ block: "nearest" });
        }

        function render(list, total, q) {
            currentItems = [];
            activeIndex = -1;
            if (!list.length) {
                resultsEl.setAttribute("data-state", "empty");
                resultsEl.innerHTML = '<div class="search-msg">No games match “' + esc(q) + '”</div>';
                return;
            }
            resultsEl.setAttribute("data-state", "results");
            var frag = document.createDocumentFragment();
            list.forEach(function (g) {
                var a = document.createElement("a");
                a.className = "search-item";
                a.href = g.link;
                a.setAttribute("role", "option");
                a.dataset.gameId = g.id || g.link;
                a.dataset.gameName = g.title || "";
                a.dataset.gameImg = g.image || "";
                a.innerHTML =
                    '<span class="search-thumb"><img loading="lazy" decoding="async" src="' + esc(g.image) + '" alt=""></span>' +
                    // name only: the category label used to sit here and squeezed
                    // long titles down to "Driv…"; new-badge.js adds NEW / POPULAR
                    // pills right after the name instead.
                    '<span class="search-name">' + highlight(g.title || g.key || "", q) + '</span>';
                frag.appendChild(a);
                currentItems.push(a);
            });
            resultsEl.innerHTML = "";
            resultsEl.appendChild(frag);
            if (total > list.length) {
                var more = document.createElement("div");
                more.className = "search-more";
                more.textContent = "+" + (total - list.length) + " more — keep typing to narrow it down";
                resultsEl.appendChild(more);
            }
            resultsEl.scrollTop = 0;
        }

        var lastQuery = "";
        function run(raw) {
            var q = raw.trim().toLowerCase();
            lastQuery = q;
            if (!q) { close(); return; }
            open();
            if (resultsEl.getAttribute("data-state") !== "results") {
                resultsEl.setAttribute("data-state", "loading");
                resultsEl.innerHTML = '<div class="search-msg">Searching…</div>';
            }
            loadGames().then(function (games) {
                if (lastQuery !== q) return; // a newer keystroke won
                var matched = [];
                for (var i = 0; i < games.length; i++) {
                    var r = rank(games[i], q);
                    if (r < 99) matched.push({ g: games[i], r: r });
                }
                matched.sort(function (a, b) {
                    return a.r - b.r || (a.g.title || "").localeCompare(b.g.title || "");
                });
                render(matched.slice(0, MAX_RESULTS).map(function (m) { return m.g; }), matched.length, q);
            }).catch(function () {
                resultsEl.setAttribute("data-state", "error");
                resultsEl.innerHTML = '<div class="search-msg">Search is unavailable right now.</div>';
            });
        }

        var timer;
        input.addEventListener("input", function () {
            clearTimeout(timer);
            var v = input.value;
            timer = setTimeout(function () { run(v); }, DEBOUNCE_MS);
        });
        input.addEventListener("focus", function () {
            loadGames().catch(function () {}); // warm the cache
            if (input.value.trim() && currentItems.length) open();
        });
        input.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive(activeIndex + 1); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive(activeIndex - 1); }
            else if (e.key === "Enter") {
                if (activeIndex >= 0 && currentItems[activeIndex]) {
                    e.preventDefault();
                    currentItems[activeIndex].click(); // let delegated handlers (history) see it
                }
            } else if (e.key === "Escape") { close(); input.blur(); }
        });

        document.addEventListener("click", function (e) {
            if (wrap && !wrap.contains(e.target)) close();
        });
        window.addEventListener("resize", close);
        window.addEventListener("orientationchange", close);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();

/* Random Game button: a pill in the header nav, right after the categories
 * and before Join Discord (desktop row and the <=1300px dropdown are the same
 * <ul>). Injected here because every page loads this file, so the 650 page
 * templates stay untouched. Picks any game from allGames.json except the one
 * being played right now. Styles: settings.css section 19. */
(function () {
    var CATALOG = "https://unblockedgames88.gitlab.io/assets/json/allGames.json";
    var gamesReq = null;

    function loadGames() {
        if (!gamesReq) {
            gamesReq = fetch(CATALOG)
                .then(function (r) { return r.json(); })
                .catch(function (e) { gamesReq = null; throw e; });
        }
        return gamesReq;
    }

    function samePage(link) {
        var a = document.createElement("a");
        a.href = link;
        return a.pathname.replace(/\/$/, "") === location.pathname.replace(/\/$/, "");
    }

    function goRandom(e) {
        e.preventDefault();
        var btn = this;
        if (btn.classList.contains("ubg-random-busy")) return;
        btn.classList.add("ubg-random-busy");
        loadGames().then(function (games) {
            var pool = games.filter(function (g) { return g && g.link && !samePage(g.link); });
            if (!pool.length) throw new Error("empty catalogue");
            location.href = pool[Math.floor(Math.random() * pool.length)].link;
        }).catch(function () {
            btn.classList.remove("ubg-random-busy");
        });
    }

    function init() {
        var nav = document.querySelector(".header-area .main-nav ul.nav");
        if (!nav) return;
        // baked into the page markup since 2026-12-08: just wire it up
        var baked = nav.querySelector(".ubg-random-btn");
        if (baked) {
            baked.addEventListener("click", goRandom);
            baked.addEventListener("pointerenter", function () { loadGames().catch(function () {}); });
            addVote(nav, baked.closest("li"));
            return;
        }
        var li = document.createElement("li");
        li.className = "ubg-random-item";
        var a = document.createElement("a");
        a.className = "ubg-random-btn";
        a.href = "#";
        a.title = "Play a random game";
        // text first, icon second, like the category rows ("Action Games <img>")
        a.innerHTML = '<span class="ubg-random-label">Random</span><i class="fas fa-dice"></i>';
        a.addEventListener("click", goRandom);
        // warm the catalogue so the click navigates instantly
        a.addEventListener("pointerenter", function () { loadGames().catch(function () {}); });
        li.appendChild(a);
        var discord = nav.querySelector('a[href*="discord"]');
        var before = discord ? discord.closest("li") : null;
        nav.insertBefore(li, before && before.parentNode === nav ? before : null);
        addVote(nav, li);
    }

    /* "Vote" pill (Vote Next Games, /vote/) right before Random Game. The red
       dot shows until the visitor has opened the vote page in the last 5
       days -- vote.js writes ubg88_vote_seen -- so it comes back each week
       without this file fetching the round on every page. */
    function addVote(nav, beforeLi) {
        var onVotePage = /^\/vote(\/|\/index\.html)?$/i.test(location.pathname);
        var seen = null;
        try { seen = JSON.parse(localStorage.getItem("ubg88_vote_seen") || "null"); } catch (e) {}
        var fresh = !onVotePage && !(seen && Date.now() - seen.at < 5 * 864e5);
        var bakedVote = nav.querySelector(".ubg-vote-btn");
        if (bakedVote) {
            if (onVotePage) bakedVote.classList.add("is-current");
            if (fresh && !bakedVote.querySelector(".ubg-vote-dot")) {
                var dot = document.createElement("span");
                dot.className = "ubg-vote-dot";
                bakedVote.appendChild(dot);
            }
            return;
        }
        var li = document.createElement("li");
        li.className = "ubg-vote-item";
        var a = document.createElement("a");
        a.className = "ubg-vote-btn" + (onVotePage ? " is-current" : "");
        a.href = "https://unblockedgames88.gitlab.io/vote/";
        a.title = "Vote for the next games";
        a.innerHTML = '<span class="ubg-vote-label">Vote</span><i class="fas fa-check-to-slot"></i>' +
            (fresh ? '<span class="ubg-vote-dot"></span>' : "");
        li.appendChild(a);
        nav.insertBefore(li, beforeLi);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();

/* Header nav layout (2026-12-08). Priority pills are always on screen:
 * New Games + Popular at the front, Vote / Random / Discord at the end.
 * The category pills fill whatever room is left between them; the ones that
 * do not fit drop into a "More" pill whose vertical list opens on hover
 * (tap on touch screens). Adds the Horror / Shooting / Racing categories
 * here too, so the 650 page templates stay untouched. In the <= 1300px
 * hamburger panel every item is listed and More is hidden.
 * Styles: settings.css section 22. */
(function () {
    var BASE = "https://unblockedgames88.gitlab.io/";
    var EXTRA_CATS = [["horror", "Horror"], ["shooting", "Shooting"], ["racing", "Racing"]];
    var MIN_SEARCH = 230;   // px the search box keeps before a category moves into More

    function pill(href, label, icon) {
        var li = document.createElement("li");
        var a = document.createElement("a");
        a.href = href;
        a.textContent = label + " ";
        var img = document.createElement("img");
        img.src = icon;
        img.alt = "";
        a.appendChild(img);
        li.appendChild(a);
        return li;
    }

    function samePath(href) {
        var a = document.createElement("a");
        a.href = href;
        return a.pathname.replace(/\/(index\.html)?$/, "") === location.pathname.replace(/\/(index\.html)?$/, "");
    }

    function init() {
        var nav = document.querySelector(".header-area .main-nav ul.nav");
        if (!nav) return;
        var mainNav = nav.closest(".main-nav");
        var moreLi = nav.querySelector("li.ubg-more-item"), cats, links, newLi, popLi;
        if (moreLi) {
            // baked markup (2026-12-08): pills, More and its list are in the HTML
            cats = Array.prototype.slice.call(nav.querySelectorAll("li.ubg-cat-item"));
            links = Array.prototype.slice.call(moreLi.querySelectorAll(".ubg-more-link"));
            var prio = nav.querySelectorAll("li.ubg-prio-item");
            newLi = prio[0]; popLi = prio[1];
            if (!cats.length || cats.length !== links.length) return;
        } else {
        cats = Array.prototype.filter.call(nav.children, function (li) {
            var a = li.querySelector("a");
            return a && /\/category\//.test(a.getAttribute("href") || "");
        });
        if (!cats.length) return;
        var last = cats[cats.length - 1];
        EXTRA_CATS.forEach(function (c) {
            if (nav.querySelector('a[href$="/category/' + c[0] + '.html"]')) return;
            var li = pill(BASE + "category/" + c[0] + ".html", c[1], BASE + "assets/images/cat/" + c[0] + ".svg");
            last.parentNode.insertBefore(li, last.nextSibling);
            last = li;
            cats.push(li);
        });
        cats.forEach(function (li) { li.classList.add("ubg-cat-item"); });

        newLi = pill(BASE + "category/new-games.html", "New Games", BASE + "assets/images/cat/new.svg");
        popLi = pill(BASE + "category/popular-games.html", "Popular", BASE + "assets/images/cat/popular.svg");
        newLi.className = popLi.className = "ubg-prio-item";
        nav.insertBefore(popLi, nav.firstChild);
        nav.insertBefore(newLi, popLi);

        moreLi = document.createElement("li");
        moreLi.className = "ubg-more-item is-empty";
        moreLi.innerHTML = '<a href="#" class="ubg-more-btn" role="button" aria-haspopup="true" aria-expanded="false">' +
            '<span class="ubg-more-label">More</span><i class="fa-solid fa-chevron-down"></i></a>' +
            '<div class="ubg-more-panel"><div class="ubg-more-list" role="menu"></div></div>';
        last.parentNode.insertBefore(moreLi, last.nextSibling);
        var list = moreLi.querySelector(".ubg-more-list");
        links = cats.map(function (li) {
            var a = li.querySelector("a"), img = li.querySelector("img");
            var l = document.createElement("a");
            l.href = a.href;
            l.className = "ubg-more-link";
            l.setAttribute("role", "menuitem");
            l.innerHTML = '<img src="' + (img ? img.src : "") + '" alt=""><span></span>';
            l.querySelector("span").textContent = a.textContent.trim();
            list.appendChild(l);
            return l;
        });
        }
        var btn = moreLi.querySelector(".ubg-more-btn");

        // the page you are on
        [newLi, popLi].concat(cats).forEach(function (li) {
            var a = li.querySelector("a");
            if (a && samePath(a.href)) a.classList.add("is-current");
        });
        links.forEach(function (l) { if (samePath(l.href)) l.classList.add("is-current"); });

        // --- open / close (hover is pure CSS; this is for tap + keyboard) ---
        function setOpen(on) {
            moreLi.classList.toggle("is-open", on);
            btn.setAttribute("aria-expanded", on ? "true" : "false");
        }
        btn.addEventListener("click", function (e) {
            e.preventDefault();
            setOpen(!moreLi.classList.contains("is-open"));
        });
        document.addEventListener("click", function (e) {
            if (!moreLi.contains(e.target)) setOpen(false);
        });
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape") setOpen(false);
        });
        moreLi.addEventListener("mouseleave", function () { setOpen(false); });

        // --- fit: move categories into More until the row fits ---
        var desk = window.matchMedia("(min-width: 1301px)");
        var search = mainNav && mainNav.querySelector(".search-input");
        function over() {
            if (!mainNav) return false;
            var mr = mainNav.getBoundingClientRect(), nr = nav.getBoundingClientRect();
            return mainNav.scrollWidth > mainNav.clientWidth + 1 ||
                nr.right > mr.right + 1 ||
                (search && search.getBoundingClientRect().width < MIN_SEARCH);
        }
        function fit() {
            cats.forEach(function (li) { li.classList.remove("ubg-ov"); });
            links.forEach(function (l) { l.hidden = true; });
            moreLi.classList.add("is-empty");
            nav.classList.add("ubg-fit");   // CSS first-paint guesses (settings.css 22) stop here
            if (!desk.matches || !over()) return;
            moreLi.classList.remove("is-empty");
            for (var i = cats.length - 1; i >= 0 && over(); i--) {
                cats[i].classList.add("ubg-ov");
                links[i].hidden = false;
            }
            moreLi.classList.toggle("has-current", links.some(function (l) {
                return !l.hidden && l.classList.contains("is-current");
            }));
        }
        var queued = false;
        function refit() {
            if (queued) return;
            queued = true;
            requestAnimationFrame(function () { queued = false; fit(); });
        }
        fit();
        window.addEventListener("resize", refit);
        if (desk.addEventListener) desk.addEventListener("change", refit);
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(refit);
        window.addEventListener("load", refit);
        // the gear button is injected by settings.js after this file
        if (window.MutationObserver && mainNav) new MutationObserver(refit).observe(mainNav, { childList: true });
        setTimeout(refit, 300);
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
