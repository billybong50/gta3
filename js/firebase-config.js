// firebase-config.js
// Play-count feature: talks to Firebase Realtime Database + Firebase Auth
// (Anonymous sign-in) over their plain REST APIs, so no Firebase SDK needs
// to be loaded on the page.
window.FIREBASE_DB_URL = "https://ubg88count-default-rtdb.firebaseio.com";

// Firebase Console -> Project settings -> General -> "Web API Key"
// (shown at the project level; you do NOT need to register a Web App to
// get it). Needed so this device can sign in anonymously and get a UID —
// Realtime Database rules use that UID to allow each device to count at
// most one play per game, ever.
window.FIREBASE_WEB_API_KEY = "AIzaSyCCXjUwYTinwF8Cf4gXzm0WpQKxe0szz10";
