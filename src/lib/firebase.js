import { initializeApp } from "firebase/app";
import { getFirestore, enableIndexedDbPersistence } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getAnalytics } from "firebase/analytics";
import { getMessaging } from "firebase/messaging";
import { firebaseConfig } from "../config";

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Initialize Analytics (optional but included as per user config)
let analytics;
if (typeof window !== 'undefined') {
  analytics = getAnalytics(app);
}

export const db_fs = getFirestore(app);

if (typeof window !== 'undefined') {
  enableIndexedDbPersistence(db_fs).catch((err) => {
    if (err.code === 'failed-precondition') {
      console.warn("Firestore persistence failed (multiple tabs open)");
    } else if (err.code === 'unimplemented') {
      console.warn("Firestore persistence unimplemented in this browser");
    }
  });
}

export const storage = getStorage(app);
export const messaging = typeof window !== 'undefined' ? getMessaging(app) : null;

export default app;
