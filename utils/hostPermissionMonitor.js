export const REQUIRED_HOST_ORIGINS = ['*://*/*'];
export const PERMISSION_CHECK_PERSIST_INTERVAL_MS = 15 * 60 * 1000;

export function affectsRequiredHostAccess(origins = []) {
  return Array.isArray(origins) && origins.some(origin =>
    REQUIRED_HOST_ORIGINS.includes(origin) || origin === '<all_urls>'
  );
}

export function createHostPermissionMonitor({
  permissionsApi,
  tabsApi,
  runtimeApi,
  diagnosticStore,
  logger = console,
  now = () => Date.now()
}) {
  let inFlight = null;
  // Transition history must survive a failed diagnostic write for this worker.
  // It never substitutes for the next native query or changes its answer.
  let lastKnownHostAccess;

  async function openOnboarding() {
    const onboardingUrl = runtimeApi.getURL('onboarding/onboarding.html');
    const tabs = await tabsApi.query({ url: onboardingUrl });
    if (tabs.length > 0) return false;
    await tabsApi.create({ url: onboardingUrl });
    return true;
  }

  async function runCheck({
    reason = 'unknown',
    notifyIfMissing = false,
    assumeMissing = false
  } = {}) {
    const diagnosticFailures = [];
    async function diagnostic(phase, operation) {
      try { return await operation(); }
      catch (error) {
        diagnosticFailures.push({ phase, error });
        logger.warn(`Host permission diagnostics failed (${phase}):`, error);
        return undefined;
      }
    }

    let granted = true;
    let permissionFailed = false, permissionError;
    try {
      if (assumeMissing) {
        granted = false;
      } else if (typeof permissionsApi?.contains === 'function') {
        granted = await permissionsApi.contains({ origins: REQUIRED_HOST_ORIGINS });
      } else {
        logger.warn('Permissions API not available. Assuming host access is granted.');
      }
    } catch (error) {
      permissionFailed = true;
      permissionError = error;
      granted = false;
      logger.error('Error checking host permissions:', error);
    }

    // Diagnostic availability cannot prevent the native query above.
    const previousState = await diagnostic('state_read', () => diagnosticStore.getState());
    const previousCheck = previousState?.lastPermissionCheck;
    const persistedAccess = typeof previousCheck?.hostAccess === 'boolean' ? previousCheck.hostAccess : undefined;
    const previousHostAccess = lastKnownHostAccess ?? persistedAccess;
    const checkedAt = now();

    if (permissionFailed) {
      await diagnostic('state_write', () => diagnosticStore.updateState({
        lastPermissionCheck: {
          timestamp: checkedAt, hostAccess: null, reason,
          error: permissionError?.message || String(permissionError)
        }
      }));
      await diagnostic('event_write', () => diagnosticStore.recordEvent('error', 'permissions', 'check_failed', {
        reason, error: permissionError
      }));
      return {
        granted: false, previousHostAccess, transitionedToMissing: false,
        transitionedToGranted: false, notified: false, error: permissionError,
        ...(diagnosticFailures.length ? { diagnosticFailures } : {})
      };
    }

    const transitionedToMissing = granted === false && previousHostAccess !== false;
    const transitionedToGranted = granted === true && previousHostAccess === false;
    lastKnownHostAccess = granted;
    const previousTimestamp = Number(previousCheck?.timestamp);
    const shouldPersistCheck =
      reason !== 'scheduled_alarm' ||
      persistedAccess !== granted ||
      previousCheck?.error != null ||
      !Number.isFinite(previousTimestamp) ||
      previousTimestamp <= 0 ||
      checkedAt < previousTimestamp ||
      checkedAt - previousTimestamp >= PERMISSION_CHECK_PERSIST_INTERVAL_MS;

    if (shouldPersistCheck) {
      await diagnostic('state_write', () => diagnosticStore.updateState({
        lastPermissionCheck: {
          timestamp: checkedAt,
          hostAccess: granted,
          reason
        }
      }));
    }

    if (transitionedToMissing) {
      await diagnostic('event_write', () => diagnosticStore.recordEvent('warn', 'permissions', 'host_access_missing', { reason }));
    } else if (transitionedToGranted) {
      await diagnostic('event_write', () => diagnosticStore.recordEvent('info', 'permissions', 'host_access_restored', { reason }));
    }

    let notified = false;
    let notificationError;
    if (!granted && (notifyIfMissing || transitionedToMissing)) {
      logger.warn(`Host permission is missing (${reason}). Opening onboarding.`);
      try { notified = await openOnboarding(); }
      catch (error) {
        notificationError = error;
        logger.error('Host permission onboarding failed:', error);
        await diagnostic('event_write', () => diagnosticStore.recordEvent('error', 'permissions', 'onboarding_failed', { reason, error }));
      }
    }

    return {
      granted,
      previousHostAccess,
      transitionedToMissing,
      transitionedToGranted,
      notified,
      ...(notificationError ? { notificationError } : {}),
      ...(diagnosticFailures.length ? { diagnosticFailures } : {})
    };
  }

  function check(options = {}) {
    if (inFlight) return inFlight;
    inFlight = runCheck(options)
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  return { check };
}
