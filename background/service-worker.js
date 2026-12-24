// Background Service Worker for Vibe Incident Email Alerter v2.2 (Manifest V3 - Chrome & Edge)
// Auto-injects into open mail tabs, guarantees offscreen audio handshake, and triggers on every new matching email.

const DEFAULT_KEYWORDS = [
  'vibe on call',
  'you are being paged',
  'cibranium labs'
];

const DEFAULT_SETTINGS = {
  enabled: true,
  awayMode: false,
  monitoredEmail: '',
  mailProvider: 'auto',
  keywords: DEFAULT_KEYWORDS,
  matchMode: 'smart',
  senderFilter: '',
  unreadOnly: false,
  alertOnExistingUnread: true,
  loopSound: true,
  soundType: 'pagerduty',
  volume: 0.9,
  escalateVolume: true,
  voiceReadout: false,
  autoReconnectTab: false,
  screenStrobe: true,
  autoOpenEmail: true,
  autoPopWindow: true,
  connLostAlert: true,
  autoCopyIncident: false,
  desktopNotification: true,
  inPageBanner: true
};

const DEFAULT_ALARM_STATE = {
  active: false,
  incident: null,
  acknowledgedAt: null
};

const WEBMAIL_URL_PATTERNS = [
  'https://mail.google.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://outlook.live.com/*',
  'https://outlook.cloud.microsoft/*'
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Automatically inject content.css & content.js into any already-open Outlook/Gmail tabs!
async function ensureContentScriptsInOpenMailTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: WEBMAIL_URL_PATTERNS });
    for (const tab of tabs) {
      if (!tab.id) continue;
      let isAlive = false;
      try {
        const res = await chrome.tabs.sendMessage(tab.id, { type: 'PING_VIBE_CONTENT' });
        if (res && res.ok) isAlive = true;
      } catch (_e) {
        isAlive = false;
      }

      if (!isAlive) {
        try {
          await chrome.scripting.insertCSS({
            target: { tabId: tab.id },
            files: ['content/content.css']
          });
        } catch (_e) {}
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content/content.js']
          });
        } catch (_e) {}
      }
    }
  } catch (err) {
    console.warn('Error ensuring content scripts in open mail tabs:', err);
  }
}

async function initializeDefaults() {
  try {
    const stored = await chrome.storage.local.get([
      'settings',
      'alarmState',
      'incidentHistory',
      'seenEmailIds',
      'connectionHealth'
    ]);

    const updates = {};
    if (!stored.settings) {
      updates.settings = DEFAULT_SETTINGS;
    } else {
      const merged = { ...DEFAULT_SETTINGS, ...stored.settings };
      if (!stored.settings.soundType || stored.settings.soundType === 'siren') {
        merged.soundType = 'pagerduty';
      }
      updates.settings = merged;
    }

    // Always start with alarmState inactive on startup/reload so opening mail never triggers a stale alarm
    updates.alarmState = DEFAULT_ALARM_STATE;

    if (!Array.isArray(stored.incidentHistory)) {
      updates.incidentHistory = [];
    }

    if (!Array.isArray(stored.seenEmailIds)) {
      updates.seenEmailIds = [];
    }

    if (!stored.connectionHealth) {
      updates.connectionHealth = {
        connected: false,
        online: true,
        errorReason: '',
        lastHeartbeatAt: null,
        connectedSince: Date.now()
      };
    }

    await chrome.storage.local.set(updates);
    await chrome.alarms.create('vibe-heartbeat-scan', { periodInMinutes: 0.4 });
    await ensureContentScriptsInOpenMailTabs();
    await check24x7ConnectionHealth(false);
  } catch (err) {
    console.error('Error initializing defaults:', err);
  }
}

async function syncBadgeWithState(alarmState, settings, connectionHealth) {
  try {
    if (alarmState && alarmState.active) {
      await chrome.action.setBadgeText({ text: 'PAGE' });
      await chrome.action.setBadgeBackgroundColor({ color: '#DC2626' });
      return;
    }
    if (settings && settings.enabled === false) {
      await chrome.action.setBadgeText({ text: 'OFF' });
      await chrome.action.setBadgeBackgroundColor({ color: '#6B7280' });
      return;
    }
    if (connectionHealth && connectionHealth.connected === false) {
      await chrome.action.setBadgeText({ text: 'ERR' });
      await chrome.action.setBadgeBackgroundColor({ color: '#EF4444' });
      return;
    }
    if (settings && settings.awayMode) {
      await chrome.action.setBadgeText({ text: 'AWAY' });
      await chrome.action.setBadgeBackgroundColor({ color: '#8B5CF6' });
      return;
    }
    await chrome.action.setBadgeText({ text: '24/7' });
    await chrome.action.setBadgeBackgroundColor({ color: '#10B981' });
  } catch (err) {
    console.error('Error updating badge:', err);
  }
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen || !chrome.offscreen.createDocument) {
    return false;
  }

  const offscreenUrl = chrome.runtime.getURL('offscreen/offscreen.html');

  if (chrome.runtime.getContexts) {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    if (existingContexts.length > 0) {
      return true;
    }
  } else if (chrome.offscreen.hasDocument) {
    const hasDoc = await chrome.offscreen.hasDocument();
    if (hasDoc) {
      return true;
    }
  }

  const { offscreenLock = 'idle' } = await chrome.storage.session.get('offscreenLock');
  if (offscreenLock === 'creating') {
    await sleep(150);
    return true;
  }

  await chrome.storage.session.set({ offscreenLock: 'creating' });
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Play PagerDuty or custom alarm sound when a Vibe On-Call incident email arrives.'
    });
    await sleep(120);
    return true;
  } catch (err) {
    if (String(err.message).includes('Only a single offscreen')) {
      return true;
    }
    console.error('Error creating offscreen document:', err);
    return false;
  } finally {
    await chrome.storage.session.set({ offscreenLock: 'idle' });
  }
}

async function startOffscreenAlarm({
  soundType = 'pagerduty',
  volume = 0.9,
  loop = false,
  maxPlays = 3,
  escalateVolume = true,
  voiceReadout = false,
  voiceText = ''
}) {
  try {
    const ready = await ensureOffscreenDocument();
    if (!ready) {
      return false;
    }
    const { customAudioDataUrl = '' } = await chrome.storage.local.get('customAudioDataUrl');

    // Retry up to 4 times in case offscreen.js is still finishing script load
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'OFFSCREEN_START_AUDIO',
          soundType,
          volume,
          loop,
          maxPlays,
          customAudioDataUrl,
          escalateVolume,
          voiceReadout,
          voiceText
        });
        if (res && res.ok) {
          return true;
        }
      } catch (_e) {}
      await sleep(120);
    }
    return false;
  } catch (err) {
    console.error('Failed to start offscreen alarm audio:', err);
    return false;
  }
}

async function playConnectionLostBeep() {
  try {
    const ready = await ensureOffscreenDocument();
    if (!ready) return;
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_CONNECTION_LOST_BEEP',
      volume: 0.75
    });
  } catch (_err) {}
}

async function stopOffscreenAlarm() {
  try {
    const offscreenUrl = chrome.runtime.getURL('offscreen/offscreen.html');
    if (chrome.runtime.getContexts) {
      const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl]
      });
      if (existingContexts.length === 0) {
        return;
      }
    }
    await chrome.runtime.sendMessage({ type: 'OFFSCREEN_STOP_AUDIO' });
  } catch (err) {
    console.warn('Could not stop offscreen audio:', err);
  }
}

async function check24x7ConnectionHealth(notifyOnDisconnect = true) {
  try {
    await ensureContentScriptsInOpenMailTabs();

    const {
      settings = DEFAULT_SETTINGS,
      alarmState = DEFAULT_ALARM_STATE,
      connectionHealth = {},
      detectedAccountEmail = ''
    } = await chrome.storage.local.get([
      'settings',
      'alarmState',
      'connectionHealth',
      'detectedAccountEmail'
    ]);

    const tabs = await chrome.tabs.query({ url: WEBMAIL_URL_PATTERNS });
    const cleanTarget = (settings.monitoredEmail || '').trim().toLowerCase();

    let matchingTab = null;
    if (cleanTarget && tabs.length > 0) {
      matchingTab = tabs.find((t) => {
        const title = (t.title || '').toLowerCase();
        const url = (t.url || '').toLowerCase();
        return title.includes(cleanTarget) || url.includes(encodeURIComponent(cleanTarget));
      });
    }
    if (!matchingTab && tabs.length > 0) {
      matchingTab = tabs[0];
    }

    const wasConnected = connectionHealth.connected !== false;
    const hasTabs = tabs.length > 0;
    const isOnline = connectionHealth.online !== false;
    const isConnectedNow = hasTabs && isOnline;

    let errorReason = '';
    if (!hasTabs) {
      errorReason = 'No Outlook Web or Gmail tab is open — 24/7 monitoring is interrupted!';
    } else if (!isOnline) {
      errorReason = connectionHealth.errorReason || 'Network / Mailbox connection lost!';
    }

    const nextHealth = {
      connected: isConnectedNow,
      openTabCount: tabs.length,
      activeTabTitle: matchingTab ? matchingTab.title : '',
      activeTabId: matchingTab ? matchingTab.id : null,
      detectedAccountEmail: detectedAccountEmail || '',
      monitoredEmail: settings.monitoredEmail || '',
      online: isOnline,
      inboxRowCount: connectionHealth.inboxRowCount || 0,
      errorReason,
      lastHeartbeatAt: isConnectedNow ? Date.now() : connectionHealth.lastHeartbeatAt,
      connectedSince: isConnectedNow ? (connectionHealth.connectedSince || Date.now()) : null
    };

    await chrome.storage.local.set({ connectionHealth: nextHealth });
    await syncBadgeWithState(alarmState, settings, nextHealth);

    if (settings.enabled && !isConnectedNow && (wasConnected || notifyOnDisconnect)) {
      if (!hasTabs && settings.autoReconnectTab) {
        await connectOrOpenMailbox(settings.monitoredEmail, settings.mailProvider);
        return nextHealth;
      }

      if (settings.connLostAlert !== false) {
        const lastAlerted = connectionHealth.lastDisconnectAlertAt || 0;
        if (Date.now() - lastAlerted > 25000) {
          await chrome.storage.local.set({
            connectionHealth: { ...nextHealth, lastDisconnectAlertAt: Date.now() }
          });
          await playConnectionLostBeep();
          try {
            await chrome.notifications.create('vibe-connection-lost', {
              type: 'basic',
              iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
              title: '⚠️ 24/7 MAIL CONNECTION LOST!',
              message: `${errorReason}\nClick below to reconnect your mailbox immediately.`,
              priority: 2,
              requireInteraction: true,
              buttons: [
                { title: '🔄 Reconnect & Open Mail Now' },
                { title: 'Dismiss' }
              ]
            });
          } catch (_e) {}
        }
      }
    } else if (isConnectedNow) {
      try {
        await chrome.notifications.clear('vibe-connection-lost');
      } catch (_e) {}
    }

    return nextHealth;
  } catch (err) {
    console.warn('Error checking 24/7 connection health:', err);
    return { connected: false, openTabCount: 0, errorReason: err.message };
  }
}

async function triggerIncidentAlarm(payload, senderTab) {
  const {
    settings = DEFAULT_SETTINGS,
    incidentHistory = [],
    connectionHealth = {}
  } = await chrome.storage.local.get(['settings', 'incidentHistory', 'connectionHealth']);

  if (!settings.enabled && !payload.isTest) {
    return { triggered: false, reason: 'disabled' };
  }

  const emailId = payload.id || `incident-${Date.now()}`;

  const incident = {
    id: emailId,
    subject: payload.subject || 'Vibe On Call: You are being paged',
    sender: payload.sender || 'Vibe On Call',
    snippet: payload.snippet || '',
    provider: payload.provider || 'Webmail',
    matchedKeywords: Array.isArray(payload.matchedKeywords) ? payload.matchedKeywords : [],
    accountEmail: payload.accountEmail || settings.monitoredEmail || '',
    tabId: senderTab ? senderTab.id : (payload.tabId || null),
    windowId: senderTab ? senderTab.windowId : null,
    detectedAt: new Date().toISOString(),
    acknowledged: false,
    responseTimeSec: null,
    isTest: Boolean(payload.isTest)
  };

  const updatedHistory = [incident, ...incidentHistory].slice(0, 30);
  const newAlarmState = {
    active: true,
    incident,
    acknowledgedAt: null
  };

  await chrome.storage.local.set({
    alarmState: newAlarmState,
    incidentHistory: updatedHistory
  });

  await syncBadgeWithState(newAlarmState, settings, connectionHealth);

  // Away Mode ON -> loop continuously until acknowledged.
  // Normal Mode (Away Mode OFF) -> trigger sound ONLY 3 times then stop!
  const isAwayMode = Boolean(settings.awayMode);
  const voiceText = `Urgent Vibe On Call Page from Cibranium Labs. ${incident.subject}`;

  const usedOffscreen = await startOffscreenAlarm({
    soundType: settings.soundType || 'pagerduty',
    volume: typeof settings.volume === 'number' ? settings.volume : 0.9,
    loop: isAwayMode,
    maxPlays: isAwayMode ? 0 : 3,
    escalateVolume: isAwayMode && settings.escalateVolume !== false,
    voiceReadout: Boolean(settings.voiceReadout),
    voiceText
  });

  // In Normal Mode (Away Mode OFF), automatically clear active alarm state after the 3 rings finish (~6s)
  // so reopening/refreshing the mail tab later never re-triggers the old alarm!
  if (!isAwayMode) {
    setTimeout(() => {
      chrome.storage.local.set({
        alarmState: {
          active: false,
          incident: null,
          acknowledgedAt: new Date().toISOString()
        }
      }).catch(() => {});
    }, 6500);
  }

  if (settings.autoPopWindow !== false) {
    await focusMailTab(incident.tabId, incident.windowId);
  }

  if (settings.desktopNotification !== false) {
    const notificationId = `vibe-incident::${incident.id}`;
    const modeTag = isAwayMode ? ' [AWAY MODE — CONTINUOUS]' : '';
    const baseOptions = {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: `🚨 VIBE ON CALL — YOU ARE BEING PAGED${modeTag}`,
      message: `${incident.subject}\nFrom: ${incident.sender} (${incident.provider})`,
      priority: 2,
      requireInteraction: true
    };
    try {
      await chrome.notifications.create(notificationId, {
        ...baseOptions,
        buttons: [
          { title: '🛑 Acknowledge & Stop Alarm' },
          { title: '📬 Open Mail Tab' }
        ]
      });
    } catch (_err) {
      try {
        await chrome.notifications.create(notificationId, baseOptions);
      } catch (err2) {
        console.error('Error creating desktop notification:', err2);
      }
    }
  }

  return { triggered: true, incident, usedOffscreen };
}

async function acknowledgeActiveAlarm() {
  const {
    settings = DEFAULT_SETTINGS,
    alarmState = DEFAULT_ALARM_STATE,
    incidentHistory = [],
    connectionHealth = {}
  } = await chrome.storage.local.get(['settings', 'alarmState', 'incidentHistory', 'connectionHealth']);

  await stopOffscreenAlarm();
  try {
    await chrome.alarms.clear('vibe-snooze-repage');
  } catch (_e) {}

  const ackTimeMs = Date.now();
  const updatedHistory = incidentHistory.map((item, idx) => {
    if (idx === 0 || (alarmState.incident && item.id === alarmState.incident.id)) {
      const detectedMs = item.detectedAt ? new Date(item.detectedAt).getTime() : ackTimeMs;
      const respSec = Math.max(1, Math.round((ackTimeMs - detectedMs) / 1000));
      return { ...item, acknowledged: true, responseTimeSec: item.responseTimeSec ?? respSec };
    }
    return item;
  });

  const nextAlarmState = {
    active: false,
    incident: null,
    acknowledgedAt: new Date(ackTimeMs).toISOString()
  };

  await chrome.storage.local.set({
    alarmState: nextAlarmState,
    incidentHistory: updatedHistory
  });

  await syncBadgeWithState(nextAlarmState, settings, connectionHealth);

  try {
    const allNotifications = await chrome.notifications.getAll();
    for (const notifId of Object.keys(allNotifications)) {
      if (notifId.startsWith('vibe-incident::')) {
        await chrome.notifications.clear(notifId);
      }
    }
  } catch (err) {
    console.warn('Could not clear notifications:', err);
  }

  return { ok: true };
}

async function snoozeActiveAlarm(minutes = 2) {
  const { alarmState = DEFAULT_ALARM_STATE } = await chrome.storage.local.get('alarmState');
  const savedIncident = alarmState.incident;
  await stopOffscreenAlarm();

  if (savedIncident) {
    await chrome.storage.local.set({
      snoozedIncident: savedIncident,
      alarmState: {
        active: false,
        incident: null,
        acknowledgedAt: new Date().toISOString()
      }
    });
    await chrome.alarms.create('vibe-snooze-repage', { delayInMinutes: Math.max(1, Number(minutes) || 2) });
  }
  return { ok: true };
}

function buildMailUrlForAccount(email, providerPref) {
  const cleanEmail = (email || '').trim().toLowerCase();
  let provider = providerPref || 'auto';

  if (provider === 'auto') {
    if (cleanEmail.endsWith('@gmail.com') || cleanEmail.endsWith('@googlemail.com')) {
      provider = 'gmail';
    } else if (cleanEmail.endsWith('@outlook.com') || cleanEmail.endsWith('@hotmail.com') || cleanEmail.endsWith('@live.com')) {
      provider = 'outlook-live';
    } else {
      provider = 'outlook';
    }
  }

  if (provider === 'gmail') {
    return cleanEmail
      ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(cleanEmail)}`
      : 'https://mail.google.com/mail/';
  }

  if (provider === 'outlook-live') {
    return cleanEmail
      ? `https://outlook.live.com/mail/?login_hint=${encodeURIComponent(cleanEmail)}`
      : 'https://outlook.live.com/mail/';
  }

  return cleanEmail
    ? `https://outlook.office.com/mail/?login_hint=${encodeURIComponent(cleanEmail)}`
    : 'https://outlook.office.com/mail/';
}

async function connectOrOpenMailbox(email, providerPref) {
  try {
    await ensureContentScriptsInOpenMailTabs();
    const tabs = await chrome.tabs.query({ url: WEBMAIL_URL_PATTERNS });
    const cleanEmail = (email || '').trim().toLowerCase();

    let targetTab = null;
    if (cleanEmail) {
      targetTab = tabs.find((t) => {
        const title = (t.title || '').toLowerCase();
        const url = (t.url || '').toLowerCase();
        return title.includes(cleanEmail) || url.includes(encodeURIComponent(cleanEmail));
      });
    }

    if (!targetTab && tabs.length > 0 && !cleanEmail) {
      targetTab = tabs[0];
    }

    if (targetTab && targetTab.id) {
      await chrome.tabs.update(targetTab.id, { active: true, autoDiscardable: false }).catch(() => {
        return chrome.tabs.update(targetTab.id, { active: true });
      });
      if (targetTab.windowId) {
        await chrome.windows.update(targetTab.windowId, { focused: true });
      }
      try {
        await chrome.tabs.sendMessage(targetTab.id, { type: 'TRIGGER_SCAN' });
      } catch (_e) {}
      await check24x7ConnectionHealth(false);
      return { ok: true, action: 'focused', tabId: targetTab.id };
    }

    const url = buildMailUrlForAccount(email, providerPref);
    const created = await chrome.tabs.create({ url, active: true });
    try {
      await chrome.tabs.update(created.id, { autoDiscardable: false });
    } catch (_e) {}
    await check24x7ConnectionHealth(false);
    return { ok: true, action: 'opened', tabId: created.id };
  } catch (err) {
    console.error('Error connecting mailbox:', err);
    return { ok: false, error: err.message };
  }
}

async function focusMailTab(tabId, windowId) {
  try {
    await ensureContentScriptsInOpenMailTabs();
    if (tabId) {
      await chrome.tabs.update(tabId, { active: true });
      if (windowId) {
        await chrome.windows.update(windowId, { focused: true, drawAttention: true });
      }
      try {
        await chrome.tabs.sendMessage(tabId, { type: 'OPEN_MATCHED_EMAIL' });
      } catch (_e) {}
      return { ok: true, tabId };
    }

    const tabs = await chrome.tabs.query({ url: WEBMAIL_URL_PATTERNS });
    if (tabs.length > 0) {
      for (const tab of tabs) {
        try {
          const res = await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_MATCHED_EMAIL' });
          if (res && res.opened) {
            await chrome.tabs.update(tab.id, { active: true });
            if (tab.windowId) {
              await chrome.windows.update(tab.windowId, { focused: true, drawAttention: true });
            }
            return { ok: true, tabId: tab.id };
          }
        } catch (_e) {}
      }

      const target = tabs[0];
      await chrome.tabs.update(target.id, { active: true });
      if (target.windowId) {
        await chrome.windows.update(target.windowId, { focused: true, drawAttention: true });
      }
      return { ok: true, tabId: target.id };
    }
  } catch (err) {
    console.warn('Could not focus mail tab:', err);
  }
  return { ok: false };
}

chrome.runtime.onInstalled.addListener(() => {
  initializeDefaults();
});

chrome.runtime.onStartup.addListener(() => {
  initializeDefaults();
});

chrome.tabs.onRemoved.addListener(async () => {
  await check24x7ConnectionHealth(true);
});

chrome.tabs.onUpdated.addListener(async (_tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url) {
    const isMail =
      tab.url.includes('mail.google.com') ||
      tab.url.includes('outlook.office') ||
      tab.url.includes('outlook.live') ||
      tab.url.includes('outlook.cloud.microsoft');
    if (isMail) {
      try {
        await chrome.tabs.update(tab.id, { autoDiscardable: false });
      } catch (_e) {}
      await ensureContentScriptsInOpenMailTabs();
      await check24x7ConnectionHealth(false);
    }
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'vibe-snooze-repage') {
    const { snoozedIncident } = await chrome.storage.local.get('snoozedIncident');
    if (snoozedIncident) {
      await triggerIncidentAlarm({ ...snoozedIncident, isTest: true }, null);
    }
    return;
  }

  if (alarm.name === 'vibe-resume-monitoring') {
    const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({
      settings: { ...settings, enabled: true },
      pauseUntilMs: null
    });
    await check24x7ConnectionHealth(false);
    return;
  }

  if (alarm.name !== 'vibe-heartbeat-scan') return;
  try {
    const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
    await check24x7ConnectionHealth(true);

    if (!settings.enabled) return;

    const tabs = await chrome.tabs.query({ url: WEBMAIL_URL_PATTERNS });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_SCAN' });
      } catch (_err) {}
    }
  } catch (err) {
    console.error('Error in heartbeat scan alarm:', err);
  }
});

chrome.notifications.onClicked.addListener(async (notificationId) => {
  if (notificationId === 'vibe-connection-lost') {
    const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
    await connectOrOpenMailbox(settings.monitoredEmail, settings.mailProvider);
    await chrome.notifications.clear('vibe-connection-lost');
    return;
  }

  if (!notificationId.startsWith('vibe-incident::')) return;
  const { alarmState = DEFAULT_ALARM_STATE } = await chrome.storage.local.get('alarmState');
  const tabId = alarmState.incident ? alarmState.incident.tabId : null;
  const windowId = alarmState.incident ? alarmState.incident.windowId : null;
  await acknowledgeActiveAlarm();
  await focusMailTab(tabId, windowId);
});

chrome.notifications.onButtonClicked.addListener(async (notificationId, buttonIndex) => {
  if (notificationId === 'vibe-connection-lost') {
    if (buttonIndex === 0) {
      const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
      await connectOrOpenMailbox(settings.monitoredEmail, settings.mailProvider);
    }
    await chrome.notifications.clear('vibe-connection-lost');
    return;
  }

  if (!notificationId.startsWith('vibe-incident::')) return;
  const { alarmState = DEFAULT_ALARM_STATE } = await chrome.storage.local.get('alarmState');
  const tabId = alarmState.incident ? alarmState.incident.tabId : null;
  const windowId = alarmState.incident ? alarmState.incident.windowId : null;

  await acknowledgeActiveAlarm();
  if (buttonIndex === 1) {
    await focusMailTab(tabId, windowId);
  }
});

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.settings || changes.alarmState) {
    const {
      settings = DEFAULT_SETTINGS,
      alarmState = DEFAULT_ALARM_STATE,
      connectionHealth = {}
    } = await chrome.storage.local.get(['settings', 'alarmState', 'connectionHealth']);
    await syncBadgeWithState(alarmState, settings, connectionHealth);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'MAILBOX_HEARTBEAT') {
    (async () => {
      try {
        const hb = message.payload || {};
        const { connectionHealth = {} } = await chrome.storage.local.get('connectionHealth');
        const updates = {
          connectionHealth: {
            ...connectionHealth,
            online: hb.online !== false,
            inboxRowCount: hb.inboxRowCount ?? connectionHealth.inboxRowCount ?? 0,
            errorReason: hb.online === false ? (hb.errorReason || 'Network connection lost') : '',
            lastHeartbeatAt: Date.now(),
            connectedSince: connectionHealth.connectedSince || Date.now()
          }
        };
        if (hb.detectedEmail) {
          updates.detectedAccountEmail = hb.detectedEmail;
        }
        await chrome.storage.local.set(updates);
        await check24x7ConnectionHealth(hb.online === false);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'PAUSE_FOR_MINUTES') {
    (async () => {
      try {
        const mins = Math.max(1, Number(message.minutes) || 15);
        const { settings = DEFAULT_SETTINGS } = await chrome.storage.local.get('settings');
        const pauseUntilMs = Date.now() + mins * 60 * 1000;
        await chrome.storage.local.set({
          settings: { ...settings, enabled: false },
          pauseUntilMs
        });
        await chrome.alarms.create('vibe-resume-monitoring', { delayInMinutes: mins });
        sendResponse({ ok: true, pauseUntilMs });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'INCIDENT_DETECTED') {
    (async () => {
      try {
        const result = await triggerIncidentAlarm(message.payload || {}, sender.tab || null);
        sendResponse(result);
      } catch (err) {
        sendResponse({ triggered: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'ACKNOWLEDGE_ALARM') {
    (async () => {
      try {
        const result = await acknowledgeActiveAlarm();
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'SNOOZE_ALARM') {
    (async () => {
      try {
        const result = await snoozeActiveAlarm(message.minutes || 2);
        sendResponse(result);
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'GET_CONNECTION_STATUS') {
    (async () => {
      const status = await check24x7ConnectionHealth(false);
      sendResponse(status);
    })();
    return true;
  }

  if (message.type === 'CONNECT_MAILBOX') {
    (async () => {
      const res = await connectOrOpenMailbox(message.email || '', message.provider || 'auto');
      sendResponse(res);
    })();
    return true;
  }

  if (message.type === 'PREVIEW_SOUND') {
    (async () => {
      try {
        await startOffscreenAlarm({
          soundType: message.soundType || 'pagerduty',
          volume: typeof message.volume === 'number' ? message.volume : 0.9,
          loop: false,
          maxPlays: 1,
          escalateVolume: false,
          voiceReadout: false
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'STOP_SOUND') {
    (async () => {
      try {
        await stopOffscreenAlarm();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'FOCUS_MAIL_TAB') {
    (async () => {
      try {
        const res = await focusMailTab(message.tabId || null, message.windowId || null);
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'CLEAR_HISTORY') {
    (async () => {
      try {
        const updates = { incidentHistory: [], seenEmailIds: [] };
        await chrome.storage.local.set(updates);
        const tabs = await chrome.tabs.query({ url: WEBMAIL_URL_PATTERNS });
        for (const tab of tabs) {
          if (tab.id) {
            chrome.tabs.sendMessage(tab.id, { type: 'RESET_SEEN_SIGNATURES' }).catch(() => {});
          }
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  return false;
});
