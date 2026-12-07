import { sanitizeDiagnosticValue } from './diagnosticStore.js';
import { BUILD_ID } from '../utils/buildInfo.js';

export const DIAGNOSTIC_REPORT_SCHEMA_VERSION = 1;
export const DIAGNOSTIC_BUILD = BUILD_ID;

export function detectBrowserSummary({ userAgent = '', userAgentData = null, platform = '' } = {}) {
  const ua = String(userAgent || '');
  const brands = Array.isArray(userAgentData?.brands) ? userAgentData.brands : [];
  let name = 'Unknown';
  let version = null;

  const brand = brands.find(item =>
    /Edge|Chrome|Chromium|Firefox|Opera/i.test(item.brand) &&
    !/Not.A.Brand/i.test(item.brand)
  );

  if (brand) {
    name = brand.brand.replace('Microsoft Edge', 'Edge').replace('Google Chrome', 'Chrome');
    version = String(brand.version || '').split('.')[0] || null;
  } else {
    const patterns = [
      ['Edge', /EdgA?\/([\d.]+)/],
      ['Opera', /(?:OPR|Opera)\/([\d.]+)/],
      ['Firefox', /Firefox\/([\d.]+)/],
      ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
      ['Safari', /Version\/([\d.]+).*Safari/]
    ];

    for (const [candidate, pattern] of patterns) {
      const match = ua.match(pattern);
      if (match) {
        name = candidate;
        version = match[1].split('.')[0];
        break;
      }
    }
  }

  const platformSource = `${userAgentData?.platform || ''} ${platform || ''} ${ua}`;
  let platformName = 'Unknown';
  if (/Android/i.test(platformSource)) platformName = 'Android';
  else if (/Windows/i.test(platformSource)) platformName = 'Windows';
  else if (/iPhone|iPad|iPod|iOS/i.test(platformSource)) platformName = 'iOS';
  else if (/Mac/i.test(platformSource)) platformName = 'macOS';
  else if (/Linux/i.test(platformSource)) platformName = 'Linux';

  return { name, version, platform: platformName };
}

export function buildDiagnosticReport(data) {
  return sanitizeDiagnosticValue({
    schemaVersion: DIAGNOSTIC_REPORT_SCHEMA_VERSION,
    generatedAt: data.generatedAt,
    extension: {
      ...data.extension,
      build: DIAGNOSTIC_BUILD
    },
    browser: data.browser,
    capabilities: data.capabilities,
    access: data.access,
    settings: data.settings,
    rules: data.rules,
    dnr: data.dnr,
    permissions: data.permissions,
    focusSession: data.focusSession,
    dailyLimits: data.dailyLimits,
    license: data.license,
    telemetry: data.telemetry,
    recentEvents: Array.isArray(data.recentEvents) ? data.recentEvents : []
  });
}

function yesNo(value) {
  return value ? 'yes' : 'no';
}

function formatTimestamp(value) {
  if (!value) return 'not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function formatSanitizedDetail(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const sanitized = sanitizeDiagnosticValue(value);
  return typeof sanitized === 'string' ? sanitized : JSON.stringify(sanitized);
}

export function formatDiagnosticReportText(report) {
  const browserVersion = report.browser?.version ? ` ${report.browser.version}` : '';
  const dnrStatus = report.dnr?.inSync === true ? 'in sync' :
    report.dnr?.inSync === false ? 'out of sync' : 'unknown';
  const dnrCapacityStatus = report.dnr?.withinCapacity === false ? 'exceeded' :
    report.dnr?.maxDynamicRules != null || report.dnr?.maxUnsafeDynamicRules != null
      ? 'within browser limits'
      : 'not reported by browser';
  const focus = report.focusSession || {};
  const lines = [
    'BlockDistraction Diagnostic Report',
    `Generated: ${formatTimestamp(report.generatedAt)}`,
    '',
    '[Extension]',
    `Version: ${report.extension?.version || 'unknown'}`,
    `Build: ${report.extension?.build || DIAGNOSTIC_BUILD}`,
    `Manifest: ${report.extension?.manifestVersion || 'unknown'}`,
    `Browser: ${report.browser?.name || 'Unknown'}${browserVersion}`,
    `Platform: ${report.browser?.platform || 'Unknown'}`,
    '',
    '[Access and settings]',
    `Pro: ${yesNo(report.access?.isPro)}`,
    `Legacy access: ${yesNo(report.access?.isLegacyUser)}`,
    `Diagnostic event history: ${report.access?.eventHistory ? 'available' : 'Pro only'}`,
    `Debug mode: ${yesNo(report.settings?.debugMode)}`,
    `Security mode: ${report.settings?.mode || 'unknown'}`,
    `Active Rule List: ${report.settings?.activeRuleListName || report.settings?.activeRuleListId || 'General'}`,
    `Disabled categories: ${(report.settings?.disabledCategories || []).join(', ') || 'none'}`,
    '',
    '[Rules and DNR]',
    `Stored rules: ${report.rules?.total ?? 0}`,
    `Blacklist rules: ${report.rules?.blacklist ?? 0}`,
    `Whitelist rules: ${report.rules?.whitelist ?? 0}`,
    `Scheduled rules: ${report.rules?.scheduled ?? 0}`,
    `User-disabled rules: ${report.rules?.disabledByUser ?? 0}`,
    `Browser DNR rules: ${report.dnr?.currentCount ?? 0}`,
    `Expected DNR rules: ${report.dnr?.expectedCount ?? 0}`,
    `Expected unsafe DNR rules: ${report.dnr?.expectedUnsafeCount ?? 'not reported'}`,
    `Browser DNR rule limit: ${report.dnr?.maxDynamicRules ?? 'not reported'}`,
    `Browser unsafe DNR rule limit: ${report.dnr?.maxUnsafeDynamicRules ?? 'not reported'}`,
    `DNR rule capacity: ${dnrCapacityStatus}`,
    `DNR integrity: ${dnrStatus}`,
    `Last DNR change/error: ${formatTimestamp(report.dnr?.lastResult?.timestamp)}`,
    `Last DNR failure stage: ${report.dnr?.lastResult?.errorStage || 'none'}`,
    `DNR failure streak: ${report.dnr?.health ? (report.dnr.health.active ? 'active' : 'recovered') : 'not recorded'}`,
    `DNR failure observations (15-minute intervals): ${report.dnr?.health?.observations ?? 0}`,
    `Last DNR failure triggers: ${(report.dnr?.health?.lastFailureTriggers || []).join(', ') || 'not recorded'}`,
    `Last DNR recovery: ${formatTimestamp(report.dnr?.health?.recoveredAt)}`,
    `Last DNR recovery duration (ms): ${report.dnr?.health?.lastRecoveryDurationMs ?? 'not recorded'}`,
    '',
    '[Daily Limits]',
    `Configured rules: ${report.dailyLimits?.configuredRules ?? 0}`,
    `Usage entries: ${report.dailyLimits?.usageEntries ?? 0}`,
    `Last sample: ${formatTimestamp(report.dailyLimits?.tracker?.lastSampleAt)}`,
    `Last sample reason: ${report.dailyLimits?.tracker?.lastReason || 'not recorded'}`,
    `Last resolution: ${report.dailyLimits?.tracker?.resolution || 'not recorded'}`,
    `Active rule ID: ${report.dailyLimits?.tracker?.activeRuleId ?? 'none'}`,
    `Page visibility: ${report.dailyLimits?.tracker?.visibilityState || 'not recorded'}`,
    `Visibility source: ${report.dailyLimits?.tracker?.visibilitySource || 'not recorded'}`,
    `Document focus: ${report.dailyLimits?.tracker?.documentHasFocus === true ? 'yes' : report.dailyLimits?.tracker?.documentHasFocus === false ? 'no' : 'unknown'}`,
    `Last added seconds: ${report.dailyLimits?.tracker?.addedSeconds ?? 0}`,
    `Current usage seconds: ${report.dailyLimits?.tracker?.currentUsageSeconds ?? 0}`,
    `Resolution error: ${report.dailyLimits?.tracker?.errorName || 'none'}`,
    `Last visible sample: ${formatTimestamp(report.dailyLimits?.tracker?.lastVisibleSample?.lastSampleAt)}`,
    `Last visible resolution: ${report.dailyLimits?.tracker?.lastVisibleSample?.resolution || 'not recorded'}`,
    `Last visible window focus required: ${report.dailyLimits?.tracker?.lastVisibleSample?.windowFocusRequired === true ? 'yes' : report.dailyLimits?.tracker?.lastVisibleSample?.windowFocusRequired === false ? 'no' : 'unknown'}`,
    `Last visible window focused: ${report.dailyLimits?.tracker?.lastVisibleSample?.windowFocused === true ? 'yes' : report.dailyLimits?.tracker?.lastVisibleSample?.windowFocused === false ? 'no' : 'unknown'}`,
    `Last visible usage seconds: ${report.dailyLimits?.tracker?.lastVisibleSample?.currentUsageSeconds ?? 'not recorded'}`,
    '',
    '[Permissions and focus]',
    `Host access: ${report.permissions?.hostAccess === true ? 'granted' : report.permissions?.hostAccess === false ? 'missing' : 'unknown'}`,
    `Focus active: ${yesNo(focus.active)}`,
    `Focus mode: ${focus.mode || 'blacklist'}`,
    `Hardcore: ${yesNo(focus.hardcore)}`,
    `Remaining minutes: ${focus.remainingMinutes ?? 0}`,
    '',
    '[License]',
    `Last check: ${formatTimestamp(report.license?.lastCheck?.timestamp)}`,
    `Last check success: ${report.license?.lastCheck ? yesNo(report.license.lastCheck.success) : 'not recorded'}`,
    `Last check reason: ${formatSanitizedDetail(report.license?.lastCheck?.reason, 'not recorded')}`,
    `Last check error: ${formatSanitizedDetail(report.license?.lastCheck?.error, 'none')}`,
    '',
    '[Technical analytics]',
    `Enabled: ${yesNo(report.telemetry?.enabled)}`,
    `Pending days: ${report.telemetry?.pendingDays ?? 0}`,
    `Pending counters: ${report.telemetry?.pendingCounterTotal ?? 0}`,
    `Pending error fingerprints: ${report.telemetry?.pendingErrorFingerprints ?? 0}`,
    `Last delivery success: ${formatTimestamp(report.telemetry?.delivery?.lastSuccessAt)}`,
    `Last delivery failure: ${formatTimestamp(report.telemetry?.delivery?.lastFailureAt)}`,
    `Last delivery failure reason: ${report.telemetry?.delivery?.lastFailureReason || 'not recorded'}`,
    `Last delivery status: ${report.telemetry?.delivery?.lastStatus ?? 'not recorded'}`,
    `Delivery failures: ${report.telemetry?.delivery?.failureCount ?? 0}`,
    `Next delivery attempt: ${formatTimestamp(report.telemetry?.delivery?.nextAttemptAt)}`,
    '',
    `[Recent diagnostic events: ${report.recentEvents?.length || 0}]`
  ];

  for (const event of report.recentEvents || []) {
    lines.push(
      `${formatTimestamp(event.timestamp)} | ${String(event.level || 'info').toUpperCase()} | ${event.source || 'extension'} | ${event.code || 'unknown'} | ${JSON.stringify(event.details || {})}`
    );
  }

  if (report.optionsRecovery) lines.push('', '[Options recovery]', JSON.stringify(report.optionsRecovery, null, 2));
  return lines.join('\n');
}
