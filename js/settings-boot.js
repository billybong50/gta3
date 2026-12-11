/* settings-boot.js -- applies the saved theme / theater / cursor settings.
   MUST be loaded in <head> as a plain synchronous <script src> (no defer,
   no async, not at the end of <body>): it has to run before the first paint,
   or a visitor who chose Light gets a flash of the dark background on every
   page load. Pairs with css/settings.css + js/settings.js (the drawer UI).
   Cursor: "pointer" field (ids = CURSORS in settings.js), drawn from
   /assets/images/cursors/cursor-<id>.png via --site-cursor. First visit = random
   game cursor (saved); an unknown id just 404s and falls back to the normal pointer. */
(function(){try{
  var d=document.documentElement, s={};
  try{ s=JSON.parse(localStorage.getItem("app_settings_v1"))||{}; }catch(e){}
  var t = s.theme === "light" ? "light" : "dark";
  d.setAttribute("data-theme", t);
  d.style.colorScheme = t;              /* keeps scrollbars/form controls in step */
  d.setAttribute("data-theater", s.theater === "on" ? "on" : "off");
  var c = s.pointer;
  /* drivemad: cursor removed 21/11/2026 (DMCA) -- re-roll it */
  if (!/^[a-z0-9]{2,24}$/.test(c || "") || c === "drivemad") {
    /* First visit: every visitor gets a random game cursor, saved so it stays
       the same on every page. Game ids only (no classic/system). */
    var L = "granny brotato retrobowl bitlife gladihoppers eaglercraft hollowknight polytrack geometry ragdollarchers aquapark spacewaves ragdollhit leveldevil footballbros waverider getyoked kartbros escaperoad twovtwo kickthebuddy baldi amongus freddy brainrot chillguy".split(" ");
    c = L[Math.floor(Math.random() * L.length)];
    s.pointer = c;
    try { localStorage.setItem("app_settings_v1", JSON.stringify(s)); } catch (e) {}
  }
  d.setAttribute("data-cursor", c);
  if (c !== "system") d.style.setProperty("--site-cursor", "url(/assets/images/cursors/cursor-" + c + ".png)");
}catch(e){}})();
