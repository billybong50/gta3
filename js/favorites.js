// favorites.js
// "Favorite Games" -- a per-device list saved in localStorage only (no
// Firebase, no account): instant to read/write and it never leaves the
// browser it was made on.
//
// Two jobs in one file:
//   1) On a /game/<slug>.html page: wire the heart button in the
//      Poki-style action bar (add / remove the current game).
//   2) On the homepage: render the Favorite Games section above Recently
//      Played, each card with its own remove button.
//
// The id of a game is the URL slug -- the SAME convention playcount.js,
// likecount.js and historyplay.js use -- so a game is one entry
// everywhere, no matter which page added it.
(function() {
    'use strict';

    var STORAGE_KEY = 'ubg88_favorites';
    var MAX_FAVORITES = 48;

    // ---- storage helpers --------------------------------------------------
    // Every read/write is wrapped: localStorage throws in private mode and
    // when site data is blocked, and a crash here would take the whole
    // action bar down with it.
    function readFavorites() {
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            var list = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(list)) return [];
            return list.filter(function(g) {
                return g && g.id && g.name && g.url && g.img;
            });
        } catch (e) {
            return [];
        }
    }

    function writeFavorites(list) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_FAVORITES)));
            return true;
        } catch (e) {
            return false;
        }
    }

    function favoriteIdFromUrl(url) {
        if (!url) return null;
        var m = String(url).match(/\/game\/([^\/]+)\.html(?:[?#]|$)/i);
        return m ? m[1].toLowerCase() : String(url);
    }

    function isFavorite(id) {
        return readFavorites().some(function(g) { return g.id === id; });
    }

    // Returns 'added' | 'removed' | 'full'.
    // At the cap we refuse instead of silently dropping the oldest entry:
    // a favorite is something the user picked on purpose, so losing one
    // without being told would be worse than being asked to make room.
    function toggleFavorite(entry) {
        var list = readFavorites();
        var idx = -1;
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === entry.id) { idx = i; break; }
        }
        if (idx > -1) {
            list.splice(idx, 1);
            writeFavorites(list);
            return 'removed';
        }
        if (list.length >= MAX_FAVORITES) return 'full';
        list.unshift({
            id: entry.id,
            name: entry.name,
            url: entry.url,
            img: entry.img,
            ts: Date.now()
        });
        writeFavorites(list);
        return 'added';
    }

    function removeFavorite(id) {
        var list = readFavorites().filter(function(g) { return g.id !== id; });
        writeFavorites(list);
        return list;
    }

    function escapeHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // ---- toast ------------------------------------------------------------
    var toastTimer = null;
    function toast(message, kind) {
        var el = document.getElementById('ubgFavToast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'ubgFavToast';
            el.className = 'ubg-fav-toast';
            document.body.appendChild(el);
        }
        el.className = 'ubg-fav-toast ubg-fav-toast-' + (kind || 'info');
        el.textContent = message;
        // restart the slide-in even when a toast is already showing
        void el.offsetWidth;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function() { el.classList.remove('show'); }, 2600);
    }

    // ---- 1) game page: the heart button -----------------------------------
    function currentGameFromPage() {
        var m = window.location.pathname.match(/\/game\/([^\/]+)\.html$/i);
        if (!m) return null;

        var titleEl = document.querySelector('.name-game h1') || document.querySelector('h1');
        var name = titleEl
            ? titleEl.textContent.trim()
            : document.title.replace(/\s*-\s*Unblocked Games 88\s*$/i, '').trim();

        var og = document.querySelector('meta[property="og:image"]');
        var img = og ? og.getAttribute('content') : '';

        if (!name || !img) return null;
        return { id: m[1].toLowerCase(), name: name, url: window.location.href, img: img };
    }

    function paintFavButton(btn, on) {
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.setAttribute('data-tooltip', on ? 'Remove from Favorites' : 'Add to Favorites');
    }

    function setupFavButton() {
        var btn = document.getElementById('btnFavorite');
        if (!btn) return;

        var game = currentGameFromPage();
        if (!game) { btn.style.display = 'none'; return; }

        paintFavButton(btn, isFavorite(game.id));

        btn.addEventListener('click', function() {
            var result = toggleFavorite(game);
            if (result === 'full') {
                toast('Favorites is full (' + MAX_FAVORITES + '). Remove one on the home page first.', 'warn');
                return;
            }
            paintFavButton(btn, result === 'added');
            if (result === 'added') {
                btn.classList.remove('fav-burst');
                void btn.offsetWidth;
                btn.classList.add('fav-burst');
                toast('Added to Favorites ❤', 'ok');
            } else {
                toast('Removed from Favorites', 'info');
            }
        });
    }

    // ---- 2) homepage: the Favorite Games section --------------------------
    // Up to 48 games, but the section never grows past two rows: the cards
    // are cut into "pages" of (columns x 2) and the pages sit side by side
    // in a horizontal scroll-snap strip (swipe on touch, arrows on desktop).
    // Columns follow the same breakpoints as favorites.css.
    function favColumns() {
        var w = window.innerWidth || document.documentElement.clientWidth;
        if (w <= 575) return 2;
        if (w <= 991) return 3;
        if (w <= 1200) return 4;
        return 6;
    }

    var renderedCols = 0;

    function cardHtml(game) {
        var name = escapeHtml(game.name);
        return '' +
            '<div class="fav-card" data-fav-id="' + escapeHtml(game.id) + '">' +
                '<a class="fav-link" href="' + escapeHtml(game.url) + '"' +
                    ' data-game-id="' + escapeHtml(game.id) + '"' +
                    ' data-game-name="' + name + '"' +
                    ' data-game-img="' + escapeHtml(game.img) + '">' +
                    '<span class="fav-thumb">' +
                        '<img src="' + escapeHtml(game.img) + '" alt="' + name + '" loading="lazy">' +
                    '</span>' +
                    '<span class="fav-name">' + name + '</span>' +
                '</a>' +
                '<button type="button" class="fav-remove" data-fav-remove="' + escapeHtml(game.id) + '"' +
                    ' title="Remove from Favorites" aria-label="Remove ' + name + ' from Favorites">' +
                    '<i class="fa-solid fa-xmark"></i>' +
                '</button>' +
            '</div>';
    }

    function currentPage(list) {
        var w = list.clientWidth || 1;
        return Math.round(list.scrollLeft / w);
    }

    function pageCount(list) {
        return list.querySelectorAll('.fav-page').length;
    }

    function updateNav() {
        var list = document.getElementById('favorites-list');
        var nav = document.getElementById('favorites-nav');
        if (!list || !nav) return;
        var total = pageCount(list);
        if (total <= 1) { nav.style.display = 'none'; return; }
        nav.style.display = '';
        var page = Math.min(currentPage(list), total - 1);
        var label = nav.querySelector('.fav-page-label');
        if (label) label.textContent = (page + 1) + ' / ' + total;
        var prev = nav.querySelector('[data-fav-nav="prev"]');
        var next = nav.querySelector('[data-fav-nav="next"]');
        if (prev) prev.disabled = page <= 0;
        if (next) next.disabled = page >= total - 1;
    }

    function goToPage(page, smooth) {
        var list = document.getElementById('favorites-list');
        if (!list) return;
        var total = pageCount(list);
        page = Math.max(0, Math.min(page, total - 1));
        var left = page * list.clientWidth;
        if (smooth && list.scrollTo) {
            list.scrollTo({ left: left, behavior: 'smooth' });
        } else {
            list.scrollLeft = left;
        }
        updateNav();
    }

    function renderFavorites() {
        var section = document.getElementById('favorites-section');
        var list = document.getElementById('favorites-list');
        if (!section || !list) return;

        // stay on the same page after a remove / resize re-render
        var keepPage = list.querySelector('.fav-page') ? currentPage(list) : 0;

        var favorites = readFavorites();
        if (!favorites.length) {
            section.style.display = 'none';
            list.innerHTML = '';
            updateNav();
            return;
        }
        section.style.display = '';

        var counter = document.getElementById('favorites-count');
        if (counter) counter.textContent = favorites.length + '/' + MAX_FAVORITES;

        var cols = favColumns();
        var perPage = cols * 2;
        renderedCols = cols;
        var pages = [];
        for (var i = 0; i < favorites.length; i += perPage) {
            pages.push('<div class="fav-page">' +
                favorites.slice(i, i + perPage).map(cardHtml).join('') +
                '</div>');
        }
        list.innerHTML = '<div class="fav-track">' + pages.join('') + '</div>';

        goToPage(keepPage, false);
    }

    function setupFavoritesSection() {
        var list = document.getElementById('favorites-list');
        if (!list) return;

        renderFavorites();

        list.addEventListener('click', function(e) {
            var btn = e.target.closest ? e.target.closest('[data-fav-remove]') : null;
            if (!btn) return;
            // the button sits inside the card, not inside the <a>, but a
            // stray click still shouldn't navigate
            e.preventDefault();
            e.stopPropagation();
            var id = btn.getAttribute('data-fav-remove');
            var card = btn.closest('.fav-card');
            if (card) card.classList.add('removing');
            removeFavorite(id);
            // let the shrink animation finish before re-rendering
            setTimeout(renderFavorites, 180);
        });

        // Another tab (or another homepage tab) changed the list -- keep
        // this one in sync instead of showing a stale section.
        window.addEventListener('storage', function(e) {
            if (e.key === STORAGE_KEY) renderFavorites();
        });

        // Arrows + "2 / 4" label under the strip.
        var nav = document.getElementById('favorites-nav');
        if (nav) {
            nav.addEventListener('click', function(e) {
                var b = e.target.closest ? e.target.closest('[data-fav-nav]') : null;
                if (!b || b.disabled) return;
                var step = b.getAttribute('data-fav-nav') === 'next' ? 1 : -1;
                goToPage(currentPage(list) + step, true);
            });
        }

        // Swipe / trackpad / scrollbar: keep the label in step.
        var scrollTimer = null;
        list.addEventListener('scroll', function() {
            clearTimeout(scrollTimer);
            scrollTimer = setTimeout(updateNav, 60);
        }, { passive: true });

        // Crossing a breakpoint changes how many cards fit on a page.
        var resizeTimer = null;
        window.addEventListener('resize', function() {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(function() {
                if (favColumns() !== renderedCols) renderFavorites();
                else goToPage(currentPage(list), false);
            }, 120);
        });

        // Same tab, Back button: the browser restores the homepage from
        // bfcache, so DOMContentLoaded never fires again and the section
        // would still show a game the user just un-hearted on the game
        // page it came from. Re-read storage on every restore.
        window.addEventListener('pageshow', function(e) {
            if (e.persisted) renderFavorites();
        });
    }

    function init() {
        setupFavButton();
        setupFavoritesSection();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Exposed for the console / future pages that want to reuse the list.
    window.UBGFavorites = {
        get: readFavorites,
        has: isFavorite,
        toggle: toggleFavorite,
        remove: removeFavorite,
        render: renderFavorites,
        idFromUrl: favoriteIdFromUrl,
        MAX: MAX_FAVORITES
    };
})();
