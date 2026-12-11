// historyplay.js
// Save and render recently played games using localStorage

var MAX_HISTORY = 12;

// Every localStorage access goes through these two.
//
// 2026-09-23: the five call sites below each read/wrote storage directly and
// parsed the result with a bare JSON.parse, so there were two ways to take
// the whole page's scripts down with an uncaught throw:
//   1. In a private window, or with site data blocked, merely *touching*
//      `localStorage` throws a SecurityError. migrateGameHistoryIds() runs on
//      every DOMContentLoaded, so that threw on every single page load and
//      killed setupGameHistoryEvents() and selfRegisterCurrentGamePage()
//      after it (confirmed in headless Chrome with localStorage stubbed to
//      throw -- it was the only uncaught error on the page).
//   2. A corrupted or truncated 'gameHistory' value made JSON.parse throw
//      with storage working perfectly well.
// Both now degrade to "no history" instead, which is the correct behaviour:
// the feature is a convenience, not something worth breaking a page over.
function readGameHistory() {
    try {
        var parsed = JSON.parse(localStorage.getItem('gameHistory') || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        return [];
    }
}

function writeGameHistory(history) {
    try {
        localStorage.setItem('gameHistory', JSON.stringify(history));
        return true;
    } catch (e) {
        // Blocked storage, or the 5MB quota is full. The in-memory list the
        // caller just built is still correct for this page view.
        return false;
    }
}

// Canonical id for a game: the URL slug ("blockpost" from
// ".../game/blockpost.html"), same convention playcount.js/likecount.js
// use. Falls back to the raw URL for older catalog entries that link
// straight to a raw embed folder instead of a /game/<slug>.html page
// (there's no slug to derive there).
function gameHistoryIdFromUrl(url) {
    if (!url) return null;
    var m = url.match(/\/game\/([^\/]+)\.html(?:[?#]|$)/i);
    return m ? m[1].toLowerCase() : url;
}

// A game page opened from a comment / reply notification carries
// "#c-<comment id>" (or a ?query) -- that must not end up as the
// Recently Played link (2026-10-27: "…/among-us.html#c--P4uOJZ…").
function cleanGameHistoryUrl(url) {
    return url ? String(url).split("#")[0].split("?")[0] : url;
}

// Add a game to history (call this when a user starts a game)
function addGameToHistory(game) {
    // game: {id, name, url, img}
    // The id is always RECOMPUTED from the url here, ignoring whatever
    // the caller passed as `game.id` -- this used to be the actual bug:
    // a card clicked elsewhere on the site could carry a
    // data-game-id built from allGames.json's "id"/"link" field (often
    // the full URL, since most entries have no "id" field at all), while
    // a game page's own self-registration used just the bare slug. Same
    // game, two different ids -> never recognized as a duplicate, so it
    // showed up twice in the list (found 2026-08-28: Bowmasters and
    // Blockpost both duplicated). Recomputing here, in the one place that
    // actually writes to storage, means every caller agrees regardless of
    // what id they happened to pass in.
    var id = gameHistoryIdFromUrl(game.url) || game.id;
    var entry = { id: id, name: game.name, url: cleanGameHistoryUrl(game.url), img: game.img };

    let history = readGameHistory();
    // Remove if already exists
    history = history.filter(g => g.id !== id);
    // Add to top
    history.unshift(entry);
    // Limit to 12 games (was 6 -- raised 2026-09-17 together with the
    // shorter cards in recently-played.css, so twice as many games fit in
    // roughly the same vertical space)
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    writeGameHistory(history);
}

// One-time cleanup for lists saved before the id fix above: re-derive
// every stored entry's id from its url and drop any duplicates that
// result (keeping the earlier -- i.e. more recent -- occurrence, since
// list order is most-recent-first). Safe to call on every page load;
// it's a no-op once a history is already clean.
function migrateGameHistoryIds() {
    let history = readGameHistory();
    if (!history.length) return;
    var seen = {};
    var migrated = [];
    for (var i = 0; i < history.length; i++) {
        var g = history[i];
        var id = gameHistoryIdFromUrl(g.url) || g.id;
        if (seen[id]) continue; // older duplicate of a game already kept -- drop it
        seen[id] = true;
        migrated.push({ id: id, name: g.name, url: cleanGameHistoryUrl(g.url), img: g.img });  // also cleans "#c-…" links saved before the fix
    }
    writeGameHistory(migrated);
}

// Render recently played games
function renderGameHistory() {
    const history = readGameHistory();
    const section = document.getElementById('game-history-section');
    const list = document.getElementById('game-history-list');
    if (!section || !list) return;
    if (!history.length) {
        section.style.display = 'none';
        return;
    }
    section.style.display = '';
    list.innerHTML = history.map((game, idx) => `
        <div class="col-lg-2 col-sm-6 col-md-3" style="margin-bottom:12px;">
            <a href="${game.url}" class="game-history-item"
                data-game-id="${game.id}"
                data-game-name="${game.name}"
                data-game-img="${game.img}">
                <div class="item">
                    <img src="${game.img}" alt="${game.name}">
                    <h4 class="recent-title">${game.name}</h4>
                </div>
            </a>
        </div>
    `).join('');
}

// Auto-detect and save game click
// Only actually does anything on pages that render the history section
// (the homepage) -- on any other page renderGameHistory() is a no-op
// (its own #game-history-section/#game-history-list guard returns early),
// and this click listener is a secondary/redundant path now that game
// pages self-register directly (see below) -- kept because it's harmless
// and covers the same-page case a split second earlier.
function setupGameHistoryEvents() {
    renderGameHistory();
    document.body.addEventListener('click', function(e) {
        let a = e.target.closest('a[data-game-id]');
        if (a) {
            const game = {
                id: a.getAttribute('data-game-id'),
                name: a.getAttribute('data-game-name'),
                url: a.href,
                img: a.getAttribute('data-game-img')
            };
            if (game.id && game.name && game.img) {
                addGameToHistory(game);
            }
        }
    });
}

// Self-registration: the REAL fix for "Recently Played only saves when you
// click from the homepage". Depending on a click listener elsewhere only
// works if that listener happens to be loaded on whatever page you clicked
// from -- it wasn't loaded on game pages (Similar Games), category pages,
// or of course a direct URL visit (no click at all). Instead, every
// /game/<key>.html page reports ITSELF into history as soon as it loads,
// the same way playcount.js records a play on load -- works no matter how
// the page was reached.
function selfRegisterCurrentGamePage() {
    var m = window.location.pathname.match(/\/game\/([^\/]+)\.html$/i);
    if (!m) return; // not a game page
    var id = m[1].toLowerCase();

    var titleEl = document.querySelector('.name-game h1') || document.querySelector('h1');
    var name = titleEl ? titleEl.textContent.trim() : document.title.replace(/\s*-\s*Unblocked Games 88\s*$/i, '').trim();

    var ogImage = document.querySelector('meta[property="og:image"]');
    var img = ogImage ? ogImage.getAttribute('content') : '';

    if (!id || !name || !img) return; // missing data -- skip rather than save a broken entry

    addGameToHistory({
        id: id,
        name: name,
        url: window.location.href,
        img: img
    });
}

document.addEventListener('DOMContentLoaded', function() {
    migrateGameHistoryIds();
    setupGameHistoryEvents();
    selfRegisterCurrentGamePage();
});

// Back button, same tab: the browser restores the homepage from bfcache,
// so DOMContentLoaded never fires again -- the list would still be the one
// rendered BEFORE the game the user just came back from was played. Only
// re-render here (no re-registering): the game page already recorded
// itself on its own load.
window.addEventListener('pageshow', function(e) {
    if (e.persisted) renderGameHistory();
});
