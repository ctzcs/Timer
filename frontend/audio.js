// 共享铃音引擎：内置 4 种 Web Audio 合成铃声 + 本地自定义音频播放，供主窗口与设置试听共用。
(function (root) {
  "use strict";

  let audioCtx = null;
  let activeChimes = [];
  let activeMedia = null;
  let loopTimer = null;
  let endTimer = null;
  let fadeTimer = null;
  let activeToken = 0;

  function clampVol(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.8;
    return Math.min(1, Math.max(0.01, n / 100));
  }

  function ensureContext() {
    try {
      const Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = audioCtx || new Ctx();
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  function playSynthPreset(preset, volume) {
    const ctx = ensureContext();
    if (!ctx) return 0;
    const vol = clampVol(volume);
    const master = ctx.createGain();
    master.gain.setValueAtTime(vol, ctx.currentTime);
    master.connect(ctx.destination);
    const oscs = [];

    const tone = (freq, start, dur, peak, type = "sine", overtoneRatio = 2, overtoneScale = 0.3) => {
      const t = ctx.currentTime + start;
      const layers = [[freq, peak]];
      if (overtoneRatio > 0 && overtoneScale > 0) {
        layers.push([freq * overtoneRatio, peak * overtoneScale]);
      }
      for (const [f, g] of layers) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, g), t + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        osc.connect(gain).connect(master);
        osc.start(t);
        osc.stop(t + dur + 0.05);
        oscs.push(osc);
      }
    };

    let roundMs = 3350;
    let intervalMs = 3500;

    if (preset === "bell") {
      // 清脆桌铃：双敲击高频泛音
      for (const offset of [0, 0.72]) {
        tone(1046.5, offset, 0.95, 0.24, "sine", 2.52, 0.42);
        tone(3136, offset, 0.45, 0.08, "sine", 0, 0);
      }
      roundMs = 1750;
      intervalMs = 2400;
    } else if (preset === "soft") {
      // 柔和木琴：温暖和弦
      const seq = [
        [523.25, 0.00, 0.70],
        [659.25, 0.24, 0.70],
        [783.99, 0.48, 0.75],
        [987.77, 0.72, 1.10],
        [783.99, 1.25, 0.95],
      ];
      for (const [f, s, dur] of seq) {
        tone(f, s, dur, 0.18, "triangle", 2, 0.12);
      }
      roundMs = 2300;
      intervalMs = 2900;
    } else if (preset === "digital") {
      // 经典电子表：四连短鸣 × 2
      for (const group of [0, 0.85]) {
        for (let i = 0; i < 4; i++) {
          tone(2040, group + i * 0.13, 0.085, 0.17, "square", 0, 0);
        }
      }
      roundMs = 1500;
      intervalMs = 2200;
    } else {
      // chime：上行三音琶音两遍 + 收尾长音
      const G5 = 784, C6 = 1047, E6 = 1319;
      const seq = [
        [G5, 0.00, 0.50], [C6, 0.30, 0.50], [E6, 0.60, 0.60],
        [G5, 1.15, 0.50], [C6, 1.45, 0.50], [E6, 1.75, 0.60],
        [C6, 2.30, 1.00],
      ];
      for (const [f, s, dur] of seq) {
        tone(f, s, dur, 0.22, "sine", 2, 0.3);
      }
      roundMs = 3350;
      intervalMs = 3500;
    }

    const entry = { ctx, master, oscs };
    activeChimes.push(entry);
    setTimeout(() => {
      const idx = activeChimes.indexOf(entry);
      if (idx >= 0) activeChimes.splice(idx, 1);
      try { master.disconnect(); } catch {}
    }, roundMs + 250);

    return { roundMs, intervalMs };
  }

  function clearTimers() {
    if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
    if (endTimer) { clearTimeout(endTimer); endTimer = null; }
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
  }

  function stopMedia() {
    if (!activeMedia) return;
    const m = activeMedia;
    activeMedia = null;
    try {
      m.onended = null;
      m.onerror = null;
      m.pause();
      m.removeAttribute("src");
      m.load();
    } catch {}
  }

  function stopSynth() {
    const chimes = activeChimes;
    activeChimes = [];
    for (const ch of chimes) {
      try {
        const now = ch.ctx.currentTime;
        ch.master.gain.cancelScheduledValues(now);
        ch.master.gain.setValueAtTime(Math.max(0.0001, ch.master.gain.value), now);
        ch.master.gain.exponentialRampToValueAtTime(0.0001, now + 0.015);
        for (const osc of ch.oscs) {
          try { osc.stop(now + 0.02); } catch {}
        }
        setTimeout(() => { try { ch.master.disconnect(); } catch {} }, 40);
      } catch {}
    }
  }

  function stop() {
    activeToken++;
    clearTimers();
    stopMedia();
    stopSynth();
  }

  function fadeOutAndStopMedia(token, onDone) {
    if (!activeMedia || token !== activeToken) {
      if (onDone) onDone();
      return;
    }
    const startVol = activeMedia.volume;
    const steps = 6;
    let step = 0;
    if (fadeTimer) clearInterval(fadeTimer);
    fadeTimer = setInterval(() => {
      if (!activeMedia || token !== activeToken) {
        clearInterval(fadeTimer);
        fadeTimer = null;
        return;
      }
      step++;
      activeMedia.volume = Math.max(0, startVol * (1 - step / steps));
      if (step >= steps) {
        clearInterval(fadeTimer);
        fadeTimer = null;
        stop();
        if (onDone) onDone();
      }
    }, 35);
  }

  function playCustomMedia({ url, volume, loop, maxMs, token, onEnded, onFallback }) {
    try {
      const audio = new Audio(url);
      audio.volume = clampVol(volume);
      audio.loop = !!loop;
      activeMedia = audio;

      let settled = false;
      const fail = () => {
        if (settled || token !== activeToken) return;
        settled = true;
        stopMedia();
        if (onFallback) onFallback();
      };

      audio.onerror = fail;
      if (!loop) {
        audio.onended = () => {
          if (settled || token !== activeToken) return;
          settled = true;
          clearTimers();
          stopMedia();
          if (onEnded) onEnded();
        };
      }

      if (maxMs > 0 && Number.isFinite(maxMs)) {
        const fadeLead = maxMs > 400 ? 220 : 0;
        endTimer = setTimeout(() => {
          if (token !== activeToken) return;
          settled = true;
          if (fadeLead > 0) {
            fadeOutAndStopMedia(token, onEnded);
          } else {
            stop();
            if (onEnded) onEnded();
          }
        }, Math.max(50, maxMs - fadeLead));
      }

      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(fail);
      }
    } catch {
      if (onFallback) onFallback();
    }
  }

  function playOnce({ ringtone = "chime", ringtoneUrl = "", volume = 80, maxMs = 0, onEnded } = {}) {
    stop();
    const token = activeToken;
    const finish = () => {
      if (token === activeToken && onEnded) onEnded();
    };

    if (ringtone === "custom" && ringtoneUrl) {
      playCustomMedia({
        url: ringtoneUrl,
        volume,
        loop: false,
        maxMs,
        token,
        onEnded: finish,
        onFallback: () => {
          if (token !== activeToken) return;
          const info = playSynthPreset("chime", volume);
          endTimer = setTimeout(finish, info ? info.roundMs : 3350);
        },
      });
      return;
    }

    const info = playSynthPreset(ringtone, volume);
    endTimer = setTimeout(finish, info ? info.roundMs : 3350);
  }

  function startAlarm({ ringtone = "chime", ringtoneUrl = "", volume = 80, alarmSetting = "loop", onRound, onStop } = {}) {
    stop();
    const token = activeToken;

    if (alarmSetting === "once") {
      playOnce({ ringtone, ringtoneUrl, volume, onEnded: onStop });
      return;
    }

    const limitMs = alarmSetting === "loop" ? Infinity : parseInt(alarmSetting, 10) * 1000;
    const deadline = Number.isFinite(limitMs) ? Date.now() + limitMs : Infinity;

    const startSynthLoop = (preset) => {
      if (token !== activeToken) return;
      if (loopTimer) {
        clearInterval(loopTimer);
        loopTimer = null;
      }
      const first = playSynthPreset(preset, volume);
      const intervalMs = first ? first.intervalMs : 3500;
      loopTimer = setInterval(() => {
        if (token !== activeToken || Date.now() >= deadline) {
          stop();
          if (onStop) onStop();
          return;
        }
        if (onRound) onRound();
        playSynthPreset(preset, volume);
      }, intervalMs);
    };

    if (ringtone === "custom" && ringtoneUrl) {
      playCustomMedia({
        url: ringtoneUrl,
        volume,
        loop: true,
        maxMs: Number.isFinite(limitMs) ? limitMs : 0,
        token,
        onEnded: onStop,
        onFallback: () => startSynthLoop("chime"),
      });
      if (onRound) {
        loopTimer = setInterval(() => {
          if (token !== activeToken || Date.now() >= deadline) {
            clearInterval(loopTimer);
            loopTimer = null;
            return;
          }
          onRound();
        }, 3400);
      }
      return;
    }

    startSynthLoop(ringtone);
  }

  function setLiveVolume(volume) {
    const vol = clampVol(volume);
    if (activeMedia) {
      try { activeMedia.volume = vol; } catch {}
    }
    for (const ch of activeChimes) {
      try {
        ch.master.gain.setTargetAtTime(vol, ch.ctx.currentTime, 0.015);
      } catch {}
    }
  }

  root.TimerAudio = {
    ensureContext,
    playOnce,
    startAlarm,
    setLiveVolume,
    stop,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
