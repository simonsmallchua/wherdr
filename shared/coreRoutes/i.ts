// Core-mode routes added by lot I (WHR-244). See shared/coreRoutes.ts.
// Push: subscriptions, device settings, the test notification and tray reconciliation.
export default ['push/subscribe', 'push/unsubscribe', 'push/devices', 'push/quiet', 'push/test', 'push/tray'] as string[]
