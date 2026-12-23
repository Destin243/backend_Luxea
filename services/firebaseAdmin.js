const { getApps, initializeApp, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');

let messaging;
let unavailable = false;

function obtenirMessagerieFirebase() {
  if (messaging || unavailable) return messaging || null;
  const serialized = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serialized) {
    unavailable = true;
    return null;
  }
  try {
    const credentials = JSON.parse(serialized);
    const app = getApps()[0] || initializeApp({
      credential: cert(credentials),
      projectId: credentials.project_id || 'luxea-e770e',
    });
    messaging = getMessaging(app);
    return messaging;
  } catch (_) {
    unavailable = true;
    console.error('Initialisation Firebase Admin impossible; les notifications push sont suspendues.');
    return null;
  }
}

module.exports = { obtenirMessagerieFirebase };
