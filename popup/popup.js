// Popup Controller for Vibe On-Call Email Alerter (Clean UI + Keyword Checkboxes & Match Mode)

const PRESET_KEYWORDS = [
  'vibe on call',
  'you are being paged',
  'cibranium labs'
];

const DEFAULT_SETTINGS = {
  enabled: true,
  awayMode: false,
  monitoredEmail: '',
  mailProvider: 'auto',
  keywords: [...PRESET_KEYWORDS],
  matchMode: 'any',
  senderFilter: '',
  unreadOnly: false,
  alertOnExistingUnread: false,
  loopSound: false,
  soundType: 'pagerduty',
  volume: 0.9,
  escalateVolume: true,
  voiceReadout: false,
  autoReconnectTab: true,
  screenStrobe: true,
  autoOpenEmail: true,
  autoPopWindow: true,
  connLostAlert: true,
  autoCopyIncident: false,
  desktopNotification: true,
  inPageBanner: true
};

const els = {
  enabledToggle: document.getElementById('enabledToggle'),
  connectionBadge: document.getElementById('connectionBadge'),
  connectionSubtext: document.getElementById('connectionSubtext'),

  connectionLostPanel: document.getElementById('connectionLostPanel'),
  connectionLostReason: document.getElementById('connectionLostReason'),
  reconnectNowBtn: document.getElementById('reconnectNowBtn'),

  activeAlarmPanel: document.getElementById('activeAlarmPanel'),
  activeAlarmModeTitle: document.getElementById('activeAlarmModeTitle'),
  activeAlarmSubject: document.getElementById('activeAlarmSubject'),
  activeAlarmSender: document.getElementById('activeAlarmSender'),
  ackAlarmBtn: document.getElementById('ackAlarmBtn'),
  openMailTabBtn: document.getElementById('openMailTabBtn'),

  statUnreadCount: document.getElementById('statUnreadCount'),
  checkMailNowBtn: document.getElementById('checkMailNowBtn'),
  monitoredEmailInput: document.getElementById('monitoredEmailInput'),
  mailProviderSelect: document.getElementById('mailProviderSelect'),
  connectMailboxBtn: document.getElementById('connectMailboxBtn'),

  awayModeToggle: document.getElementById('awayModeToggle'),
  awaySubtitleText: document.getElementById('awaySubtitleText'),
  autoReconnectCheckbox: document.getElementById('autoReconnectCheckbox'),

  soundTypeSelect: document.getElementById('soundTypeSelect'),
  previewSoundBtn: document.getElementById('previewSoundBtn'),
  stopPreviewBtn: document.getElementById('stopPreviewBtn'),
  volumeSlider: document.getElementById('volumeSlider'),
  volumeValueLabel: document.getElementById('volumeValueLabel'),

  audioDropzone: document.getElementById('audioDropzone'),
  customAudioInput: document.getElementById('customAudioInput'),
  customAudioBar: document.getElementById('customAudioBar'),
  customAudioNameLabel: document.getElementById('customAudioNameLabel'),
  playCustomAudioBtn: document.getElementById('playCustomAudioBtn'),
  removeCustomAudioBtn: document.getElementById('removeCustomAudioBtn'),

  resetKeywordsBtn: document.getElementById('resetKeywordsBtn'),
  matchModeSelect: document.getElementById('matchModeSelect'),
  presetCheckboxes: Array.from(document.querySelectorAll('.preset-kw-checkbox')),
  keywordInput: document.getElementById('keywordInput'),
  addKeywordBtn: document.getElementById('addKeywordBtn'),
  keywordsList: document.getElementById('keywordsList'),
  simulateIncidentBtn: document.getElementById('simulateIncidentBtn')
};

let currentSettings = { ...DEFAULT_SETTINGS };
let currentAlarmState = { active: false, incident: null };
let currentConnection = { connected: false, openTabCount: 0 };

function renderConnectionStatus(conn, settings) {
  currentConnection = conn || { connected: false, openTabCount: 0, unreadCount: 0 };
  const unread = Number(currentConnection.unreadCount || 0);
  if (els.statUnreadCount) {
    els.statUnreadCount.textContent = String(unread);
  }

  if (!settings.enabled) {
    els.connectionBadge.textContent = 'Paused';
    els.connectionBadge.className = 'status-pill status-off';
    els.connectionSubtext.textContent = 'Monitoring is paused';
    els.connectionLostPanel.classList.add('hidden');
    return;
  }

  if (currentConnection.connected && currentConnection.openTabCount > 0) {
    els.connectionBadge.textContent = settings.awayMode ? 'Away Mode' : 'Connected';
    els.connectionBadge.className = 'status-pill status-ok';
    const acct =
      currentConnection.detectedAccountEmail ||
      settings.monitoredEmail ||
      'Mail Tab Active';
    els.connectionSubtext.textContent = `${acct} • ${unread} unread`;
    els.connectionLostPanel.classList.add('hidden');
  } else {
    els.connectionBadge.textContent = 'Disconnected';
    els.connectionBadge.className = 'status-pill status-err';
    const reason =
      currentConnection.errorReason ||
      'Mail tab is closed — open Gmail or Outlook to monitor';
    els.connectionSubtext.textContent = reason;
    els.connectionLostReason.textContent = reason;
    els.connectionLostPanel.classList.remove('hidden');
  }
}

function renderAlarmBanner(alarmState, settings) {
  currentAlarmState = alarmState || { active: false, incident: null };
  if (currentAlarmState.active && currentAlarmState.incident) {
    els.activeAlarmPanel.classList.remove('hidden');
    els.activeAlarmModeTitle.textContent = settings.awayMode
      ? '🚨 Away Mode — Continuous Alarm'
      : '🚨 Incident Alert (3x Ring)';
    els.activeAlarmSubject.textContent =
      currentAlarmState.incident.subject || '(No Subject)';
    els.activeAlarmSender.textContent = `From: ${
      currentAlarmState.incident.sender || 'On-Call'
    }`;
  } else {
    els.activeAlarmPanel.classList.add('hidden');
  }
}

function renderKeywords(keywords) {
  const activeList = Array.isArray(keywords) ? keywords : [...PRESET_KEYWORDS];
  const lowerSet = new Set(activeList.map((k) => k.toLowerCase().trim()));

  // Sync the 3 preset checkboxes
  for (const cb of els.presetCheckboxes) {
    cb.checked = lowerSet.has(cb.value.toLowerCase());
  }

  // Render any extra custom keywords as removable chips
  els.keywordsList.innerHTML = '';
  const customKeywords = activeList.filter(
    (k) => !PRESET_KEYWORDS.includes(k.toLowerCase().trim())
  );

  customKeywords.forEach((kw) => {
    const chip = document.createElement('span');
    chip.className = 'chip';

    const label = document.createElement('span');
    label.textContent = kw;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.textContent = '×';
    removeBtn.title = `Remove "${kw}"`;
    removeBtn.addEventListener('click', async () => {
      const updated = activeList.filter(
        (item) => item.toLowerCase().trim() !== kw.toLowerCase().trim()
      );
      await saveSettings({
        keywords: updated.length > 0 ? updated : [...PRESET_KEYWORDS]
      });
    });

    chip.appendChild(label);
    chip.appendChild(removeBtn);
    els.keywordsList.appendChild(chip);
  });
}

function renderCustomAudioBar(fileName) {
  if (fileName) {
    els.customAudioBar.classList.remove('hidden');
    els.customAudioNameLabel.textContent = fileName;
  } else {
    els.customAudioBar.classList.add('hidden');
  }
}

function renderSettings(settings) {
  currentSettings = { ...DEFAULT_SETTINGS, ...(settings || {}) };

  els.enabledToggle.checked = Boolean(currentSettings.enabled);
  els.awayModeToggle.checked = Boolean(currentSettings.awayMode);
  els.awaySubtitleText.textContent = currentSettings.awayMode
    ? 'ON: Loops continuously until acknowledged'
    : 'OFF: Rings 3 times then stops';
  els.autoReconnectCheckbox.checked = currentSettings.autoReconnectTab !== false;

  if (document.activeElement !== els.monitoredEmailInput) {
    els.monitoredEmailInput.value = currentSettings.monitoredEmail || '';
  }
  els.mailProviderSelect.value = currentSettings.mailProvider || 'auto';
  els.soundTypeSelect.value = currentSettings.soundType || 'pagerduty';

  const validModes = ['smart', 'any', 'all'];
  const mode = validModes.includes(currentSettings.matchMode) ? currentSettings.matchMode : 'any';
  els.matchModeSelect.value = mode;

  const volPct = Math.round((Number(currentSettings.volume) || 0.9) * 100);
  els.volumeSlider.value = String(volPct);
  els.volumeValueLabel.textContent = `${volPct}%`;

  renderKeywords(currentSettings.keywords);
}

async function saveSettings(partial) {
  const next = {
    ...currentSettings,
    ...partial
  };
  next.loopSound = Boolean(next.awayMode);
  currentSettings = next;
  await chrome.storage.local.set({ settings: next });
  renderSettings(next);
}

async function refreshConnectionStatus() {
  try {
    const status = await chrome.runtime.sendMessage({ type: 'GET_CONNECTION_STATUS' });
    if (status) {
      renderConnectionStatus(status, currentSettings);
    }
  } catch (_e) {}
}

async function loadState() {
  const data = await chrome.storage.local.get([
    'settings',
    'alarmState',
    'connectionHealth',
    'customAudioName'
  ]);

  const mergedSettings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  if (!mergedSettings._v28Migrated) {
    mergedSettings.autoReconnectTab = true;
    mergedSettings.matchMode = 'any';
    if (!Array.isArray(mergedSettings.keywords) || mergedSettings.keywords.length === 0) {
      mergedSettings.keywords = [...PRESET_KEYWORDS];
    }
    mergedSettings._v28Migrated = true;
    await chrome.storage.local.set({ settings: mergedSettings });
  }
  renderSettings(mergedSettings);
  renderAlarmBanner(data.alarmState || { active: false }, currentSettings);
  renderConnectionStatus(data.connectionHealth || { connected: false }, currentSettings);
  renderCustomAudioBar(data.customAudioName || '');
  await refreshConnectionStatus();
}

function handleAudioFileUpload(file) {
  if (!file) return;
  if (!file.type.startsWith('audio/') && !/\.(mp3|wav|ogg|m4a|aac|webm)$/i.test(file.name)) {
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    alert('Please choose an audio file under 8 MB.');
    return;
  }

  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = String(reader.result || '');
    if (!dataUrl.startsWith('data:')) return;
    await chrome.storage.local.set({
      customAudioDataUrl: dataUrl,
      customAudioName: file.name
    });
    renderCustomAudioBar(file.name);
    await saveSettings({ soundType: 'custom' });
  };
  reader.readAsDataURL(file);
}

function bindEvents() {
  els.enabledToggle.addEventListener('change', async () => {
    const enabled = els.enabledToggle.checked;
    await saveSettings({ enabled });
    if (!enabled) {
      await chrome.runtime.sendMessage({ type: 'ACKNOWLEDGE_ALARM' });
    }
    await refreshConnectionStatus();
  });

  els.awayModeToggle.addEventListener('change', async () => {
    await saveSettings({ awayMode: els.awayModeToggle.checked });
    await refreshConnectionStatus();
  });

  els.autoReconnectCheckbox.addEventListener('change', () => {
    saveSettings({ autoReconnectTab: els.autoReconnectCheckbox.checked });
  });

  let emailTimer = null;
  els.monitoredEmailInput.addEventListener('input', () => {
    clearTimeout(emailTimer);
    emailTimer = setTimeout(() => {
      saveSettings({ monitoredEmail: els.monitoredEmailInput.value.trim() });
    }, 250);
  });

  els.mailProviderSelect.addEventListener('change', () => {
    saveSettings({ mailProvider: els.mailProviderSelect.value });
  });

  const handleConnect = async () => {
    const email = els.monitoredEmailInput.value.trim();
    const provider = els.mailProviderSelect.value;
    await saveSettings({ monitoredEmail: email, mailProvider: provider });
    await chrome.runtime.sendMessage({
      type: 'CONNECT_MAILBOX',
      email,
      provider
    });
    setTimeout(refreshConnectionStatus, 400);
  };

  els.connectMailboxBtn.addEventListener('click', handleConnect);
  els.reconnectNowBtn.addEventListener('click', handleConnect);

  if (els.checkMailNowBtn) {
    els.checkMailNowBtn.addEventListener('click', async () => {
      const status = await chrome.runtime.sendMessage({ type: 'CHECK_MAIL_NOW' });
      if (status) {
        renderConnectionStatus(status, currentSettings);
      }
    });
  }

  els.ackAlarmBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'ACKNOWLEDGE_ALARM' });
    renderAlarmBanner({ active: false, incident: null }, currentSettings);
  });

  els.openMailTabBtn.addEventListener('click', async () => {
    const tabId = currentAlarmState.incident ? currentAlarmState.incident.tabId : null;
    const windowId = currentAlarmState.incident ? currentAlarmState.incident.windowId : null;
    await chrome.runtime.sendMessage({ type: 'ACKNOWLEDGE_ALARM' });
    await chrome.runtime.sendMessage({ type: 'FOCUS_MAIL_TAB', tabId, windowId });
  });

  els.soundTypeSelect.addEventListener('change', () => {
    saveSettings({ soundType: els.soundTypeSelect.value });
  });

  els.volumeSlider.addEventListener('input', () => {
    const pct = Number(els.volumeSlider.value) || 90;
    els.volumeValueLabel.textContent = `${pct}%`;
  });

  els.volumeSlider.addEventListener('change', () => {
    const pct = Number(els.volumeSlider.value) || 90;
    saveSettings({ volume: pct / 100 });
  });

  els.previewSoundBtn.addEventListener('click', async () => {
    els.previewSoundBtn.classList.add('hidden');
    els.stopPreviewBtn.classList.remove('hidden');
    await chrome.runtime.sendMessage({
      type: 'PREVIEW_SOUND',
      soundType: els.soundTypeSelect.value,
      volume: (Number(els.volumeSlider.value) || 90) / 100
    });
    setTimeout(() => {
      els.stopPreviewBtn.classList.add('hidden');
      els.previewSoundBtn.classList.remove('hidden');
    }, 4000);
  });

  els.stopPreviewBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'STOP_SOUND' });
    els.stopPreviewBtn.classList.add('hidden');
    els.previewSoundBtn.classList.remove('hidden');
  });

  els.audioDropzone.addEventListener('click', () => {
    els.customAudioInput.click();
  });

  els.customAudioInput.addEventListener('change', () => {
    if (els.customAudioInput.files && els.customAudioInput.files[0]) {
      handleAudioFileUpload(els.customAudioInput.files[0]);
      els.customAudioInput.value = '';
    }
  });

  els.audioDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.audioDropzone.classList.add('drag-over');
  });

  els.audioDropzone.addEventListener('dragleave', () => {
    els.audioDropzone.classList.remove('drag-over');
  });

  els.audioDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.audioDropzone.classList.remove('drag-over');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleAudioFileUpload(e.dataTransfer.files[0]);
    }
  });

  els.playCustomAudioBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({
      type: 'PREVIEW_SOUND',
      soundType: 'custom',
      volume: (Number(els.volumeSlider.value) || 90) / 100
    });
  });

  els.removeCustomAudioBtn.addEventListener('click', async () => {
    await chrome.storage.local.remove(['customAudioDataUrl', 'customAudioName']);
    renderCustomAudioBar('');
    if (currentSettings.soundType === 'custom') {
      await saveSettings({ soundType: 'pagerduty' });
    }
  });

  // Match Mode selector
  els.matchModeSelect.addEventListener('change', () => {
    saveSettings({ matchMode: els.matchModeSelect.value });
  });

  // Preset keyword checkboxes
  for (const cb of els.presetCheckboxes) {
    cb.addEventListener('change', async () => {
      const checkedPresets = els.presetCheckboxes
        .filter((box) => box.checked)
        .map((box) => box.value.toLowerCase());
      const customKeywords = (currentSettings.keywords || []).filter(
        (k) => !PRESET_KEYWORDS.includes(k.toLowerCase().trim())
      );
      const combined = [...checkedPresets, ...customKeywords];
      if (combined.length === 0) {
        // Keep at least one keyword active
        cb.checked = true;
        return;
      }
      await saveSettings({ keywords: combined });
    });
  }

  const handleAddKeyword = async () => {
    const val = els.keywordInput.value.trim().toLowerCase();
    if (!val) return;
    const list = Array.isArray(currentSettings.keywords)
      ? [...currentSettings.keywords]
      : [...PRESET_KEYWORDS];
    if (!list.some((k) => k.toLowerCase().trim() === val)) {
      list.push(val);
      await saveSettings({ keywords: list });
    }
    els.keywordInput.value = '';
  };

  els.addKeywordBtn.addEventListener('click', handleAddKeyword);
  els.keywordInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddKeyword();
    }
  });

  els.resetKeywordsBtn.addEventListener('click', () => {
    saveSettings({
      keywords: [...PRESET_KEYWORDS],
      matchMode: 'any'
    });
  });

  els.simulateIncidentBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({
      type: 'INCIDENT_DETECTED',
      payload: {
        id: `test-${Date.now()}`,
        isTest: true,
        subject: '[Vibe On Call] You are being paged — Cibranium Labs Incident',
        sender: 'Vibe On Call <alerts@cibraniumlabs.com>',
        snippet: 'vibe on call you are being paged — cibranium labs production alert',
        provider: 'Test',
        matchedKeywords: currentSettings.keywords || PRESET_KEYWORDS
      }
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings && changes.settings.newValue) {
      renderSettings(changes.settings.newValue);
    }
    if (changes.alarmState && changes.alarmState.newValue) {
      renderAlarmBanner(changes.alarmState.newValue, currentSettings);
    }
    if (changes.connectionHealth && changes.connectionHealth.newValue) {
      renderConnectionStatus(changes.connectionHealth.newValue, currentSettings);
    }
  });

  // Poll connection health while popup is open so tab close/reopen updates live
  setInterval(refreshConnectionStatus, 2000);
}

document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  loadState();
});
