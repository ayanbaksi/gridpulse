// Web Push with VAPID. Keys come from the environment, or are generated once and kept in
// the store so subscriptions survive restarts. `webPush` is injectable for tests.
import * as realWebPush from 'web-push';

export function createPushService({ store, webPush = realWebPush, publicKey, privateKey, subject = 'mailto:gridpulse@example.com', logger = console }) {
  let keys = null;

  async function init() {
    if (publicKey && privateKey) keys = { publicKey, privateKey };
    else {
      keys = await store.getSetting('vapid');
      // First writer wins, so two processes starting together end up with the same keys.
      if (!keys) keys = await store.setSettingIfAbsent('vapid', webPush.generateVAPIDKeys());
    }
    webPush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
    return keys.publicKey;
  }

  function validSubscription(sub) {
    return (
      sub &&
      typeof sub.endpoint === 'string' &&
      /^https:\/\//.test(sub.endpoint) &&
      sub.endpoint.length < 1000 &&
      typeof sub.keys?.p256dh === 'string' &&
      typeof sub.keys?.auth === 'string' &&
      sub.keys.p256dh.length < 200 &&
      sub.keys.auth.length < 100
    );
  }

  return {
    init,
    get publicKey() {
      return keys?.publicKey ?? null;
    },
    validSubscription,
    async subscribe(workspaceId, sub, now) {
      return store.savePushSubscription({ workspaceId, endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, createdAt: now });
    },
    unsubscribe: (endpoint) => store.deletePushSubscription(endpoint),
    /** Send to every browser subscribed for a workspace. Gone subscriptions (404/410) are removed. */
    async sendToWorkspace(workspaceId, payload) {
      const subs = await store.listPushSubscriptions(workspaceId);
      const result = { sent: 0, removed: 0, failed: 0 };
      const body = JSON.stringify(payload);
      await Promise.all(
        subs.map(async (sub) => {
          try {
            await webPush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, body, { TTL: 3600, urgency: 'normal', topic: payload.tag?.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined });
            result.sent++;
          } catch (err) {
            if (err.statusCode === 404 || err.statusCode === 410) {
              await store.deletePushSubscription(sub.endpoint);
              result.removed++;
            } else {
              result.failed++;
              logger.warn?.(`[push] send failed: ${err.statusCode ?? ''} ${err.message}`);
            }
          }
        }),
      );
      return result;
    },
  };
}
