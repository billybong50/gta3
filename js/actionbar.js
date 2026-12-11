// actionbar.js
// Wires up the Poki-style action bar (like/dislike handled by
// likecount.js -- this file only handles the fullscreen button, the pop
// click-animation, and the share menu). Shared across every game page
// instead of duplicating this as an inline <script> per file.
(function() {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // ---- Fullscreen helpers (kem prefix cho trinh duyet cu) ----------------
    function fsElement() {
        return document.fullscreenElement
            || document.webkitFullscreenElement
            || document.mozFullScreenElement
            || document.msFullscreenElement
            || null;
    }

    function enterFullscreen(el) {
        var fn = el.requestFullscreen
              || el.webkitRequestFullscreen
              || el.mozRequestFullScreen
              || el.msRequestFullscreen;
        if (!fn) return Promise.reject(new Error('Fullscreen API not supported'));
        try { return Promise.resolve(fn.call(el)); }
        catch (e) { return Promise.reject(e); }
    }

    function exitFullscreen() {
        var fn = document.exitFullscreen
              || document.webkitExitFullscreen
              || document.mozCancelFullScreen
              || document.msExitFullscreen;
        if (!fn) return Promise.resolve();
        try { return Promise.resolve(fn.call(document)); }
        catch (e) { return Promise.resolve(); }
    }

    // Tra focus ve iframe game. Thieu buoc nay thi game mat ban phim sau khi
    // bat fullscreen (WASD / mui ten khong an, khong bao loi gi).
    function focusGame() {
        var frame = document.getElementById('frame-game');
        if (!frame) return;
        var iframe = (frame.tagName === 'IFRAME') ? frame : frame.querySelector('iframe');
        if (!iframe || !iframe.contentWindow) return;
        [0, 60, 200, 450].forEach(function(d) {
            setTimeout(function() {
                try { iframe.contentWindow.focus(); } catch (e) {}
            }, d);
        });
    }

    function init() {
        var bar = document.querySelector('.poki-actionbar');
        if (!bar) return; // page has no action bar

        document.querySelectorAll('.poki-btn').forEach(function(btn) {
            btn.addEventListener('click', function() {
                btn.classList.remove('poki-pop');
                void btn.offsetWidth; // restart the animation even on rapid re-clicks
                btn.classList.add('poki-pop');
            });
        });

        var fullscreenBtn = document.getElementById('btnPokiFullscreen');
        if (fullscreenBtn) {
            fullscreenBtn.addEventListener('click', function() {
                var frame = document.getElementById('frame-game');
                if (!frame) return;

                if (fsElement()) {
                    exitFullscreen().then(focusGame);
                } else {
                    enterFullscreen(frame)
                        .then(focusGame)
                        .catch(function(e) {
                            // Truoc day loi nay bi nuot im lang. Nguyen nhan hay gap:
                            // the <iframe> thieu thuoc tinh allowfullscreen.
                            console.warn('[actionbar] requestFullscreen bi tu choi:', e);
                        });
                }
                fullscreenBtn.blur(); // nha focus khoi nut, neu khong no giu lai focus
            });

            // Doi icon expand <-> compress, va tra focus ve game du thoat
            // fullscreen bang nut, bang phim Esc hay bang F11.
            ['fullscreenchange', 'webkitfullscreenchange',
             'mozfullscreenchange', 'MSFullscreenChange'].forEach(function(ev) {
                document.addEventListener(ev, function() {
                    var on = !!fsElement();
                    var icon = fullscreenBtn.querySelector('i');
                    if (icon) {
                        icon.classList.toggle('fa-expand', !on);
                        icon.classList.toggle('fa-compress', on);
                    }
                    fullscreenBtn.setAttribute('data-tooltip', on ? 'Exit Fullscreen' : 'Fullscreen');
                    focusGame();
                });
            });
        }

        // Click vao vien/nen quanh iframe thi tra focus ve game.
        // (Gop tu fullscreen.js - day la thu duy nhat file do lam ma file nay chua co.)
        // Chi gioi han trong khung game, KHONG bat click toan trang.
        document.querySelectorAll('.parent_frame, .main_game').forEach(function(el) {
            el.addEventListener('pointerup', function(e) {
                var t = e.target;
                if (t && t.closest && t.closest('a, button, input, textarea, select, [contenteditable]')) return;
                focusGame();
            });
        });

        var shareBtn = document.getElementById('btnShare');
        var shareMenu = document.getElementById('shareMenu');
        if (!shareBtn || !shareMenu) return;

        function shareLinks() {
            var url = encodeURIComponent(window.location.href);
            var title = encodeURIComponent(document.title);
            return {
                facebook: 'https://www.facebook.com/sharer/sharer.php?u=' + url,
                twitter: 'https://twitter.com/intent/tweet?url=' + url + '&text=' + title,
                whatsapp: 'https://wa.me/?text=' + title + '%20' + url
            };
        }

        shareBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            if (navigator.share) {
                navigator.share({ title: document.title, url: window.location.href }).catch(function() {});
                return;
            }
            shareMenu.classList.toggle('open');
        });

        shareMenu.querySelectorAll('a[data-share]').forEach(function(a) {
            a.addEventListener('click', function(e) {
                e.preventDefault();
                var kind = a.getAttribute('data-share');
                shareMenu.classList.remove('open');
                if (kind === 'copy') {
                    var text = window.location.href;
                    if (navigator.clipboard) {
                        navigator.clipboard.writeText(text).catch(function() {});
                    }
                    var original = a.innerHTML;
                    a.innerHTML = '<span class="share-icon">✅</span> Link copied!';
                    setTimeout(function() { a.innerHTML = original; }, 1500);
                    return;
                }
                var links = shareLinks();
                if (links[kind]) window.open(links[kind], '_blank', 'noopener,width=600,height=500');
            });
        });

        document.addEventListener('click', function(e) {
            if (!shareMenu.contains(e.target) && e.target !== shareBtn) {
                shareMenu.classList.remove('open');
            }
        });
    }
})();
