// analytics.js
// Real page title + tab-cloak flag (2026-12-08): the Privacy "Tab cloak" in settings.js renames the
// tab (e.g. "Classes"), and GA reads document.title, so cloaked visits were reported under the fake
// name. This file runs in <head> after <title> and before settings.js, so document.title here is the
// real one: pin it for every event on the page. tab_cloak = which cloak the visitor uses ("off",
// "classroom", "docs", "drive", "khan", "google", "custom"); a custom name itself is never sent.
(function() {
    var ID = 'G-D1EM47XK4H';
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + ID;
    document.head.appendChild(s);

    window.dataLayer = window.dataLayer || [];
    function gtag() { window.dataLayer.push(arguments); }
    window.gtag = window.gtag || gtag;

    var realTitle = document.title;
    var cloak = 'off';
    try {
        var st = JSON.parse(localStorage.getItem('ubg88_stealth_v1')) || {};
        if (typeof st.cloak === 'string' && /^[a-z]{1,20}$/.test(st.cloak)) cloak = st.cloak;
    } catch (e) {}

    window.gtag('js', new Date());
    window.gtag('set', { page_title: realTitle });
    window.gtag('set', 'user_properties', { tab_cloak: cloak });
    window.gtag('config', ID, { page_title: realTitle, tab_cloak: cloak });
})();
