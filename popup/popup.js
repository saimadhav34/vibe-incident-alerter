// Popup UI Controller for Vibe On-Call Email Alerter v2.1 (Chrome & Edge)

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

let settingsState = { ...DEFAULT_SETTINGS };

const elements = {
  enabledToggle: document.getElementById('enabledToggle'),
  quickBreakBtn: document.getElementById('quickBreakBtn'),
  livePulsePill: document.getElementById('livePulsePill'),
  statUnreadCount: document.getElementById('statUnreadCount'),
  statTotalPages: document.getElementById('statTotalPages'),
  statAvgAck: document.getElementById('statAvgAck'),
  statHeartbeat: document.getElementById('statHeartbeat'),
  unreadPreviewCount: document.getElementById('unreadPreviewCount'),
  unreadEmailsList: document.getElementById('unreadEmailsList'),
  checkMailNowBtn: document.getElementById('checkMailNowBtn'),
  connectionLostPanel: document.getElementById('connectionLostPanel'),
  connectionLostReason: document.getElementById('connectionLostReason'),
  reconnectNowBtn: document.getElementById('reconnectNowBtn'),
  activeAlarmPanel: document.getElementById('activeAlarmPanel'),
  activeAlarmModeTitle: document.getElementById('activeAlarmModeTitle'),
  activeAlarmSubject: document.getElementById('activeAlarmSubject'),
  activeAlarmSender: document.getElementById('activeAlarmSender'),
  ackAlarmBtn: document.getElementById('ackAlarmBtn'),
  snoozeAlarmBtn: document.getElementById('snoozeAlarmBtn'),
  openMailTabBtn: document.getElementById('openMailTabBtn'),
  awayModeCard: document.getElementById('awayModeCard'),
  awayModeIcon: document.getElementById('awayModeIcon'),
  awayStatusBadge: document.getElementById('awayStatusBadge'),
  awayModeToggle: document.getElementById('awayModeToggle'),
  activeFeaturesCountBadge: document.getElementById('activeFeaturesCountBadge'),
  screenStrobeToggle: document.getElementById('screenStrobeToggle'),
  escalateVolumeCheckbox: document.getElementById('escalateVolumeCheckbox'),
  voiceReadoutCheckbox: document.getElementById('voiceReadoutCheckbox'),
  autoPopWindowToggle: document.getElementById('autoPopWindowToggle'),
  autoOpenEmailToggle: document.getElementById('autoOpenEmailToggle'),
  autoReconnectCheckbox: document.getElementById('autoReconnectCheckbox'),
  connLostAlertToggle: document.getElementById('connLostAlertToggle'),
  autoCopyIncidentToggle: document.getElementById('autoCopyIncidentToggle'),
  desktopNotifCheckbox: document.getElementById('desktopNotifCheckbox'),
  inPageBannerCheckbox: document.getElementById('inPageBannerCheckbox'),
  soundTypeSelect: document.getElementById('soundTypeSelect'),
  previewSoundBtn: document.getElementById('previewSoundBtn'),
  stopPreviewBtn: document.getElementById('stopPreviewBtn'),
  audioDropzone: document.getElementById('audioDropzone'),
  customAudioInput: document.getElementById('customAudioInput'),
  customAudioBar: document.getElementById('customAudioBar'),
  customAudioNameLabel: document.getElementById('customAudioNameLabel'),
  playCustomAudioBtn: document.getElementById('playCustomAudioBtn'),
  removeCustomAudioBtn: document.getElementById('removeCustomAudioBtn'),
  volumeSlider: document.getElementById('volumeSlider'),
  volumeValueLabel: document.getElementById('volumeValueLabel'),
  connectionBadge: document.getElementById('connectionBadge'),
  monitoredEmailInput: document.getElementById('monitoredEmailInput'),
  mailProviderSelect: document.getElementById('mailProviderSelect'),
  connectMailboxBtn: document.getElementById('connectMailboxBtn'),
  connectionSubtext: document.getElementById('connectionSubtext'),
  heartbeatTimeLabel: document.getElementById('heartbeatTimeLabel'),
  resetKeywordsBtn: document.getElementById('resetKeywordsBtn'),
  keywordInput: document.getElementById('keywordInput'),
  addKeywordBtn: document.getElementById('addKeywordBtn'),
  keywordsList: document.getElementById('keywordsList'),
  matchModeSelect: document.getElementById('matchModeSelect'),
  senderFilterInput: document.getElementById('senderFilterInput'),
  unreadOnlyCheckbox: document.getElementById('unreadOnlyCheckbox'),
  alertExistingCheckbox: document.getElementById('alertExistingCheckbox'),
  loopSoundCheckbox: document.getElementById('loopSoundCheckbox'),
  simulateIncidentBtn: document.getElementById('simulateIncidentBtn'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  historyContainer: document.getElementById('historyContainer'),
  statusIndicator: document.getElementById('statusIndicator')
};

async function saveSettings(partial) {
  settingsState = { ...settingsState, ...partial };
  try {
    await chrome.storage.local.set({ settings: settingsState });
    updateAwayModeVisuals();
    updateActiveFeaturesCount();
    updateStatusFooter();
  } catch (err) {
    console.error('Failed to save settings:', err);
  }
}

function updateAwayModeVisuals() {
  const isAway = Boolean(settingsState.awayMode);
  const subEl = document.getElementById('awaySubtitleText');
  if (isAway) {
    elements.awayModeCard.classList.add('away-active');
    elements.awayModeIcon.textContent = '🌙';
    elements.awayStatusBadge.textContent = 'AWAY • CONTINUOUS';
    if (subEl) {
      subEl.textContent = 'Away Mode ON: Loops alarm continuously until you click Acknowledge';
    }
  } else {
    elements.awayModeCard.classList.remove('away-active');
    elements.awayModeIcon.textContent = '💻';
    elements.awayStatusBadge.textContent = 'NORMAL • 3x ONLY';
    if (subEl) {
      subEl.textContent = 'Normal Mode (Away OFF): Triggers alarm sound 3 times only then stops';
    }
  }
}

function updateActiveFeaturesCount() {
  const keys = [
    'screenStrobe',
    'escalateVolume',
    'voiceReadout',
    'autoPopWindow',
    'autoOpenEmail',
    'autoReconnectTab',
    'connLostAlert',
    'autoCopyIncident',
    'desktopNotification',
    'inPageBanner'
  ];
  const activeCount = keys.filter(k => Boolean(settingsState[k])).length;
  if (elements.activeFeaturesCountBadge) {
    elements.activeFeaturesCountBadge.textContent = `${activeCount}/10 ON`;
  }
}

function updateStatusFooter() {
  if (!elements.statusIndicator) return;
  const emailInfo = settingsState.monitoredEmail
    ? ` (${settingsState.monitoredEmail})`
    : '';
  const awayInfo = settingsState.awayMode !== false ? ' • Away Mode ON' : '';
  if (settingsState.enabled) {
    elements.statusIndicator.textContent = `🟢 24/7 Watchdog Active${emailInfo}${awayInfo}`;
  } else {
    elements.statusIndicator.textContent = '⏸️ Monitoring Paused — toggle master switch above to resume';
  }
}

function formatSecondsAgo(timestampMs) {
  if (!timestampMs) return 'Heartbeat: waiting...';
  const diffSec = Math.max(0, Math.round((Date.now() - timestampMs) / 1000));
  if (diffSec < 5) return 'Heartbeat: just now';
  if (diffSec < 60) return `Heartbeat: ${diffSec}s ago`;
  return `Heartbeat: ${Math.round(diffSec / 60)}m ago`;
}

function renderUnreadPreview(unreadCount, unreadEmails) {
  const count = Number(unreadCount ?? 0);
  if (elements.statUnreadCount) {
    elements.statUnreadCount.textContent = String(count);
  }
  if (elements.unreadPreviewCount) {
    elements.unreadPreviewCount.textContent = String(count);
  }
  if (!elements.unreadEmailsList) return;

  elements.unreadEmailsList.textContent = '';
  const list = Array.isArray(unreadEmails) ? unreadEmails : [];

  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = count > 0
      ? `${count} unread email(s) in inbox — click to open mail tab.`
      : 'Inbox Zero — 0 unread emails.';
    elements.unreadEmailsList.appendChild(empty);
    return;
  }

  for (const item of list.slice(0, 6)) {
    const card = document.createElement('div');
    card.className = `unread-item${item.isVibeMatch ? ' vibe-match' : ''}`;
    card.title = 'Click to open mail tab';

    const top = document.createElement('div');
    top.className = 'unread-item-top';

    const sender = document.createElement('span');
    sender.className = 'unread-sender';
    sender.textContent = item.sender || 'Sender';
    top.appendChild(sender);

    if (item.isVibeMatch) {
      const tag = document.createElement('span');
      tag.className = 'unread-vibe-tag';
      tag.textContent = '🚨 VIBE MATCH';
      top.appendChild(tag);
    }

    const subj = document.createElement('div');
    subj.className = 'unread-subject';
    subj.textContent = item.subject || '(No Subject)';

    card.appendChild(top);
    card.appendChild(subj);
    card.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'FOCUS_MAIL_TAB' });
    });

    elements.unreadEmailsList.appendChild(card);
  }
}

async function refreshConnectionStatus() {
  try {
    const status = await chrome.runtime.sendMessage({ type: 'GET_CONNECTION_STATUS' });
    if (!status) return;

    elements.heartbeatTimeLabel.textContent = formatSecondsAgo(status.lastHeartbeatAt);
    renderUnreadPreview(status.unreadCount, status.unreadEmails);

    if (status.connected) {
      elements.connectionLostPanel.classList.add('hidden');
      elements.livePulsePill.className = 'pulse-pill pulse-ok';
      elements.livePulsePill.textContent = '● 24/7 LIVE';
      if (elements.statHeartbeat) {
        elements.statHeartbeat.textContent = '🟢 Live';
        elements.statHeartbeat.style.color = '#34d399';
      }

      elements.connectionBadge.className = 'conn-badge conn-badge-ok';
      elements.connectionBadge.textContent = `🟢 ${status.unreadCount ?? 0} Unread`;
      const acct = status.detectedAccountEmail || status.monitoredEmail;
      const rowInfo = status.inboxRowCount ? ` • ${status.inboxRowCount} rows armed` : '';
      elements.connectionSubtext.textContent = acct
        ? `24/7 watching ${acct}${rowInfo}`
        : `24/7 watching "${(status.activeTabTitle || 'Webmail').slice(0, 30)}"${rowInfo}`;
    } else {
      elements.connectionLostPanel.classList.remove('hidden');
      elements.connectionLostReason.textContent =
        status.errorReason || 'No active Outlook Web or Gmail tab detected. On-call monitoring is interrupted!';

      elements.livePulsePill.className = 'pulse-pill pulse-err';
      elements.livePulsePill.textContent = '⚠️ LOST';
      if (elements.statHeartbeat) {
        elements.statHeartbeat.textContent = '🔴 Lost';
        elements.statHeartbeat.style.color = '#f87171';
      }

      elements.connectionBadge.className = 'conn-badge conn-badge-warn';
      elements.connectionBadge.textContent = '🔴 Connection Lost';
      elements.connectionSubtext.textContent =
        'Click "Connect 24/7" or "Reconnect" above to restore live monitoring.';
    }
  } catch (err) {
    console.warn('Could not refresh connection status:', err);
  }
}

async function loadCustomAudioStatus() {
  const { customAudioName = '', customAudioDataUrl = '' } = await chrome.storage.local.get([
    'customAudioName',
    'customAudioDataUrl'
  ]);
  if (customAudioDataUrl && customAudioName) {
    elements.customAudioBar.classList.remove('hidden');
    elements.customAudioNameLabel.textContent = `🎵 ${customAudioName}`;
  } else {
    elements.customAudioBar.classList.add('hidden');
  }
}

async function handleCustomAudioFile(file) {
  if (!file) return;
  if (!file.type.startsWith('audio/') && !/\.(mp3|wav|ogg|m4a|aac|webm)$/i.test(file.name)) {
    elements.statusIndicator.textContent = '⚠️ Please select a valid audio file (.mp3, .wav, .ogg, .m4a)';
    return;
  }

  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = reader.result;
    await chrome.storage.local.set({
      customAudioName: file.name,
      customAudioDataUrl: dataUrl
    });
    await saveSettings({ soundType: 'custom' });
    elements.soundTypeSelect.value = 'custom';
    await loadCustomAudioStatus();
    elements.statusIndicator.textContent = `✅ Loaded custom audio: ${file.name}`;
  };
  reader.readAsDataURL(file);
}

function renderKeywordChips() {
  elements.keywordsList.textContent = '';
  const keywords = Array.isArray(settingsState.keywords) ? settingsState.keywords : [];

  if (keywords.length === 0) {
    const emptyMsg = document.createElement('span');
    emptyMsg.className = 'muted';
    emptyMsg.textContent = 'No keywords added — click "Restore Preset" above.';
    elements.keywordsList.appendChild(emptyMsg);
    return;
  }

  for (const kw of keywords) {
    const chip = document.createElement('span');
    chip.className = 'keyword-chip';

    const label = document.createElement('span');
    label.textContent = kw;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'keyword-chip-remove';
    removeBtn.title = `Remove "${kw}"`;
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', async () => {
      const updated = settingsState.keywords.filter((item) => item !== kw);
      await saveSettings({ keywords: updated });
      renderKeywordChips();
    });

    chip.appendChild(label);
    chip.appendChild(removeBtn);
    elements.keywordsList.appendChild(chip);
  }
}

async function addKeywordFromInput() {
  const raw = (elements.keywordInput.value || '').trim().toLowerCase();
  if (!raw) return;

  const newTokens = raw
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !settingsState.keywords.includes(t));

  if (newTokens.length > 0) {
    await saveSettings({ keywords: [...settingsState.keywords, ...newTokens] });
    renderKeywordChips();
  }
  elements.keywordInput.value = '';
}

function renderActiveAlarmPanel(alarmState) {
  if (alarmState && alarmState.active && alarmState.incident) {
    elements.activeAlarmPanel.classList.remove('hidden');
    elements.activeAlarmModeTitle.textContent =
      settingsState.awayMode !== false
        ? '🌙 AWAY MODE — CONTINUOUS ALARM'
        : '🚨 VIBE ON-CALL PAGE ACTIVE';
    elements.activeAlarmSubject.textContent = alarmState.incident.subject || '(No Subject)';
    elements.activeAlarmSender.textContent = `From: ${alarmState.incident.sender || 'Vibe On Call'} (${alarmState.incident.provider || 'Webmail'})`;
  } else {
    elements.activeAlarmPanel.classList.add('hidden');
  }
}

function formatTimeShort(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch (_e) {
    return '';
  }
}

function updateTelemetryFromHistory(history) {
  const list = Array.isArray(history) ? history : [];
  if (elements.statTotalPages) {
    elements.statTotalPages.textContent = String(list.length);
  }
  const ackTimes = list
    .map(i => i.responseTimeSec)
    .filter(v => typeof v === 'number' && v > 0);
  if (elements.statAvgAck) {
    if (ackTimes.length > 0) {
      const avg = Math.round(ackTimes.reduce((a, b) => a + b, 0) / ackTimes.length);
      elements.statAvgAck.textContent = `${avg}s`;
    } else {
      elements.statAvgAck.textContent = '--';
    }
  }
}

function renderHistory(history) {
  updateTelemetryFromHistory(history);
  elements.historyContainer.textContent = '';
  if (!Array.isArray(history) || history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = 'No Vibe On-Call pages triggered yet.';
    elements.historyContainer.appendChild(empty);
    return;
  }

  for (const item of history.slice(0, 8)) {
    const row = document.createElement('div');
    row.className = 'history-item';

    const top = document.createElement('div');
    top.className = 'history-item-top';

    const provider = document.createElement('span');
    provider.className = 'history-provider';
    const ackBadge = item.responseTimeSec ? ` • ACK in ${item.responseTimeSec}s` : '';
    provider.textContent = `${item.provider || 'Mail'}${item.isTest ? ' • TEST' : ''}${ackBadge}`;

    const time = document.createElement('span');
    time.className = 'history-time';
    time.textContent = formatTimeShort(item.detectedAt);

    top.appendChild(provider);
    top.appendChild(time);

    const subject = document.createElement('p');
    subject.className = 'history-subject';
    subject.textContent = item.subject || '(No Subject)';

    const sender = document.createElement('p');
    sender.className = 'history-sender';
    sender.textContent = `From: ${item.sender || 'Vibe On Call'}`;

    row.appendChild(top);
    row.appendChild(subject);
    row.appendChild(sender);
    elements.historyContainer.appendChild(row);
  }
}

function populateFormFromSettings() {
  elements.enabledToggle.checked = settingsState.enabled !== false;
  elements.awayModeToggle.checked = Boolean(settingsState.awayMode);

  elements.screenStrobeToggle.checked = settingsState.screenStrobe !== false;
  elements.escalateVolumeCheckbox.checked = settingsState.escalateVolume !== false;
  elements.voiceReadoutCheckbox.checked = Boolean(settingsState.voiceReadout);
  elements.autoPopWindowToggle.checked = settingsState.autoPopWindow !== false;
  elements.autoOpenEmailToggle.checked = settingsState.autoOpenEmail !== false;
  elements.autoReconnectCheckbox.checked = Boolean(settingsState.autoReconnectTab);
  elements.connLostAlertToggle.checked = settingsState.connLostAlert !== false;
  elements.autoCopyIncidentToggle.checked = Boolean(settingsState.autoCopyIncident);
  elements.desktopNotifCheckbox.checked = settingsState.desktopNotification !== false;
  elements.inPageBannerCheckbox.checked = settingsState.inPageBanner !== false;

  elements.monitoredEmailInput.value = settingsState.monitoredEmail || '';
  elements.mailProviderSelect.value = settingsState.mailProvider || 'auto';
  elements.matchModeSelect.value = settingsState.matchMode || 'smart';
  elements.senderFilterInput.value = settingsState.senderFilter || '';
  elements.unreadOnlyCheckbox.checked = Boolean(settingsState.unreadOnly);
  elements.alertExistingCheckbox.checked = settingsState.alertOnExistingUnread !== false;
  elements.soundTypeSelect.value = settingsState.soundType || 'pagerduty';

  const volPercent = Math.round((settingsState.volume ?? 0.9) * 100);
  elements.volumeSlider.value = String(volPercent);
  elements.volumeValueLabel.textContent = `${volPercent}%`;

  elements.loopSoundCheckbox.checked = settingsState.loopSound !== false;

  updateAwayModeVisuals();
  updateActiveFeaturesCount();
  renderKeywordChips();
  updateStatusFooter();
}

function bindEvents() {
  elements.enabledToggle.addEventListener('change', async (e) => {
    await saveSettings({ enabled: e.target.checked });
  });

  elements.quickBreakBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'PAUSE_FOR_MINUTES', minutes: 15 });
    settingsState.enabled = false;
    elements.enabledToggle.checked = false;
    elements.quickBreakBtn.textContent = '⏸️ Paused 15m';
    updateStatusFooter();
  });

  elements.awayModeToggle.addEventListener('change', async (e) => {
    await saveSettings({ awayMode: e.target.checked });
  });

  // 10 Smart Feature ON / OFF Toggles
  elements.screenStrobeToggle.addEventListener('change', async (e) => {
    await saveSettings({ screenStrobe: e.target.checked });
  });

  elements.escalateVolumeCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ escalateVolume: e.target.checked });
  });

  elements.voiceReadoutCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ voiceReadout: e.target.checked });
  });

  elements.autoPopWindowToggle.addEventListener('change', async (e) => {
    await saveSettings({ autoPopWindow: e.target.checked });
  });

  elements.autoOpenEmailToggle.addEventListener('change', async (e) => {
    await saveSettings({ autoOpenEmail: e.target.checked });
  });

  elements.autoReconnectCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ autoReconnectTab: e.target.checked });
  });

  elements.connLostAlertToggle.addEventListener('change', async (e) => {
    await saveSettings({ connLostAlert: e.target.checked });
  });

  elements.autoCopyIncidentToggle.addEventListener('change', async (e) => {
    await saveSettings({ autoCopyIncident: e.target.checked });
  });

  elements.desktopNotifCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ desktopNotification: e.target.checked });
  });

  elements.inPageBannerCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ inPageBanner: e.target.checked });
  });

  // Custom Audio Drag & Drop Box Events
  elements.audioDropzone.addEventListener('click', () => {
    elements.customAudioInput.click();
  });

  elements.customAudioInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) {
      await handleCustomAudioFile(file);
    }
  });

  elements.audioDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    elements.audioDropzone.classList.add('drag-over');
  });

  elements.audioDropzone.addEventListener('dragleave', () => {
    elements.audioDropzone.classList.remove('drag-over');
  });

  elements.audioDropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    elements.audioDropzone.classList.remove('drag-over');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) {
      await handleCustomAudioFile(file);
    }
  });

  elements.playCustomAudioBtn.addEventListener('click', async () => {
    elements.stopPreviewBtn.classList.remove('hidden');
    await chrome.runtime.sendMessage({
      type: 'PREVIEW_SOUND',
      soundType: 'custom',
      volume: settingsState.volume ?? 0.9
    });
  });

  elements.removeCustomAudioBtn.addEventListener('click', async () => {
    await chrome.storage.local.remove(['customAudioName', 'customAudioDataUrl']);
    if (settingsState.soundType === 'custom') {
      await saveSettings({ soundType: 'pagerduty' });
      elements.soundTypeSelect.value = 'pagerduty';
    }
    await loadCustomAudioStatus();
  });

  elements.monitoredEmailInput.addEventListener('input', async (e) => {
    await saveSettings({ monitoredEmail: e.target.value.trim() });
  });

  elements.mailProviderSelect.addEventListener('change', async (e) => {
    await saveSettings({ mailProvider: e.target.value });
  });

  const handleConnectMailbox = async () => {
    const email = (elements.monitoredEmailInput.value || '').trim();
    const provider = elements.mailProviderSelect.value || 'auto';
    await saveSettings({ monitoredEmail: email, mailProvider: provider });
    try {
      await chrome.runtime.sendMessage({
        type: 'CONNECT_MAILBOX',
        email,
        provider
      });
      await refreshConnectionStatus();
    } catch (err) {
      console.error('Error connecting mailbox:', err);
    }
  };

  elements.connectMailboxBtn.addEventListener('click', handleConnectMailbox);
  elements.reconnectNowBtn.addEventListener('click', handleConnectMailbox);

  if (elements.checkMailNowBtn) {
    elements.checkMailNowBtn.addEventListener('click', async () => {
      elements.checkMailNowBtn.textContent = '⏳ Checking...';
      const status = await chrome.runtime.sendMessage({ type: 'CHECK_MAIL_NOW' });
      if (status) {
        renderUnreadPreview(status.unreadCount, status.unreadEmails);
      }
      await refreshConnectionStatus();
      setTimeout(() => {
        elements.checkMailNowBtn.textContent = '🔄 Check Now';
      }, 600);
    });
  }

  elements.addKeywordBtn.addEventListener('click', async () => {
    await addKeywordFromInput();
  });

  elements.keywordInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      await addKeywordFromInput();
    }
  });

  elements.resetKeywordsBtn.addEventListener('click', async () => {
    await saveSettings({
      keywords: [...DEFAULT_KEYWORDS],
      matchMode: 'smart'
    });
    elements.matchModeSelect.value = 'smart';
    renderKeywordChips();
  });

  elements.matchModeSelect.addEventListener('change', async (e) => {
    await saveSettings({ matchMode: e.target.value });
  });

  elements.senderFilterInput.addEventListener('input', async (e) => {
    await saveSettings({ senderFilter: e.target.value });
  });

  elements.unreadOnlyCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ unreadOnly: e.target.checked });
  });

  elements.alertExistingCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ alertOnExistingUnread: e.target.checked });
  });

  elements.soundTypeSelect.addEventListener('change', async (e) => {
    await saveSettings({ soundType: e.target.value });
  });

  elements.volumeSlider.addEventListener('input', async (e) => {
    const pct = Number(e.target.value) || 90;
    elements.volumeValueLabel.textContent = `${pct}%`;
    await saveSettings({ volume: pct / 100 });
  });

  elements.loopSoundCheckbox.addEventListener('change', async (e) => {
    await saveSettings({ loopSound: e.target.checked });
  });

  elements.previewSoundBtn.addEventListener('click', async () => {
    try {
      elements.stopPreviewBtn.classList.remove('hidden');
      await chrome.runtime.sendMessage({
        type: 'PREVIEW_SOUND',
        soundType: settingsState.soundType || 'pagerduty',
        volume: settingsState.volume ?? 0.9
      });
    } catch (err) {
      console.error('Preview sound failed:', err);
    }
  });

  elements.stopPreviewBtn.addEventListener('click', async () => {
    elements.stopPreviewBtn.classList.add('hidden');
    await chrome.runtime.sendMessage({ type: 'STOP_SOUND' });
  });

  elements.ackAlarmBtn.addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'ACKNOWLEDGE_ALARM' });
    } catch (err) {
      console.error('Error acknowledging alarm:', err);
    }
  });

  elements.snoozeAlarmBtn.addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'SNOOZE_ALARM', minutes: 2 });
    } catch (err) {
      console.error('Error snoozing alarm:', err);
    }
  });

  elements.openMailTabBtn.addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'FOCUS_MAIL_TAB' });
    } catch (err) {
      console.error('Error focusing mail tab:', err);
    }
  });

  elements.simulateIncidentBtn.addEventListener('click', async () => {
    try {
      const kws =
        Array.isArray(settingsState.keywords) && settingsState.keywords.length > 0
          ? settingsState.keywords
          : DEFAULT_KEYWORDS;
      await chrome.runtime.sendMessage({
        type: 'INCIDENT_DETECTED',
        payload: {
          id: `test-incident-${Date.now()}`,
          subject: 'Vibe On Call: You are being paged — Cibranium Labs',
          sender: 'Vibe On Call <notifications@cibraniumlabs.com>',
          snippet: 'From Vibe On Call: You are being paged for an incident at Cibranium Labs.',
          provider: 'Simulation',
          accountEmail: settingsState.monitoredEmail || '',
          matchedKeywords: kws,
          isTest: true
        }
      });
    } catch (err) {
      console.error('Error simulating incident:', err);
    }
  });

  elements.clearHistoryBtn.addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY', resetSeen: true });
      renderHistory([]);
    } catch (err) {
      console.error('Error clearing history:', err);
    }
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const stored = await chrome.storage.local.get([
      'settings',
      'alarmState',
      'incidentHistory'
    ]);

    if (stored.settings) {
      settingsState = { ...DEFAULT_SETTINGS, ...stored.settings };
      if (!stored.settings.soundType || stored.settings.soundType === 'siren') {
        settingsState.soundType = 'pagerduty';
      }
    }

    populateFormFromSettings();
    await loadCustomAudioStatus();
    renderActiveAlarmPanel(stored.alarmState || { active: false });
    renderHistory(stored.incidentHistory || []);
    bindEvents();
    await refreshConnectionStatus();
  } catch (err) {
    console.error('Failed to initialize popup:', err);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;

  if (changes.alarmState) {
    renderActiveAlarmPanel(changes.alarmState.newValue);
  }
  if (changes.incidentHistory) {
    renderHistory(changes.incidentHistory.newValue || []);
  }
  if (changes.connectionHealth || changes.detectedAccountEmail) {
    refreshConnectionStatus();
  }
});
