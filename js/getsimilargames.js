// Update
function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
}

// The play-count badge must be looked up under the SAME key that a play
// actually gets recorded under — and recording never touches this JSON's
// "key" field at all: a /game/<slug>.html page records under its own URL
// slug (see playcount.js's currentGameKey()), and a game with no such
// page instead gets counted on click, keyed off this same link. So the
// key is derived from the link's URL here too, never from JSON "key" —
// that field can drift out of sync with the URL (e.g. JSON key
// "eggycar" vs the real URL slug "eggy-car"), which was silently
// stranding real Firebase counts under a key nothing ever displayed.
//   - "https://…/game/amanda-the-adventurer.html" -> "amanda-the-adventurer"
//   - "https://…/d2/dontcrosstheline/"             -> "dontcrosstheline"
// Duplicated from loadallgames.js since this file is loaded standalone on
// game pages (no shared module system between plain <script> includes).
function gameKeyFromLink(link) {
    if (!link) return '';
    var m = link.match(/\/game\/([^\/]+)\.html/i);
    if (m) return m[1].toLowerCase();
    var path = link.replace(/^https?:\/\/[^\/]+/i, '');
    var segs = path.split('/').filter(Boolean);
    return segs.length ? segs[segs.length - 1].toLowerCase() : '';
}

function getGameSimilar() {
    fetch('https://unblockedgames88.gitlab.io/assets/json/allGames.json')
        .then(response => response.json())
        .then(data => {
            var filteredData = data.filter(function(obj) {
                return obj["key"] !== "";
            });
            shuffleArray(filteredData);
            var results = filteredData.slice(0, 36);
            var item = "";
            $.each(results, function(index, value) {
                item += `  <div class="col-lg-2 col-md-3 col-sm-6">
                    <div class="item">
                        <a href="${value.link}"
                           data-game-id="${value.id || value.link}"
                           data-game-name="${value.title}"
                           data-game-img="${value.image}"
                           data-game-key="${gameKeyFromLink(value.link)}">
                            <img src="${value.image}" alt="">
                        </a>
                        <h4>${value.title}${value.link && value.link.indexOf('unblockedgames88.gitlab.io') !== -1 ? `<br><span class="playcount-badge" data-playcount="${gameKeyFromLink(value.link)}">0 Plays <i class="fa-solid fa-gamepad"></i></span>` : ``}</h4>
                    </div>
                </div> `;
            });
            $("#similar_games").html(item);
        });
}
