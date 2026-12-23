// Content Script for Vibe Incident Email Alerter v2.2 (Chrome & Edge)
// Real-time DOM & Mutation Monitor for Gmail & Outlook Web with instant keyword detection.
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

  let currentSettings = { ...DEFAULT_SETTINGS };
  let currentAlarmState = { active: false, incident: null };
  let hasCompletedInitialScan = false;
  let scanInProgress = false;
  let pendingScanTimer = null;
  let lastMatchedElement = null;
  let heartbeatIntervalId = null;
  let pollScanIntervalId = null;

  // Track seen row signatures so existing rows don't re-trigger every second,
  // while ANY newly arriving email or updated thread triggers immediately!
  const knownRowSignatures = new Map(); // element -> signature string
  const triggeredSignatures = new Map(); // signature -> timestampMs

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

  function computeRowSignature(provider, el, emailData) {
    const domId =
      el.getAttribute('data-convid') ||
      el.getAttribute('data-legacy-message-id') ||
      el.getAttribute('data-message-id') ||
      el.getAttribute('data-thread-id') ||
      el.getAttribute('id') ||
      '';
    const rawText = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 260);
    const raw = `${provider}|${domId}|${emailData.isUnread ? 'U' : 'R'}|${rawText}`;
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `sig-${(hash >>> 0).toString(16)}`;
  }

  function extractGmailRowData(row) {
    if (!row.matches('tr.zA')) {
      const subjectEl = document.querySelector('h2.hP');
      const senderEl = document.querySelector('span.gD');
      const bodyText = (row.innerText || '').trim();
      const sender = senderEl
        ? `${senderEl.textContent || ''} ${senderEl.getAttribute('email') || ''}`.trim()
        : 'Vibe On Call';
      const subject = subjectEl ? (subjectEl.textContent || '').trim() : 'Gmail Message';
      return {
        element: row,
        isUnread: true,
        sender,
        subject,
        snippet: bodyText.slice(0, 220),
        fullText: `${sender} ${subject} ${bodyText}`
      };
    }

    const isUnread =
      row.classList.contains('zE') ||
      row.querySelector('.zF, b') !== null ||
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

    const isReadingPaneOrToast =
      row.getAttribute('role') === 'alert' ||
      row.getAttribute('role') === 'document' ||
      row.id === 'UniqueMessageBody' ||
      ariaLower.includes('message body');

    // Check unread via aria-label, unread badge/icon, or bold font weight in Outlook
    let hasBoldText = false;
    try {
      const firstSpan = row.querySelector('span, div');
      if (firstSpan) {
        const fw = window.getComputedStyle(firstSpan).fontWeight;
        hasBoldText = Number(fw) >= 600 || fw === 'bold';
      }
    } catch (_e) {}

    const isUnread =
      isReadingPaneOrToast ||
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

  function collectCandidateElements(provider) {
    if (provider === 'Gmail') {
      return Array.from(
        document.querySelectorAll('tr.zA, div.a3s, div[data-message-id]')
      ).filter(el => !isOwnExtensionElement(el));
    }

    // Outlook Web (Office 365, Live, Cloud Microsoft) — covers all list views, reading panes, and live toasts
    const selector = [
      'div[data-convid]',
      '[role="option"]',
      '[role="listitem"]',
      '[role="row"]',
      '[id^="AQAA"]',
      '[aria-label*="Message body" i]',
      '[role="document"]',
      '#UniqueMessageBody',
      '[role="alert"]'
    ].join(', ');

    return Array.from(document.querySelectorAll(selector)).filter(el => {
      if (isOwnExtensionElement(el)) return false;
      const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
      return txt.length >= 4;
    });
  }

  function evaluateEmailMatch(emailData, settings, isNewArrivalAfterInit) {
    // Only enforce unreadOnly on old emails during initial page load;
    // if a brand-new email arrives while the tab is open, ALWAYS check its keywords even if Outlook auto-selects it as read!
    if (settings.unreadOnly && !emailData.isUnread && !isNewArrivalAfterInit) {
      return { matched: false, matchedKeywords: [] };
    }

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

    // Both 'smart' (Default) and 'any' match immediately whenever ANY configured keyword is present
    // (because inbox row previews often truncate the body after the first keyword!)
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

  async function scanInboxBatched() {
    if (scanInProgress || !currentSettings.enabled) return;
    scanInProgress = true;

    try {
      const provider = detectProvider();
      const detectedEmail = detectLoggedInAccountEmail();
      if (detectedEmail) {
        await chrome.storage.local.set({ detectedAccountEmail: detectedEmail });
      }

      const elements = collectCandidateElements(provider);
      const BATCH_SIZE = 25;
      let triggeredInThisScan = false;

      for (let i = 0; i < elements.length; i += BATCH_SIZE) {
        const batch = elements.slice(i, i + BATCH_SIZE);
        const batchMatches = [];

        await new Promise((resolve) => {
          requestAnimationFrame(() => {
            for (const el of batch) {
              const emailData =
                provider === 'Gmail' ? extractGmailRowData(el) : extractOutlookRowData(el);
              if (!emailData.subject && !emailData.fullText.trim()) continue;

              const sig = computeRowSignature(provider, el, emailData);
              const previousSig = knownRowSignatures.get(el);
              const isNewOrUpdatedRow = previousSig !== sig;
              knownRowSignatures.set(el, sig);

              if (!isNewOrUpdatedRow) {
                continue;
              }

              // Avoid firing twice in the same 8-second window when clicking a row changes its read/unread signature
              const contentKey = normalizeForMatch(`${emailData.sender}|${emailData.subject}|${emailData.snippet}`).slice(0, 160);
              const lastTrigAt = triggeredSignatures.get(contentKey) || 0;
              if (Date.now() - lastTrigAt < 8000) {
                continue;
              }

              const { matched, matchedKeywords } = evaluateEmailMatch(
                emailData,
                currentSettings,
                hasCompletedInitialScan
              );

              if (matched) {
                batchMatches.push({
                  sig,
                  contentKey,
                  emailData,
                  matchedKeywords
                });
              }
            }
            resolve();
          });
        });

        for (const match of batchMatches) {
          if (!hasCompletedInitialScan && currentSettings.alertOnExistingUnread === false) {
            continue;
          }

          if (triggeredInThisScan) {
            break;
          }
          triggeredInThisScan = true;
          triggeredSignatures.set(match.contentKey, Date.now());

          // Generate a unique incident ID so every new email arrival triggers the alarm!
          const uniqueIncidentId = `${match.sig}-${Date.now()}`;

          await markElementHighlighted(match.emailData.element);

          if (currentSettings.autoCopyIncident) {
            await copyIncidentToClipboard({
              subject: match.emailData.subject,
              sender: match.emailData.sender,
              snippet: match.emailData.snippet,
              provider,
              detectedAt: new Date().toISOString()
            });
          }

          try {
            const response = await chrome.runtime.sendMessage({
              type: 'INCIDENT_DETECTED',
              payload: {
                id: uniqueIncidentId,
                subject: match.emailData.subject,
                sender: match.emailData.sender,
                snippet: match.emailData.snippet,
                provider,
                accountEmail: detectedEmail || currentSettings.monitoredEmail || '',
                matchedKeywords: match.matchedKeywords
              }
            });

            if (!response || response.usedOffscreen === false) {
              startFallbackAudio(
                currentSettings.soundType || 'pagerduty',
                currentSettings.volume ?? 0.9,
                Boolean(currentSettings.awayMode)
              );
            }
          } catch (err) {
            console.warn('Fallback audio triggered directly in tab:', err);
            startFallbackAudio(
              currentSettings.soundType || 'pagerduty',
              currentSettings.volume ?? 0.9,
              Boolean(currentSettings.awayMode)
            );
          }
        }

        if (triggeredInThisScan) break;
      }

      hasCompletedInitialScan = true;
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

  // Fallback audio player inside the page (plays official PagerDuty MP3 or Web Audio synth)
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

      audio.play().catch(() => {
        // If HTML5 Audio is blocked, fall back to Web Audio API oscillator
        const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AudioContextClass) return;
        fallbackAudioCtx = new AudioContextClass();
        let synthCount = 1;
        const playOnce = () => {
          if (!fallbackAudioCtx || fallbackAudioCtx.state === 'closed') return;
          const now = fallbackAudioCtx.currentTime;
          const osc = fallbackAudioCtx.createOscillator();
          const gain = fallbackAudioCtx.createGain();
          osc.type = soundType === 'pager' ? 'square' : 'sawtooth';
          osc.frequency.setValueAtTime(660, now);
          osc.frequency.linearRampToValueAtTime(940, now + 0.4);
          gain.gain.setValueAtTime(Math.max(0.05, volume * 0.4), now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
          osc.connect(gain);
          gain.connect(fallbackAudioCtx.destination);
          osc.start(now);
          osc.stop(now + 0.88);
        };
        playOnce();
        fallbackIntervalId = setInterval(() => {
          if (!loop && synthCount >= 3) {
            stopFallbackAudio();
            return;
          }
          synthCount++;
          playOnce();
        }, 1100);
      });
    } catch (err) {
      console.warn('Fallback audio error:', err);
    }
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
      if (stored.alarmState) {
        currentAlarmState = stored.alarmState;
      }

      syncBannerWithAlarmState();

      const observer = new MutationObserver(() => {
        scheduleDebouncedScan();
      });

      if (document.body) {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class', 'aria-label', 'title']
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

      // Continuous fast 2.5-second poll in addition to MutationObserver so zero emails are ever missed
      if (pollScanIntervalId) clearInterval(pollScanIntervalId);
      pollScanIntervalId = setInterval(() => {
        scanInboxBatched();
      }, 2500);

      await sendHeartbeatPing();
      await scanInboxBatched();
    } catch (err) {
      console.error('Failed to initialize Vibe Incident Content Monitor:', err);
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;

    if (changes.settings && changes.settings.newValue) {
      currentSettings = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
      syncBannerWithAlarmState();
      // Reset known signatures when keywords change so new keywords immediately scan current inbox
      if (changes.settings.oldValue?.keywords?.join('|') !== changes.settings.newValue?.keywords?.join('|')) {
        knownRowSignatures.clear();
      }
      scheduleDebouncedScan();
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
        await scanInboxBatched();
        sendResponse({ ok: true });
      })();
      return true;
    }

    if (message.type === 'RESET_SEEN_SIGNATURES') {
      knownRowSignatures.clear();
      triggeredSignatures.clear();
      scanInboxBatched();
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
          const { matched } = evaluateEmailMatch({ ...emailData, isUnread: true }, currentSettings, true);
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
