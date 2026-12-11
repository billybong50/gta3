//Update Load ADS WGPlayer
(function() {
    // Tạo thẻ <link> dns-prefetch
    // 
    var link = document.createElement("link");
    link.rel = "dns-prefetch";
    link.href = "https://universal.wgplayer.com";
    document.head.appendChild(link);

    // Tạo thẻ <script> quảng cáo
    var a = document.createElement("script"),
        m = document.getElementsByTagName("script")[0];
    a.async = true;
    a.fetchPriority = "high";
    a.src = "https://universal.wgplayer.com/tag/?lh=" + window.location.hostname +
        "&wp=" + window.location.pathname +
        "&ws=" + window.location.search;
    m.parentNode.insertBefore(a, m);
})();
