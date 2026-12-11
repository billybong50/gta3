// firebase-like-config.js
// Like/Dislike feature: separate Firebase project from the play-count one
// (project "ubg88-like"), talked to over plain REST (see likecount.js) --
// same reasoning as firebase-config.js/playcount.js: no SDK needed at this
// site's scale.
//
// TODO: fill in the Realtime Database URL once it's created in the
// Firebase Console (Realtime Database -> shown at the top of the page,
// looks like "https://ubg88-like-default-rtdb.<region>.firebasedatabase.app"
// or "https://ubg88-like-default-rtdb.firebaseio.com").
window.FIREBASE_LIKE_DB_URL = "https://ubg88-like-default-rtdb.firebaseio.com";

// Firebase Console -> Project settings -> General -> "Web API Key".
window.FIREBASE_LIKE_API_KEY = "AIzaSyBlkoGqYaHhh95hm1OItYCSPnQhNCh5dvI";
