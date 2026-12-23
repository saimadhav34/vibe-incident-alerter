// Content Script for Vibe Incident Email Alerter v2.3 (Chrome & Edge)
// Strictly triggers ONLY when a brand-new matching email arrives in the inbox — never on page open, refresh, or clicking existing emails.
(() => {
  if (window.__vibeContentScriptLoaded) return;
  window.__vibeContentScriptLoaded = true;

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
    unreadOnly: true,
    alertOnExistingUnread: false,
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

  let currentSettings = { ...DEFAULT_SETTINGS };
  let currentAlarmState = { active: false, incident: null };
  let isBaselineEstablished = false;
  let scanInProgress = false;
  let pendingScanTimer = null;
  let lastMatchedElement = null;
  let heartbeatIntervalId = null;
  let pollScanIntervalId = null;

  // Persistent + in-memory set of email keys already present in inbox so opening/refreshing mail NEVER triggers on existing emails
  let knownEmailKeys = new Set();

  let fallbackAudioEl = null;
  let fallbackAudioCtx = null;
  let fallbackIntervalId = null;

  function detectProvider() {
    const host = window.location.hostname.toLowerCase();
    if (host.includes('mail.google.com')) {
      return 'Gmail';
    }
    if (host.includes('outlook.')) {
      return 'Outlook Web';
    }
    return 'Webmail';
  }

  function normalizeForMatch(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[-_:/\\|•·,.;!?()"'[\]{}]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function detectLoggedInAccountEmail() {
    const titleMatch = (document.title || '').match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
    if (titleMatch) {
      return titleMatch[0].toLowerCase();
    }

    const accountSelectors = [
      'a[aria-label*="@"]',
      'button[aria-label*="@"]',
      'div[aria-label*="@"][role="button"]',
      '[data-email]'
    ];
    for (const sel of accountSelectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const raw = `${el.getAttribute('data-email') || ''} ${el.getAttribute('aria-label') || ''}`;
      const match = raw.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
      if (match) {
        return match[0].toLowerCase();
      }
    }
    return '';
  }

  function checkIsSessionExpiredOrOffline() {
    if (!navigator.onLine) {
      return { ok: false, reason: 'Browser network is offline (No Internet Connection)' };
    }
    const bodyText = (document.body?.innerText || '').toLowerCase();
    const hasOfflineBanner =
      bodyText.includes('you appear to be offline') ||
      bodyText.includes('not connected to the internet') ||
      bodyText.includes('reconnecting in ') ||
      bodyText.includes('session has expired');
    if (hasOfflineBanner) {
      return { ok: false, reason: 'Mailbox reports connection lost or session expired' };
    }
    return { ok: true, reason: '' };
  }

  async function sendHeartbeatPing() {
    try {
      const provider = detectProvider();
      const detectedEmail = detectLoggedInAccountEmail();
      const health = checkIsSessionExpiredOrOffline();
      await chrome.runtime.sendMessage({
        type: 'MAILBOX_HEARTBEAT',
        payload: {
          provider,
          detectedEmail,
          online: health.ok,
          errorReason: health.reason,
          url: window.location.href,
          title: document.title,
          timestamp: Date.now()
        }
      });
    } catch (_err) {}
  }

  function isOwnExtensionElement(el) {
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest('#vibe-incident-alert-banner') ||
      el.closest('#vibe-screen-strobe-overlay')
    );
  }

  // Compute a stable identity key for an inbox email row that:
  // 1) Does NOT change when you click/read the email or refresh the page
  // 2) DOES change when a brand-new email arrives (even with the same subject/body)
  function computeStableEmailKey(provider, row, emailData) {
    if (provider === 'Gmail') {
      const lastMsgNode = row.querySelector('[data-legacy-last-message-id], [data-message-id], [data-thread-id], [data-legacy-thread-id]');
      const msgId = lastMsgNode
        ? (
            lastMsgNode.getAttribute('data-legacy-last-message-id') ||
            lastMsgNode.getAttribute('data-message-id') ||
            lastMsgNode.getAttribute('data-thread-id') ||
            lastMsgNode.getAttribute('data-legacy-thread-id') ||
            ''
          )
        : (row.id || '');
      const threadCount = (row.querySelector('.lj, .bx0')?.textContent || '1').trim();
      const timeCell = row.querySelector('td.xW span[title], td.xW');
      const timeStamp = timeCell
        ? (timeCell.getAttribute('title') || timeCell.textContent || '').trim()
        : '';
      const raw = `gmail|${msgId}|${threadCount}|${timeStamp}|${normalizeForMatch(emailData.subject).slice(0, 80)}`;
      return raw;
    }

    // Outlook Web
    const convNode = row.closest('[data-convid]') || row.querySelector('[data-convid]') || row;
    const convId =
      convNode.getAttribute('data-convid') ||
      convNode.getAttribute('data-item-index') ||
      convNode.getAttribute('id') ||
      '';
    const rowText = (row.innerText || row.getAttribute('aria-label') || '').replace(/\s+/g, ' ');
    const timeMatch = rowText.match(/\b\d{1,2}:\d{2}\s*(?:AM|PM)?\b/i);
    const timeToken = timeMatch ? timeMatch[0].toLowerCase() : '';
    const raw = `outlook|${convId}|${timeToken}|${normalizeForMatch(emailData.sender).slice(0, 40)}|${normalizeForMatch(emailData.subject).slice(0, 80)}|${normalizeForMatch(emailData.snippet).slice(0, 60)}`;
    return raw;
  }

  async function persistKnownEmailKeys() {
    try {
      const arr = Array.from(knownEmailKeys).slice(-300);
      await chrome.storage.local.set({ seenEmailIds: arr });
    } catch (_e) {}
  }

  function extractGmailRowData(row) {
    const isUnread =
      row.classList.contains('zE') ||
      row.querySelector('.zF') !== null ||
      Boolean(row.getAttribute('aria-label') && row.getAttribute('aria-label').toLowerCase().includes('unread'));

    const senderNodes = row.querySelectorAll('.yW [email], .zF, .yX span[email], .yW span');
    const senderParts = [];
    for (const node of senderNodes) {
      const name = (node.textContent || '').trim();
      const emailAttr = node.getAttribute('email') || '';
      if (name && !senderParts.includes(name)) senderParts.push(name);
      if (emailAttr && !senderParts.includes(emailAttr)) senderParts.push(emailAttr);
    }
    const sender = senderParts.join(' ') || 'Sender';

    const subjectEl = row.querySelector('.bog, .y6 span[id], .y6');
    const subject = subjectEl ? (subjectEl.textContent || '').trim() : '';

    const snippetEl = row.querySelector('.y2');
    const snippet = snippetEl ? (snippetEl.textContent || '').replace(/^\s*-\s*/, '').trim() : '';

    return {
      element: row,
      isUnread,
      sender,
      subject,
      snippet,
      fullText: `${sender} ${subject} ${snippet} ${row.innerText || ''}`
    };
  }

  function extractOutlookRowData(row) {
    const ariaLabel = row.getAttribute('aria-label') || '';
    const childAria = Array.from(row.querySelectorAll('[aria-label]'))
      .map(n => n.getAttribute('aria-label') || '')
      .join(' ');
    const combinedAria = `${ariaLabel} ${childAria}`;
    const ariaLower = combinedAria.toLowerCase();

    const isUnread =
      ariaLower.startsWith('unread') ||
      ariaLower.includes(' unread ') ||
      row.querySelector('[title*="Unread" i], [aria-label*="Unread" i], [class*="unread" i]') !== null;

    const senderEl = row.querySelector('[title*="@"], [data-testid*="sender" i], span[title]');
    let sender = senderEl
      ? `${(senderEl.textContent || '').trim()} ${senderEl.getAttribute('title') || ''}`.trim()
      : '';

    const textLines = (row.innerText || '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && line.length < 400);

    if (!sender && textLines.length > 0) {
      sender = textLines[0];
    }

    let subject = '';
    let snippet = '';
    if (textLines.length >= 2) {
      subject = textLines[1];
      snippet = textLines.slice(2).join(' ');
    } else if (combinedAria.trim()) {
      const cleaned = combinedAria.replace(/^Unread\s+/i, '').replace(/^Flagged\s+/i, '').trim();
      subject = cleaned.slice(0, 140);
      snippet = cleaned;
    } else if (textLines.length === 1) {
      subject = textLines[0].slice(0, 140);
      snippet = textLines[0];
    }

    return {
      element: row,
      isUnread,
      sender: sender || 'Outlook Mail',
      subject: subject || '(Outlook Message)',
      snippet: (snippet || combinedAria).slice(0, 240),
      fullText: `${combinedAria} ${sender} ${subject} ${snippet} ${row.innerText || ''}`
    };
  }

  // Only inspect inbox list rows (NOT the reading pane body, so clicking/opening old emails never triggers an alarm!)
  function collectInboxRowElements(provider) {
    if (provider === 'Gmail') {
      return Array.from(document.querySelectorAll('tr.zA')).filter(el => !isOwnExtensionElement(el));
    }

    const selector = [
      'div[data-convid]',
      '[role="option"][aria-label]',
      '[role="listitem"][aria-label]',
      '[role="row"][aria-label]'
    ].join(', ');

    return Array.from(document.querySelectorAll(selector)).filter(el => {
      if (isOwnExtensionElement(el)) return false;
      const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
      return txt.length >= 6;
    });
  }

  function evaluateEmailMatch(emailData, settings) {
    const rawKeywords =
      Array.isArray(settings.keywords) && settings.keywords.length > 0
        ? settings.keywords
        : DEFAULT_KEYWORDS;

    const activeKeywords = rawKeywords
      .map((k) => normalizeForMatch(k))
      .filter((k) => k.length > 0);

    if (activeKeywords.length === 0) {
      return { matched: false, matchedKeywords: [] };
    }

    const senderFilterRaw = normalizeForMatch(settings.senderFilter || '');
    if (senderFilterRaw.length > 0) {
      const senderTokens = (settings.senderFilter || '')
        .split(',')
        .map((s) => normalizeForMatch(s))
        .filter(Boolean);
      const haystackSender = normalizeForMatch(`${emailData.sender} ${emailData.fullText}`);
      const senderMatches = senderTokens.some((token) => haystackSender.includes(token));
      if (!senderMatches) {
        return { matched: false, matchedKeywords: [] };
      }
    }

    const normalizedHaystack = normalizeForMatch(
      `${emailData.subject} ${emailData.sender} ${emailData.snippet} ${emailData.fullText}`
    );

    const matchedKeywords = [];
    for (let i = 0; i < activeKeywords.length; i++) {
      const normKw = activeKeywords[i];
      if (normalizedHaystack.includes(normKw)) {
        matchedKeywords.push(rawKeywords[i] || normKw);
      }
    }

    if (settings.matchMode === 'all') {
      return {
        matched: matchedKeywords.length === activeKeywords.length,
        matchedKeywords
      };
    }

    return {
      matched: matchedKeywords.length > 0,
      matchedKeywords
    };
  }

  function openMatchedEmailRow(element) {
    if (!element || !document.body.contains(element)) return false;
    try {
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      element.classList.add('vibe-incident-matched-row');

      const provider = detectProvider();
      let clickTarget = element;
      if (provider === 'Gmail') {
        clickTarget = element.querySelector('.bog, .y6 span[id], .y6, td.xY') || element;
      } else {
        clickTarget =
          element.querySelector('[role="option"], [data-convid] > div, [tabindex="0"]') || element;
      }

      const evtInit = { bubbles: true, cancelable: true, view: window };
      for (const target of [clickTarget, element]) {
        target.dispatchEvent(new PointerEvent('pointerdown', evtInit));
        target.dispatchEvent(new MouseEvent('mousedown', evtInit));
        target.dispatchEvent(new PointerEvent('pointerup', evtInit));
        target.dispatchEvent(new MouseEvent('mouseup', evtInit));
        target.click();
      }
      return true;
    } catch (err) {
      console.warn('Could not auto-open email row:', err);
      return false;
    }
  }

  async function markElementHighlighted(element) {
    if (!element) return;
    lastMatchedElement = element;
    await new Promise((resolve) => {
      requestAnimationFrame(() => {
        element.classList.add('vibe-incident-matched-row');
        if (currentSettings.autoOpenEmail !== false) {
          openMatchedEmailRow(element);
        }
        resolve();
      });
    });
  }

  async function copyIncidentToClipboard(incident) {
    try {
      const summary = [
        `🚨 VIBE ON-CALL PAGE`,
        `Subject: ${incident.subject || '(No Subject)'}`,
        `From: ${incident.sender || 'Vibe On Call'} (${incident.provider || detectProvider()})`,
        `Time: ${new Date(incident.detectedAt || Date.now()).toLocaleString()}`,
        `Details: ${incident.snippet || ''}`
      ].join('\n');
      await navigator.clipboard.writeText(summary);
      return true;
    } catch (_e) {
      return false;
    }
  }

  // Record all existing emails currently in the inbox as the baseline without triggering any alarm!
  function recordExistingInboxAsBaseline() {
    const provider = detectProvider();
    const rows = collectInboxRowElements(provider);
    for (const row of rows) {
      const emailData = provider === 'Gmail' ? extractGmailRowData(row) : extractOutlookRowData(row);
      const key = computeStableEmailKey(provider, row, emailData);
      knownEmailKeys.add(key);
    }
    if (rows.length > 0) {
      isBaselineEstablished = true;
      persistKnownEmailKeys();
    }
  }

  async function scanInboxBatched() {
    if (scanInProgress || !currentSettings.enabled) return;
    scanInProgress = true;

    try {
      const provider = detectProvider();
      const detectedEmail = detectLoggedInAccountEmail();
      if (detectedEmail) {
        await chrome.storage.local.set({ detectedAccountEmail: detectedEmail });
      }

      const allRows = collectInboxRowElements(provider);
      if (allRows.length === 0) {
        return;
      }

      // If baseline hasn't been established yet in this tab, silently snapshot all current inbox rows!
      if (!isBaselineEstablished) {
        recordExistingInboxAsBaseline();
        return;
      }

      // New emails always arrive at the top of the inbox (check top 5 rows for new arrivals,
      // while recording any scrolled-in older rows below index 4 into knownEmailKeys silently)
      for (let idx = 5; idx < allRows.length; idx++) {
        const r = allRows[idx];
        const d = provider === 'Gmail' ? extractGmailRowData(r) : extractOutlookRowData(r);
        knownEmailKeys.add(computeStableEmailKey(provider, r, d));
      }

      const topRows = allRows.slice(0, 5);
      for (let i = 0; i < topRows.length; i++) {
        const el = topRows[i];
        const emailData = provider === 'Gmail' ? extractGmailRowData(el) : extractOutlookRowData(el);
        if (!emailData.subject && !emailData.fullText.trim()) continue;

        const key = computeStableEmailKey(provider, el, emailData);

        // If this email was already in the inbox, skip it!
        if (knownEmailKeys.has(key)) {
          continue;
        }

        // Mark this new row as seen immediately so it only triggers ONCE when it arrives
        knownEmailKeys.add(key);
        await persistKnownEmailKeys();

        // Only trigger if the newly arrived top email matches the configured keywords
        // (and if unreadOnly is enabled, is unread or at the very top slot index 0)
        if (currentSettings.unreadOnly && !emailData.isUnread && i > 0) {
          continue;
        }

        const { matched, matchedKeywords } = evaluateEmailMatch(emailData, currentSettings);
        if (!matched) {
          continue;
        }

        const uniqueIncidentId = `vibe-${Date.now()}`;
        await markElementHighlighted(emailData.element);

        if (currentSettings.autoCopyIncident) {
          await copyIncidentToClipboard({
            subject: emailData.subject,
            sender: emailData.sender,
            snippet: emailData.snippet,
            provider,
            detectedAt: new Date().toISOString()
          });
        }

        try {
          const response = await chrome.runtime.sendMessage({
            type: 'INCIDENT_DETECTED',
            payload: {
              id: uniqueIncidentId,
              subject: emailData.subject,
              sender: emailData.sender,
              snippet: emailData.snippet,
              provider,
              accountEmail: detectedEmail || currentSettings.monitoredEmail || '',
              matchedKeywords
            }
          });

          if (!response || response.usedOffscreen === false) {
            startFallbackAudio(
              currentSettings.soundType || 'pagerduty',
              currentSettings.volume ?? 0.9,
              Boolean(currentSettings.awayMode)
            );
          }
        } catch (_err) {
          startFallbackAudio(
            currentSettings.soundType || 'pagerduty',
            currentSettings.volume ?? 0.9,
            Boolean(currentSettings.awayMode)
          );
        }

        // Trigger once per scan batch
        break;
      }
    } catch (err) {
      console.error('Error during inbox scan:', err);
    } finally {
      scanInProgress = false;
    }
  }

  function scheduleDebouncedScan() {
    if (pendingScanTimer !== null) return;
    pendingScanTimer = setTimeout(async () => {
      pendingScanTimer = null;
      await scanInboxBatched();
    }, 350);
  }

  function startFallbackAudio(soundType, volume, loop) {
    stopFallbackAudio();
    try {
      const pdUrl = chrome.runtime.getURL('audio/notification.mp3');
      const audio = new Audio(pdUrl);
      audio.volume = Math.max(0.1, Math.min(1.0, volume));
      fallbackAudioEl = audio;
      let count = 1;

      audio.addEventListener('ended', () => {
        if (!fallbackAudioEl) return;
        if (loop || count < 3) {
          count++;
          setTimeout(() => {
            if (fallbackAudioEl) {
              fallbackAudioEl.currentTime = 0;
              fallbackAudioEl.play().catch(() => {});
            }
          }, 300);
        } else {
          stopFallbackAudio();
        }
      });

      audio.play().catch(() => {});
    } catch (_err) {}
  }

  function stopFallbackAudio() {
    if (fallbackAudioEl) {
      try {
        fallbackAudioEl.pause();
        fallbackAudioEl.currentTime = 0;
        fallbackAudioEl.src = '';
      } catch (_e) {}
      fallbackAudioEl = null;
    }
    if (fallbackIntervalId !== null) {
      clearInterval(fallbackIntervalId);
      fallbackIntervalId = null;
    }
    if (fallbackAudioCtx && fallbackAudioCtx.state !== 'closed') {
      try {
        fallbackAudioCtx.close();
      } catch (_e) {}
      fallbackAudioCtx = null;
    }
  }

  function removeInPageBanner() {
    const existing = document.getElementById('vibe-incident-alert-banner');
    if (existing) existing.remove();
    const strobe = document.getElementById('vibe-screen-strobe-overlay');
    if (strobe) strobe.remove();
  }

  function renderInPageBanner(incident) {
    removeInPageBanner();
    if (!incident) return;

    if (currentSettings.screenStrobe !== false) {
      const strobe = document.createElement('div');
      strobe.id = 'vibe-screen-strobe-overlay';
      document.body.appendChild(strobe);
    }

    if (currentSettings.inPageBanner === false) return;

    const banner = document.createElement('div');
    banner.id = 'vibe-incident-alert-banner';
    banner.setAttribute('role', 'alertdialog');
    banner.setAttribute('aria-live', 'assertive');

    const header = document.createElement('div');
    header.className = 'vibe-banner-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'vibe-banner-title-group';

    const badge = document.createElement('span');
    badge.className = 'vibe-banner-badge';
    badge.textContent = currentSettings.awayMode ? '🌙 AWAY MODE ALARM' : '🚨 VIBE ON CALL PAGE';

    const title = document.createElement('h2');
    title.className = 'vibe-banner-title';
    title.textContent = `You Are Being Paged — Cibranium Labs (${incident.provider || detectProvider()})`;

    titleGroup.appendChild(badge);
    titleGroup.appendChild(title);
    header.appendChild(titleGroup);

    const meta = document.createElement('div');
    meta.className = 'vibe-banner-meta';

    const subjectEl = document.createElement('p');
    subjectEl.className = 'vibe-banner-subject';
    subjectEl.textContent = incident.subject || '(No Subject)';

    const senderEl = document.createElement('p');
    senderEl.className = 'vibe-banner-sender';
    senderEl.textContent = `From: ${incident.sender || 'Vibe On Call'}`;

    const snippetEl = document.createElement('p');
    snippetEl.className = 'vibe-banner-snippet';
    snippetEl.textContent =
      incident.snippet || 'From Vibe On Call: You are being paged (Cibranium Labs).';

    meta.appendChild(subjectEl);
    meta.appendChild(senderEl);
    meta.appendChild(snippetEl);

    const actions = document.createElement('div');
    actions.className = 'vibe-banner-actions';

    const keywordsInfo = document.createElement('span');
    keywordsInfo.className = 'vibe-banner-keywords';
    const kwList =
      Array.isArray(incident.matchedKeywords) && incident.matchedKeywords.length > 0
        ? incident.matchedKeywords.join(', ')
        : (currentSettings.keywords || []).join(', ');
    keywordsInfo.textContent = `Matched: ${kwList}`;

    const btnGroup = document.createElement('div');
    btnGroup.className = 'vibe-banner-btn-group';

    if (lastMatchedElement && document.body.contains(lastMatchedElement)) {
      const locateBtn = document.createElement('button');
      locateBtn.type = 'button';
      locateBtn.className = 'vibe-banner-btn vibe-banner-btn-locate';
      locateBtn.textContent = '📬 Open Email';
      locateBtn.addEventListener('click', () => {
        openMatchedEmailRow(lastMatchedElement);
      });
      btnGroup.appendChild(locateBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'vibe-banner-btn vibe-banner-btn-locate';
    copyBtn.textContent = '📋 Copy Details';
    copyBtn.addEventListener('click', async () => {
      await copyIncidentToClipboard(incident);
      copyBtn.textContent = '✅ Copied!';
      setTimeout(() => { copyBtn.textContent = '📋 Copy Details'; }, 1800);
    });
    btnGroup.appendChild(copyBtn);

    const snoozeBtn = document.createElement('button');
    snoozeBtn.type = 'button';
    snoozeBtn.className = 'vibe-banner-btn vibe-banner-btn-locate';
    snoozeBtn.textContent = '⏱️ Snooze 2m';
    snoozeBtn.addEventListener('click', async () => {
      stopFallbackAudio();
      removeInPageBanner();
      try {
        await chrome.runtime.sendMessage({ type: 'SNOOZE_ALARM', minutes: 2 });
      } catch (_e) {}
    });
    btnGroup.appendChild(snoozeBtn);

    const ackBtn = document.createElement('button');
    ackBtn.type = 'button';
    ackBtn.className = 'vibe-banner-btn vibe-banner-btn-ack';
    ackBtn.textContent = '🛑 Acknowledge & Stop Sound';
    ackBtn.addEventListener('click', async () => {
      stopFallbackAudio();
      removeInPageBanner();
      try {
        await chrome.runtime.sendMessage({ type: 'ACKNOWLEDGE_ALARM' });
      } catch (err) {
        console.warn('Error acknowledging alarm:', err);
      }
    });

    btnGroup.appendChild(ackBtn);
    actions.appendChild(keywordsInfo);
    actions.appendChild(btnGroup);

    banner.appendChild(header);
    banner.appendChild(meta);
    banner.appendChild(actions);

    document.body.appendChild(banner);
  }

  function syncBannerWithAlarmState() {
    if (currentAlarmState && currentAlarmState.active && currentAlarmState.incident) {
      renderInPageBanner(currentAlarmState.incident);
    } else {
      stopFallbackAudio();
      removeInPageBanner();
    }
  }

  async function initContentMonitor() {
    try {
      const stored = await chrome.storage.local.get(['settings', 'alarmState', 'seenEmailIds']);

      if (stored.settings) {
        currentSettings = { ...DEFAULT_SETTINGS, ...stored.settings };
      }
      if (Array.isArray(stored.seenEmailIds)) {
        knownEmailKeys = new Set(stored.seenEmailIds);
      }

      // Snapshot all existing emails currently in the inbox during initial load (at 1s and 3s)
      // so opening or refreshing the mail tab NEVER triggers an alarm on existing emails!
      recordExistingInboxAsBaseline();
      setTimeout(() => {
        recordExistingInboxAsBaseline();
        isBaselineEstablished = true;
      }, 2500);

      const observer = new MutationObserver(() => {
        if (!isBaselineEstablished) {
          recordExistingInboxAsBaseline();
        } else {
          scheduleDebouncedScan();
        }
      });

      if (document.body) {
        observer.observe(document.body, {
          childList: true,
          subtree: true
        });
      }

      window.addEventListener('offline', () => {
        sendHeartbeatPing();
      });
      window.addEventListener('online', () => {
        sendHeartbeatPing();
        scheduleDebouncedScan();
      });

      if (heartbeatIntervalId) clearInterval(heartbeatIntervalId);
      heartbeatIntervalId = setInterval(() => {
        sendHeartbeatPing();
      }, 15000);

      if (pollScanIntervalId) clearInterval(pollScanIntervalId);
      pollScanIntervalId = setInterval(() => {
        if (isBaselineEstablished) {
          scanInboxBatched();
        } else {
          recordExistingInboxAsBaseline();
        }
      }, 2500);

      await sendHeartbeatPing();
    } catch (err) {
      console.error('Failed to initialize Vibe Incident Content Monitor:', err);
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;

    if (changes.settings && changes.settings.newValue) {
      currentSettings = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
      syncBannerWithAlarmState();
    }

    if (changes.alarmState && changes.alarmState.newValue) {
      currentAlarmState = changes.alarmState.newValue;
      syncBannerWithAlarmState();
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'PING_VIBE_CONTENT') {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'TRIGGER_SCAN') {
      (async () => {
        if (isBaselineEstablished) {
          await scanInboxBatched();
        } else {
          recordExistingInboxAsBaseline();
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    if (message.type === 'RESET_SEEN_SIGNATURES') {
      recordExistingInboxAsBaseline();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'OPEN_MATCHED_EMAIL') {
      (async () => {
        if (lastMatchedElement && document.body.contains(lastMatchedElement)) {
          const opened = openMatchedEmailRow(lastMatchedElement);
          sendResponse({ ok: true, opened });
          return;
        }
        const provider = detectProvider();
        const elements = collectInboxRowElements(provider);
        for (const el of elements) {
          const emailData = provider === 'Gmail' ? extractGmailRowData(el) : extractOutlookRowData(el);
          const { matched } = evaluateEmailMatch(emailData, currentSettings);
          if (matched) {
            lastMatchedElement = el;
            const opened = openMatchedEmailRow(el);
            sendResponse({ ok: true, opened });
            return;
          }
        }
        sendResponse({ ok: false, opened: false });
      })();
      return true;
    }

    return false;
  });

  initContentMonitor();
})();
