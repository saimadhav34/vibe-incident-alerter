// Content Script for Vibe Incident Email Alerter v2.6 (Checker Plus Unread Monitor + Instant Keyword Trigger)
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
    unreadOnly: false,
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
  let isBaselineReady = false;
  let scanInProgress = false;
  let pendingScanTimer = null;
  let lastMatchedElement = null;
  let heartbeatIntervalId = null;
  let pollScanIntervalId = null;

  let lastCandidateCount = 0;
  let lastDetectedUnreadCount = null; // Tracks unread count like Checker Plus!

  const seenDomElements = new WeakSet();
  const baselineKeyCounts = new Map();
  const baselineUnreadKeyCounts = new Map();
  const baselineRowKeys = new Set();
  let lastTriggerTimeMs = 0;

  let fallbackAudioEl = null;
  let fallbackAudioCtx = null;
  let fallbackIntervalId = null;

  function detectProvider() {
    const host = window.location.hostname.toLowerCase();
    if (host.includes('mail.google.com')) {
      return 'Gmail';
    }
    if (host.includes('outlook.') || host.includes('office.com') || host.includes('cloud.microsoft') || host.includes('live.com')) {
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

  // Extract the exact total Unread Email Count from Gmail or Outlook Web (Checker Plus style)
  function extractExactUnreadCount(provider, unreadRowsCount) {
    const title = document.title || '';

    if (provider === 'Gmail') {
      // 1. Check Gmail tab title: "Inbox (12) - user@gmail.com - Gmail"
      const titleMatch = title.match(/Inbox\s*\((\d[\d,]*)\)/i) || title.match(/\((\d[\d,]*)\)/);
      if (titleMatch) {
        const parsed = parseInt(titleMatch[1].replace(/,/g, ''), 10);
        if (!Number.isNaN(parsed)) return parsed;
      }

      // 2. Check Gmail left sidebar Inbox badge (.bsU inside Inbox nav item)
      const inboxNav = document.querySelector('a[href*="#inbox"][aria-label], [data-tooltip*="Inbox" i]');
      if (inboxNav) {
        const aria = inboxNav.getAttribute('aria-label') || '';
        const ariaMatch = aria.match(/(\d[\d,]*)\s+unread/i);
        if (ariaMatch) {
          const parsed = parseInt(ariaMatch[1].replace(/,/g, ''), 10);
          if (!Number.isNaN(parsed)) return parsed;
        }
        const badgeEl = inboxNav.closest('.aim')?.querySelector('.bsU') || document.querySelector('.aim .aio .bsU');
        if (badgeEl && badgeEl.textContent) {
          const parsed = parseInt(badgeEl.textContent.replace(/,/g, '').trim(), 10);
          if (!Number.isNaN(parsed)) return parsed;
        }
      }
    } else {
      // Outlook Web:
      // 1. Check Outlook left folder pane Inbox item aria-label ("Inbox 5 unread")
      const folderNodes = Array.from(
        document.querySelectorAll('[aria-label*="Inbox" i], [title*="Inbox" i], [data-folder-name="inbox" i]')
      );
      for (const node of folderNodes) {
        const label = `${node.getAttribute('aria-label') || ''} ${node.innerText || ''}`;
        const m = label.match(/(\d[\d,]*)\s*unread/i) || label.match(/Inbox\s+(\d[\d,]*)\b/i);
        if (m) {
          const parsed = parseInt(m[1].replace(/,/g, ''), 10);
          if (!Number.isNaN(parsed)) return parsed;
        }
      }

      // 2. Check Outlook tab title: "(5) Mail - ..."
      const titleMatch = title.match(/^\((\d[\d,]*)\)/) || title.match(/\((\d[\d,]*)\)\s*Mail/i);
      if (titleMatch) {
        const parsed = parseInt(titleMatch[1].replace(/,/g, ''), 10);
        if (!Number.isNaN(parsed)) return parsed;
      }
    }

    return unreadRowsCount;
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

  function isOwnExtensionElement(el) {
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest('#vibe-incident-alert-banner') ||
      el.closest('#vibe-screen-strobe-overlay')
    );
  }

  function collectCandidateElements(provider) {
    if (provider === 'Gmail') {
      return Array.from(
        document.querySelectorAll('tr.zA, [role="main"] tr[role="row"]')
      ).filter(el => !isOwnExtensionElement(el));
    }

    const selector = [
      'div[data-convid]',
      '[role="option"]',
      '[role="listitem"]',
      '[role="row"]',
      '[id^="AQAA"]',
      '[role="alert"]'
    ].join(', ');

    const rawEls = Array.from(document.querySelectorAll(selector)).filter(el => {
      if (isOwnExtensionElement(el)) return false;
      if (el.closest('[role="region"][aria-label*="Reading Pane" i], #UniqueMessageBody, [aria-label*="Message body" i]')) {
        return false;
      }
      const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
      return txt.length >= 6;
    });

    const deduped = [];
    for (const el of rawEls) {
      const hasParentInList = rawEls.some(other => other !== el && other.contains(el));
      if (!hasParentInList) {
        deduped.push(el);
      }
    }
    return deduped;
  }

  function extractGmailRowData(row) {
    // Strictly check Gmail's unread row class (.zE) or unread sender class (.zF) so Drafts/bold snippets never cause false unread counts
    const isUnread =
      row.classList.contains('zE') ||
      row.querySelector('.zF') !== null ||
      Boolean(row.getAttribute('aria-label') && row.getAttribute('aria-label').toLowerCase().includes('unread'));

    const lastMsgEl = row.querySelector('[data-legacy-last-message-id], [data-message-id], [data-thread-id]');
    const msgId = lastMsgEl
      ? (
          lastMsgEl.getAttribute('data-legacy-last-message-id') ||
          lastMsgEl.getAttribute('data-message-id') ||
          lastMsgEl.getAttribute('data-thread-id') ||
          ''
        )
      : '';
    const threadCountEl = row.querySelector('.bx0, .lj');
    const threadCount = threadCountEl ? (threadCountEl.textContent || '').trim() : '';
    const timeEl = row.querySelector('td.xW span[title], td.xW span');
    const timeStamp = timeEl ? (timeEl.getAttribute('title') || timeEl.textContent || '').trim() : '';

    const senderNodes = row.querySelectorAll('.yW [email], .zF, .yP, .yX span[email], .yW span');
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
      msgId,
      threadCount,
      timeStamp,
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

    const isToast = row.getAttribute('role') === 'alert';

    let hasBoldText = false;
    try {
      const firstSpan = row.querySelector('span, div');
      if (firstSpan) {
        const fw = window.getComputedStyle(firstSpan).fontWeight;
        hasBoldText = Number(fw) >= 600 || fw === 'bold';
      }
    } catch (_e) {}

    const isUnread =
      isToast ||
      ariaLower.includes('unread') ||
      hasBoldText ||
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

  function computeContentKey(provider, el, emailData) {
    const domId =
      emailData.msgId ||
      el.getAttribute('data-convid') ||
      el.getAttribute('data-legacy-last-message-id') ||
      el.getAttribute('data-message-id') ||
      '';
    const threadCount = emailData.threadCount || '';
    const timeStamp = emailData.timeStamp || '';
    const normSender = normalizeForMatch(emailData.sender).replace(/^unread\s+/, '').slice(0, 40);
    const normSubj = normalizeForMatch(emailData.subject).replace(/^unread\s+/, '').slice(0, 80);
    const normSnip = normalizeForMatch(emailData.snippet).replace(/^unread\s+/, '').slice(0, 60);
    return `${provider}|${domId}|${threadCount}|${timeStamp}|${normSender}|${normSubj}|${normSnip}`;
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

  // Gather Checker-Plus style unread count + top unread email summaries
  function collectUnreadSummarySnapshot() {
    const provider = detectProvider();
    const elements = collectCandidateElements(provider);
    lastCandidateCount = elements.length;

    const unreadItems = [];
    let unreadRowsInView = 0;

    for (let i = 0; i < Math.min(elements.length, 30); i++) {
      const el = elements[i];
      const d = provider === 'Gmail' ? extractGmailRowData(el) : extractOutlookRowData(el);
      if (d.isUnread) {
        unreadRowsInView++;
        if (unreadItems.length < 6) {
          const { matched } = evaluateEmailMatch(d, currentSettings);
          unreadItems.push({
            sender: (d.sender || 'Sender').slice(0, 60),
            subject: (d.subject || '(No Subject)').slice(0, 100),
            snippet: (d.snippet || '').slice(0, 120),
            provider,
            isVibeMatch: matched
          });
        }
      }
    }

    const totalUnread = extractExactUnreadCount(provider, unreadRowsInView);
    return {
      provider,
      totalUnread,
      unreadRowsInView,
      unreadItems,
      totalRows: elements.length
    };
  }

  async function sendHeartbeatPing() {
    try {
      const detectedEmail = detectLoggedInAccountEmail();
      const health = checkIsSessionExpiredOrOffline();
      const snap = collectUnreadSummarySnapshot();
      await chrome.runtime.sendMessage({
        type: 'MAILBOX_HEARTBEAT',
        payload: {
          provider: snap.provider,
          detectedEmail,
          online: health.ok,
          errorReason: health.reason,
          inboxRowCount: snap.totalRows,
          unreadCount: snap.totalUnread,
          unreadEmails: snap.unreadItems,
          url: window.location.href,
          title: document.title,
          timestamp: Date.now()
        }
      });
    } catch (_err) {}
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

  function captureBaselineSnapshot() {
    const provider = detectProvider();
    const elements = collectCandidateElements(provider);
    lastCandidateCount = elements.length;
    if (elements.length === 0) return false;

    const tempCounts = new Map();
    const tempUnreadCounts = new Map();
    let unreadRowsInView = 0;

    for (const el of elements) {
      seenDomElements.add(el);
      const emailData = provider === 'Gmail' ? extractGmailRowData(el) : extractOutlookRowData(el);
      const key = computeContentKey(provider, el, emailData);
      baselineRowKeys.add(key);
      tempCounts.set(key, (tempCounts.get(key) || 0) + 1);
      if (emailData.isUnread) {
        unreadRowsInView++;
        tempUnreadCounts.set(key, (tempUnreadCounts.get(key) || 0) + 1);
      }
    }

    baselineKeyCounts.clear();
    for (const [k, cnt] of tempCounts.entries()) {
      baselineKeyCounts.set(k, cnt);
    }

    baselineUnreadKeyCounts.clear();
    for (const [k, cnt] of tempUnreadCounts.entries()) {
      baselineUnreadKeyCounts.set(k, cnt);
    }

    lastDetectedUnreadCount = extractExactUnreadCount(provider, unreadRowsInView);
    return true;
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

      if (!isBaselineReady) {
        captureBaselineSnapshot();
        return;
      }

      const elements = collectCandidateElements(provider);
      lastCandidateCount = elements.length;
      if (elements.length === 0) return;

      let unreadRowsInView = 0;
      for (let j = 0; j < Math.min(elements.length, 25); j++) {
        const d = provider === 'Gmail' ? extractGmailRowData(elements[j]) : extractOutlookRowData(elements[j]);
        if (d.isUnread) unreadRowsInView++;
      }
      const currentUnreadCount = extractExactUnreadCount(provider, unreadRowsInView);
      const unreadCountIncreased =
        lastDetectedUnreadCount !== null && currentUnreadCount > lastDetectedUnreadCount;
      lastDetectedUnreadCount = currentUnreadCount;

      const currentScanKeyCounts = new Map();
      const currentScanUnreadKeyCounts = new Map();
      let triggeredMatch = null;

      for (let i = 0; i < elements.length; i++) {
        const el = elements[i];
        const emailData = provider === 'Gmail' ? extractGmailRowData(el) : extractOutlookRowData(el);
        if (!emailData.subject && !emailData.fullText.trim()) continue;

        const key = computeContentKey(provider, el, emailData);
        const newCountForThisKey = (currentScanKeyCounts.get(key) || 0) + 1;
        currentScanKeyCounts.set(key, newCountForThisKey);

        const newUnreadForThisKey = emailData.isUnread
          ? (currentScanUnreadKeyCounts.get(key) || 0) + 1
          : (currentScanUnreadKeyCounts.get(key) || 0);
        if (emailData.isUnread) {
          currentScanUnreadKeyCounts.set(key, newUnreadForThisKey);
        }

        const isToast = el.getAttribute('role') === 'alert';
        const isInTopInboxZone = i < 8 || isToast;

        if (!isInTopInboxZone) {
          seenDomElements.add(el);
          baselineRowKeys.add(key);
          continue;
        }

        const wasElementAlreadySeen = seenDomElements.has(el);
        seenDomElements.add(el);

        const prevKnownCount = baselineKeyCounts.get(key) || 0;
        const prevKnownUnreadCount = baselineUnreadKeyCounts.get(key) || 0;

        // Trigger whenever:
        // 1. An unread email with this key has more unread instances than were in the inbox on the previous scan (handles repeated emails from the same sender with the same keywords!)
        // 2. Total copies of this email row in the inbox increased
        // 3. A brand-new message ID / thread count / timestamp key appeared
        // 4. Total inbox unread count jumped and the top row (i <= 1) is unread
        const isNewUnreadInstance = emailData.isUnread && newUnreadForThisKey > prevKnownUnreadCount;
        const isAdditionalCopyOfSameEmail = newCountForThisKey > prevKnownCount && (!wasElementAlreadySeen || emailData.isUnread);
        const isBrandNewKey = !baselineRowKeys.has(key);
        const isTopRowOnUnreadJump = unreadCountIncreased && i <= 1 && emailData.isUnread;

        if (!isNewUnreadInstance && !isAdditionalCopyOfSameEmail && !isBrandNewKey && !isTopRowOnUnreadJump) {
          continue;
        }

        baselineRowKeys.add(key);

        const { matched, matchedKeywords } = evaluateEmailMatch(emailData, currentSettings);
        if (matched && !triggeredMatch) {
          triggeredMatch = {
            emailData,
            matchedKeywords
          };
        }
      }

      // Sync baseline counts to the current visible inbox state so once an email is read or deleted, the next identical email from the same sender will always trigger!
      baselineKeyCounts.clear();
      for (const [k, cnt] of currentScanKeyCounts.entries()) {
        baselineKeyCounts.set(k, cnt);
      }
      baselineUnreadKeyCounts.clear();
      for (const [k, cnt] of currentScanUnreadKeyCounts.entries()) {
        baselineUnreadKeyCounts.set(k, cnt);
      }

      // Send updated unread count to service worker so badge stays live
      sendHeartbeatPing();

      if (triggeredMatch && Date.now() - lastTriggerTimeMs > 5000) {
        lastTriggerTimeMs = Date.now();
        const uniqueIncidentId = `vibe-${Date.now()}`;

        await markElementHighlighted(triggeredMatch.emailData.element);

        if (currentSettings.autoCopyIncident) {
          await copyIncidentToClipboard({
            subject: triggeredMatch.emailData.subject,
            sender: triggeredMatch.emailData.sender,
            snippet: triggeredMatch.emailData.snippet,
            provider,
            detectedAt: new Date().toISOString()
          });
        }

        try {
          const response = await chrome.runtime.sendMessage({
            type: 'INCIDENT_DETECTED',
            payload: {
              id: uniqueIncidentId,
              subject: triggeredMatch.emailData.subject,
              sender: triggeredMatch.emailData.sender,
              snippet: triggeredMatch.emailData.snippet,
              provider,
              accountEmail: detectedEmail || currentSettings.monitoredEmail || '',
              matchedKeywords: triggeredMatch.matchedKeywords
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
    }, 300);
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
      const stored = await chrome.storage.local.get(['settings', 'alarmState']);

      if (stored.settings) {
        currentSettings = { ...DEFAULT_SETTINGS, ...stored.settings };
      }

      const waitForInboxAndArm = () => {
        const foundAny = captureBaselineSnapshot();
        if (foundAny) {
          setTimeout(() => {
            captureBaselineSnapshot();
            isBaselineReady = true;
            sendHeartbeatPing();
          }, 2200);
        } else {
          setTimeout(waitForInboxAndArm, 400);
        }
      };
      waitForInboxAndArm();

      const observer = new MutationObserver(() => {
        if (!isBaselineReady) {
          captureBaselineSnapshot();
        } else {
          scheduleDebouncedScan();
        }
      });

      if (document.body) {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true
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
      }, 10000);

      if (pollScanIntervalId) clearInterval(pollScanIntervalId);
      pollScanIntervalId = setInterval(() => {
        if (isBaselineReady) {
          scanInboxBatched();
        } else {
          captureBaselineSnapshot();
        }
      }, 1800);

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
      const snap = collectUnreadSummarySnapshot();
      sendResponse({
        ok: true,
        inboxRowCount: snap.totalRows,
        unreadCount: snap.totalUnread,
        unreadEmails: snap.unreadItems,
        isBaselineReady
      });
      return false;
    }

    if (message.type === 'TRIGGER_SCAN') {
      (async () => {
        if (isBaselineReady) {
          await scanInboxBatched();
        } else {
          captureBaselineSnapshot();
        }
        const snap = collectUnreadSummarySnapshot();
        sendResponse({ ok: true, unreadCount: snap.totalUnread, unreadEmails: snap.unreadItems });
      })();
      return true;
    }

    if (message.type === 'RESET_SEEN_SIGNATURES') {
      captureBaselineSnapshot();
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
        const elements = collectCandidateElements(provider);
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
