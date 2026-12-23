// Offscreen Document for Vibe On-Call Alerter v2.2
// Away Mode ON -> Continuous infinite loop until acknowledged.
// Normal Mode (Away Mode OFF) -> Triggers sound exactly 3 times then stops.

let audioCtx = null;
let activeAudioEl = null;
let loopIntervalId = null;
let escalationTimeoutId = null;
let ttsIntervalId = null;
let isPlaying = false;

function getAudioContext() {
  if (!audioCtx || audioCtx.state === 'closed') {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    audioCtx = new AudioContextClass();
  }
  return audioCtx;
}

async function ensureAudioContextResumed() {
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch (err) {
      console.warn('Could not resume AudioContext:', err);
    }
  }
  return ctx;
}

function playSirenCycle(ctx, volume) {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(620, now);
  osc.frequency.linearRampToValueAtTime(960, now + 0.45);
  osc.frequency.linearRampToValueAtTime(620, now + 0.9);

  const safeVol = Math.max(0.05, Math.min(1.0, volume)) * 0.45;
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(safeVol, now + 0.05);
  gain.gain.setValueAtTime(safeVol, now + 0.85);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + 0.96);
}

function playPagerCycle(ctx, volume) {
  const now = ctx.currentTime;
  const safeVol = Math.max(0.05, Math.min(1.0, volume)) * 0.5;
  const offsets = [0, 0.16, 0.32, 0.64, 0.80, 0.96];
  const freqs = [987.77, 1318.51, 987.77, 987.77, 1318.51, 1567.98];

  for (let i = 0; i < offsets.length; i++) {
    const start = now + offsets[i];
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(freqs[i], start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(safeVol, start + 0.01);
    gain.gain.setValueAtTime(safeVol, start + 0.09);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.11);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + 0.12);
  }
}

function playChimeCycle(ctx, volume) {
  const now = ctx.currentTime;
  const safeVol = Math.max(0.05, Math.min(1.0, volume)) * 0.55;
  const notes = [523.25, 659.25, 783.99, 1046.50];

  for (let i = 0; i < notes.length; i++) {
    const start = now + i * 0.18;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(notes[i], start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(safeVol, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.38);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + 0.4);
  }
}

function playRadarCycle(ctx, volume) {
  const now = ctx.currentTime;
  const safeVol = Math.max(0.05, Math.min(1.0, volume)) * 0.5;
  const pulses = [0, 0.25, 0.5];

  for (let i = 0; i < pulses.length; i++) {
    const start = now + pulses[i];
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1350, start);
    osc.frequency.exponentialRampToValueAtTime(850, start + 0.18);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(safeVol, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.19);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + 0.2);
  }
}

async function playConnectionLostTone(volume = 0.8) {
  const ctx = await ensureAudioContextResumed();
  const now = ctx.currentTime;
  const safeVol = Math.max(0.1, Math.min(1.0, volume)) * 0.45;
  const notes = [880, 659.25, 440];

  for (let i = 0; i < notes.length; i++) {
    const start = now + i * 0.22;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(notes[i], start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(safeVol, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.2);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + 0.21);
  }
}

function triggerSingleSynthPattern(ctx, soundType, volume) {
  switch (soundType) {
    case 'pager':
      playPagerCycle(ctx, volume);
      break;
    case 'chime':
      playChimeCycle(ctx, volume);
      break;
    case 'radar':
      playRadarCycle(ctx, volume);
      break;
    case 'siren':
    default:
      playSirenCycle(ctx, volume);
      break;
  }
}

function speakIncidentText(text) {
  try {
    if (!globalThis.speechSynthesis || !text) return;
    globalThis.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.05;
    utter.pitch = 1.05;
    utter.volume = 1.0;
    globalThis.speechSynthesis.speak(utter);
  } catch (err) {
    console.warn('TTS error:', err);
  }
}

function stopAudioPlayback() {
  isPlaying = false;

  if (loopIntervalId !== null) {
    clearInterval(loopIntervalId);
    loopIntervalId = null;
  }
  if (escalationTimeoutId !== null) {
    clearTimeout(escalationTimeoutId);
    escalationTimeoutId = null;
  }
  if (ttsIntervalId !== null) {
    clearInterval(ttsIntervalId);
    ttsIntervalId = null;
  }
  try {
    if (globalThis.speechSynthesis) {
      globalThis.speechSynthesis.cancel();
    }
  } catch (_e) {}

  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
      activeAudioEl.src = '';
    } catch (_e) {}
    activeAudioEl = null;
  }

  if (audioCtx && audioCtx.state !== 'closed') {
    try {
      audioCtx.close();
    } catch (_e) {}
    audioCtx = null;
  }
}

// Play HTML5 Audio file (PagerDuty official audio/notification.mp3 or Custom Uploaded DataURL)
// When loop === true -> loops continuously until acknowledged.
// When loop === false -> plays exactly maxPlays times (e.g., 3 times in Normal Mode, or 1 time for Test) then stops!
async function startFileAudioPlayback({
  srcUrl,
  volume,
  loop,
  maxPlays = 3,
  escalateVolume,
  voiceReadout,
  voiceText
}) {
  const audio = new Audio(srcUrl);
  audio.volume = Math.max(0.05, Math.min(1.0, volume));
  activeAudioEl = audio;
  let playCount = 0;

  const playNext = async () => {
    if (!isPlaying || !activeAudioEl) return;
    playCount++;
    try {
      activeAudioEl.currentTime = 0;
      await activeAudioEl.play();
    } catch (err) {
      console.warn('File audio play failed, falling back to synth:', err);
      const ctx = await ensureAudioContextResumed();
      playPagerCycle(ctx, volume);
    }
  };

  audio.addEventListener('ended', () => {
    if (!isPlaying) return;
    // In Away Mode (loop === true), repeat forever.
    // In Normal Mode (loop === false), repeat until playCount reaches maxPlays (3 times), then stop!
    if (loop || playCount < maxPlays) {
      setTimeout(() => {
        if (isPlaying) playNext();
      }, 300);
    } else {
      stopAudioPlayback();
    }
  });

  await playNext();

  if (loop && escalateVolume) {
    escalationTimeoutId = setTimeout(() => {
      if (isPlaying && activeAudioEl) {
        activeAudioEl.volume = 1.0;
      }
    }, 15000);
  }

  if (voiceReadout && voiceText) {
    setTimeout(() => {
      if (isPlaying) speakIncidentText(voiceText);
    }, 2200);
    if (loop) {
      ttsIntervalId = setInterval(() => {
        if (isPlaying) speakIncidentText(voiceText);
      }, 12000);
    }
  }
}

async function startAudioPlayback({
  soundType = 'pagerduty',
  volume = 0.9,
  loop = true,
  maxPlays = 3,
  customAudioDataUrl = '',
  escalateVolume = true,
  voiceReadout = false,
  voiceText = ''
}) {
  stopAudioPlayback();
  isPlaying = true;

  let currentVol = Math.max(0.05, Math.min(1.0, volume));

  // 1. Official PagerDuty audio (audio/notification.mp3)
  if (soundType === 'pagerduty') {
    const pdUrl = chrome.runtime.getURL('audio/notification.mp3');
    await startFileAudioPlayback({
      srcUrl: pdUrl,
      volume: currentVol,
      loop,
      maxPlays,
      escalateVolume,
      voiceReadout,
      voiceText
    });
    return;
  }

  // 2. Custom uploaded audio from dropbox
  if (soundType === 'custom' && customAudioDataUrl) {
    await startFileAudioPlayback({
      srcUrl: customAudioDataUrl,
      volume: currentVol,
      loop,
      maxPlays,
      escalateVolume,
      voiceReadout,
      voiceText
    });
    return;
  }

  // 3. Built-in Web Audio API Synthesizers
  const ctx = await ensureAudioContextResumed();
  let playCount = 1;
  triggerSingleSynthPattern(ctx, soundType, currentVol);

  if (loop || maxPlays > 1) {
    if (loop && escalateVolume) {
      escalationTimeoutId = setTimeout(() => {
        currentVol = 1.0;
      }, 15000);
    }

    const intervalMs = soundType === 'siren' ? 1100 : 1450;
    loopIntervalId = setInterval(async () => {
      if (!isPlaying) return;
      if (!loop && playCount >= maxPlays) {
        stopAudioPlayback();
        return;
      }
      playCount++;
      const activeCtx = await ensureAudioContextResumed();
      triggerSingleSynthPattern(activeCtx, soundType, currentVol);
    }, intervalMs);
  }

  if (voiceReadout && voiceText) {
    setTimeout(() => {
      if (isPlaying) speakIncidentText(voiceText);
    }, 1800);
    if (loop) {
      ttsIntervalId = setInterval(() => {
        if (isPlaying) speakIncidentText(voiceText);
      }, 12000);
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'OFFSCREEN_START_AUDIO') {
    (async () => {
      try {
        await startAudioPlayback({
          soundType: message.soundType || 'pagerduty',
          volume: typeof message.volume === 'number' ? message.volume : 0.9,
          loop: Boolean(message.loop),
          maxPlays: typeof message.maxPlays === 'number' ? message.maxPlays : 3,
          customAudioDataUrl: message.customAudioDataUrl || '',
          escalateVolume: message.escalateVolume !== false,
          voiceReadout: Boolean(message.voiceReadout),
          voiceText: message.voiceText || ''
        });
        sendResponse({ ok: true });
      } catch (err) {
        console.error('Failed to start offscreen audio:', err);
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'OFFSCREEN_CONNECTION_LOST_BEEP') {
    (async () => {
      try {
        await playConnectionLostTone(message.volume ?? 0.8);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'OFFSCREEN_STOP_AUDIO') {
    stopAudioPlayback();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
