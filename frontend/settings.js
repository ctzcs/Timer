// 设置窗口：通用设置 + 声音与自定义铃声 + 每日时间表。
// 状态以 Go 为唯一事实源：任何一处改动后 Go 广播 state 事件，本页据此重渲染。
"use strict";

const inMyGo = typeof window.mygo !== "undefined" && !!window.mygo.call;
const AudioPlayer = window.TimerAudio;

const el = {
  title: document.getElementById("t-settings"),
  language: document.getElementById("t-language"),
  themeLabel: document.getElementById("t-theme"),
  themeSel: document.getElementById("theme"),
  scaleLabel: document.getElementById("t-scale"),
  scaleSel: document.getElementById("scale"),
  opacityLabel: document.getElementById("t-opacity"),
  opacityRange: document.getElementById("opacity"),
  opacityVal: document.getElementById("opacityVal"),
  sound: document.getElementById("t-sound"),
  notifyLabel: document.getElementById("t-notify"),
  notifyChk: document.getElementById("notify"),
  anim: document.getElementById("t-anim"),
  onTop: document.getElementById("t-ontop"),
  autoStart: document.getElementById("t-autostart"),
  alarm: document.getElementById("t-alarm"),
  update: document.getElementById("t-update"),
  lang: document.getElementById("lang"),
  soundChk: document.getElementById("sound"),
  soundGroup: document.getElementById("soundGroup"),
  animChk: document.getElementById("anim"),
  onTopChk: document.getElementById("ontop"),
  autoStartChk: document.getElementById("autostart"),
  alarmSel: document.getElementById("alarm"),
  ringtoneLabel: document.getElementById("t-ringtone"),
  ringtoneSel: document.getElementById("ringtone"),
  previewBtn: document.getElementById("previewBtn"),
  volumeLabel: document.getElementById("t-volume"),
  volumeRange: document.getElementById("volume"),
  volVal: document.getElementById("volVal"),
  customFileLabel: document.getElementById("t-custom-file"),
  pickRingtoneBtn: document.getElementById("pickRingtone"),
  clearRingtoneBtn: document.getElementById("clearRingtone"),
  customName: document.getElementById("customName"),
  customErr: document.getElementById("customErr"),
  updBtn: document.getElementById("upd"),
  updStatus: document.getElementById("upd-status"),
  ver: document.querySelector(".ver"),
  navGeneral: document.getElementById("t-nav-general"),
  navSound: document.getElementById("t-nav-sound"),
  navTimetable: document.getElementById("t-nav-timetable"),
  secAppearance: document.getElementById("t-sec-appearance"),
  secBehavior: document.getElementById("t-sec-behavior"),
  secAudio: document.getElementById("t-sec-audio"),
  secCustom: document.getElementById("t-sec-custom"),
  secCycle: document.getElementById("t-sec-cycle"),
  // 循环作息
  modeLabel: document.getElementById("t-mode"),
  cycleWorkLabel: document.getElementById("t-cycle-work"),
  cycleRestLabel: document.getElementById("t-cycle-rest"),
  cycleLongRestLabel: document.getElementById("t-cycle-long-rest"),
  cycleLongEveryLabel: document.getElementById("t-cycle-long-every"),
  cycleAutoLabel: document.getElementById("t-cycle-auto"),
  minWork: document.getElementById("t-min-work"),
  minRest: document.getElementById("t-min-rest"),
  minLong: document.getElementById("t-min-long"),
  roundUnit: document.getElementById("t-round-unit"),
  longHint: document.getElementById("t-long-hint"),
  schedTitle: document.getElementById("t-sched"),
  schedHint: document.getElementById("t-sched-hint"),
  modeSel: document.getElementById("mode"),
  cycleWork: document.getElementById("cycleWork"),
  cycleRest: document.getElementById("cycleRest"),
  cycleLongRest: document.getElementById("cycleLongRest"),
  cycleLongEvery: document.getElementById("cycleLongEvery"),
  cycleAutoChk: document.getElementById("cycleAuto"),
  schedList: document.getElementById("schedList"),
  schedWarn: document.getElementById("schedWarn"),
  schedAdd: document.getElementById("schedAdd"),
};

let currentLang = "zh-CN";
let updateState = "idle"; // idle / checking / found / downloading
let pendingUpdate = null; // 检查到的更新（含 url、latest）
let dragState = null; // 进行中的拖动 { finish(save) }，全局只允许一个
let hasInvalidSchedule = false; // 课表存在临时非法行时不落盘、不被广播覆盖
let lastCycle = { work: 45, rest: 10, longEvery: 0, longRest: 15, auto: true };
let currentTheme = "light";
let currentRingtoneUrl = "";
let currentRingtoneName = "";
let previewing = false;
const systemDarkMQ = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function applyTheme(t) {
  currentTheme = t === "dark" || t === "system" ? t : "light";
  const resolved = currentTheme === "system" && systemDarkMQ && systemDarkMQ.matches ? "dark" : (currentTheme === "dark" ? "dark" : "light");
  document.documentElement.dataset.theme = resolved;
}

if (systemDarkMQ && typeof systemDarkMQ.addEventListener === "function") {
  systemDarkMQ.addEventListener("change", () => {
    if (currentTheme === "system") applyTheme("system");
  });
}

function applyTexts(d) {
  document.title = d.settings;
  document.documentElement.lang = currentLang;
  el.title.textContent = d.settings;
  el.language.textContent = d.language;
  el.themeLabel.textContent = d.themeLabel;
  el.scaleLabel.textContent = d.scaleLabel;
  el.opacityLabel.textContent = d.opacityLabel;
  el.sound.textContent = d.sound;
  el.notifyLabel.textContent = d.notifyLabel;
  for (const opt of el.themeSel.options) {
    if (opt.value === "light") opt.textContent = d.themeLight;
    else if (opt.value === "dark") opt.textContent = d.themeDark;
    else if (opt.value === "system") opt.textContent = d.themeSystem;
  }
  for (const opt of el.scaleSel.options) {
    if (opt.value === "80") opt.textContent = d.scaleCompact;
    else if (opt.value === "100") opt.textContent = d.scaleNormal;
    else if (opt.value === "115") opt.textContent = d.scaleLarge;
  }
  el.anim.textContent = d.anim;
  el.onTop.textContent = d.onTop;
  el.autoStart.textContent = d.autoStart;
  el.alarm.textContent = d.alarm;
  el.update.textContent = d.update;
  el.navGeneral.textContent = d.navGeneral;
  el.navSound.textContent = d.navSound;
  el.navTimetable.textContent = d.navTimetable;
  el.secAppearance.textContent = d.secAppearance;
  el.secBehavior.textContent = d.secBehavior;
  el.secAudio.textContent = d.secAudio;
  el.secCustom.textContent = d.secCustomRingtone;
  el.secCycle.textContent = d.secCycleParams;
  // 声音与铃声
  el.ringtoneLabel.textContent = d.ringtoneLabel;
  el.volumeLabel.textContent = d.volumeLabel;
  el.customFileLabel.textContent = d.customFileLabel;
  el.pickRingtoneBtn.textContent = d.chooseFile;
  el.clearRingtoneBtn.textContent = d.clearFile;
  for (const opt of el.ringtoneSel.options) {
    if (opt.value === "chime") opt.textContent = d.ringChime;
    else if (opt.value === "bell") opt.textContent = d.ringBell;
    else if (opt.value === "soft") opt.textContent = d.ringSoft;
    else if (opt.value === "digital") opt.textContent = d.ringDigital;
    else if (opt.value === "custom") opt.textContent = d.ringCustom;
  }
  updatePreviewBtn();
  updateCustomFileUI(d);
  // 循环作息
  el.modeLabel.textContent = d.modeLabel;
  el.cycleWorkLabel.textContent = d.cycleWork;
  el.cycleRestLabel.textContent = d.cycleRest;
  el.cycleLongRestLabel.textContent = d.cycleLongRest;
  el.cycleLongEveryLabel.textContent = d.cycleLongEvery;
  el.cycleAutoLabel.textContent = d.cycleAuto;
  el.minWork.textContent = d.unit;
  el.minRest.textContent = d.unit;
  el.minLong.textContent = d.unit;
  el.roundUnit.textContent = d.roundUnit;
  el.longHint.textContent = d.longEveryHint;
  el.schedTitle.textContent = d.schedTitle;
  el.schedHint.textContent = d.schedEmpty;
  el.schedAdd.textContent = d.schedAdd;
  for (const opt of el.modeSel.options) {
    if (opt.value === "countdown") opt.textContent = d.modeCountdown;
    else if (opt.value === "cycle") opt.textContent = d.modeCycle;
  }
  for (const opt of el.alarmSel.options) {
    if (opt.value === "once") opt.textContent = d.alarmOnce;
    else if (opt.value === "10") opt.textContent = d.alarm10;
    else if (opt.value === "30") opt.textContent = d.alarm30;
    else if (opt.value === "loop") opt.textContent = d.alarmLoop;
  }
}

function updatePreviewBtn() {
  const d = window.TimerI18N.pick(currentLang);
  el.previewBtn.textContent = previewing ? d.previewStop : d.previewPlay;
  el.previewBtn.classList.toggle("playing", previewing);
}

function stopPreview() {
  if (!previewing) return;
  previewing = false;
  AudioPlayer.stop();
  updatePreviewBtn();
}

function updateCustomFileUI(d) {
  const hasFile = !!currentRingtoneUrl;
  const customOpt = el.ringtoneSel.querySelector('option[value="custom"]');
  if (customOpt) customOpt.disabled = !hasFile;
  el.clearRingtoneBtn.style.display = hasFile ? "" : "none";
  el.customName.classList.toggle("has-file", hasFile);
  el.customName.textContent = hasFile ? (currentRingtoneName || d.ringCustom) : d.noCustomFile;
  el.customName.title = hasFile ? currentRingtoneName : "";
}

function applyState(s) {
  if (!s) return;
  currentLang = s.lang || "zh-CN";
  currentRingtoneUrl = s.ringtoneUrl || "";
  currentRingtoneName = s.ringtoneName || "";
  const d = window.TimerI18N.pick(currentLang);
  applyTexts(d);
  applyTheme(s.theme || "light");
  el.ver.textContent = "v" + (s.version || "0.3.0");

  lastCycle = {
    work: s.cycleWork > 0 ? s.cycleWork : 45,
    rest: s.cycleRest > 0 ? s.cycleRest : 10,
    longEvery: s.cycleLongEvery > 0 ? s.cycleLongEvery : 0,
    longRest: s.cycleLongRest > 0 ? s.cycleLongRest : 15,
    auto: s.cycleAuto !== false,
  };

  // 避免回显覆盖正在进行的交互
  if (document.activeElement !== el.lang) el.lang.value = currentLang;
  if (document.activeElement !== el.themeSel) el.themeSel.value = currentTheme;
  if (document.activeElement !== el.scaleSel) {
    el.scaleSel.value = String(s.scale === 80 || s.scale === 115 ? s.scale : 100);
  }
  if (document.activeElement !== el.opacityRange) {
    const op = Number.isFinite(Number(s.opacity)) ? Math.min(100, Math.max(40, Math.round(Number(s.opacity)))) : 100;
    el.opacityRange.value = op;
    el.opacityVal.textContent = op + "%";
  }
  if (document.activeElement !== el.alarmSel) el.alarmSel.value = s.alarm || "loop";
  if (document.activeElement !== el.ringtoneSel) {
    el.ringtoneSel.value = (s.ringtone === "custom" && !currentRingtoneUrl) ? "chime" : (s.ringtone || "chime");
  }
  if (document.activeElement !== el.volumeRange) {
    const vol = Number.isFinite(Number(s.volume)) && Number(s.volume) >= 1 ? Math.min(100, Math.round(Number(s.volume))) : 80;
    el.volumeRange.value = vol;
    el.volVal.textContent = vol + "%";
  }
  if (document.activeElement !== el.modeSel) el.modeSel.value = s.mode === "cycle" ? "cycle" : "countdown";
  if (document.activeElement !== el.cycleWork) el.cycleWork.value = lastCycle.work;
  if (document.activeElement !== el.cycleRest) el.cycleRest.value = lastCycle.rest;
  if (document.activeElement !== el.cycleLongRest) el.cycleLongRest.value = lastCycle.longRest;
  if (document.activeElement !== el.cycleLongEvery) el.cycleLongEvery.value = lastCycle.longEvery;
  el.cycleAutoChk.checked = lastCycle.auto;
  el.soundChk.checked = s.sound !== false;
  el.notifyChk.checked = s.notify !== false;
  el.soundGroup.classList.toggle("muted", !el.soundChk.checked);
  if (!el.soundChk.checked) stopPreview();
  el.animChk.checked = s.anim !== false;
  el.onTopChk.checked = s.alwaysOnTop === true;
  el.autoStartChk.checked = s.autoStart === true;

  // 课表编辑中（任一输入框持有焦点）、存在未改完的非法行或拖动进行中不重建列表
  if (!dragActive && !hasInvalidSchedule && !el.schedList.contains(document.activeElement)) {
    renderSchedule(Array.isArray(s.schedule) ? s.schedule : []);
  } else {
    validateScheduleDOM();
  }
  setUpdateUI();
}

// ---- 每日课表编辑器 ----

function renderSchedule(rules) {
  el.schedList.textContent = "";
  for (const r of rules) el.schedList.appendChild(makeSchedRow(r));
  updateSchedHint();
  validateScheduleDOM();
}

function makeSchedRow(rule) {
  const d = window.TimerI18N.pick(currentLang);
  const row = document.createElement("div");
  row.className = "sched-row";

  const grip = document.createElement("span");
  grip.className = "grip";
  grip.textContent = "⋮⋮";
  grip.title = d.schedDrag;
  makeDraggable(row, grip);

  const start = document.createElement("input");
  start.type = "time";
  start.value = rule.start || "09:00";
  const dash = document.createElement("span");
  dash.className = "dash";
  dash.textContent = "–";
  const end = document.createElement("input");
  end.type = "time";
  end.value = rule.end || "12:00";

  const type = document.createElement("select");
  for (const [v, key] of [["cycle", "schedCycle"], ["break", "schedBreak"]]) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = d[key];
    type.appendChild(opt);
  }
  type.value = rule.type === "break" ? "break" : "cycle";

  const del = document.createElement("button");
  del.className = "del";
  del.textContent = "✕";
  del.title = "✕";
  del.addEventListener("click", () => {
    row.remove();
    commitSchedule();
  });

  for (const input of [start, end, type]) {
    input.addEventListener("change", commitSchedule);
  }
  row.append(grip, start, dash, end, type, del);
  return row;
}

let dragActive = false;

function makeDraggable(row, grip) {
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (dragState) dragState.finish(false);
    try { grip.setPointerCapture(e.pointerId); } catch {}
    const step = row.offsetHeight + 4;
    let startY = e.clientY;
    let dy = 0;
    let moved = false;
    let done = false;
    row.classList.add("dragging");
    dragActive = true;
    const move = (ev) => {
      dy = ev.clientY - startY;
      row.style.transform = `translateY(${dy}px)`;
      if (dy > step / 2) {
        const next = row.nextElementSibling;
        if (next) {
          row.before(next);
          startY += step;
          dy -= step;
          row.style.transform = `translateY(${dy}px)`;
          moved = true;
        }
      } else if (dy < -step / 2) {
        const prev = row.previousElementSibling;
        if (prev) {
          row.after(prev);
          startY -= step;
          dy += step;
          row.style.transform = `translateY(${dy}px)`;
          moved = true;
        }
      }
    };
    const finish = (save) => {
      if (done) return;
      done = true;
      dragState = null;
      dragActive = false;
      grip.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", blurFinish);
      grip.removeEventListener("lostpointercapture", lost);
      row.style.transform = "";
      row.classList.remove("dragging");
      if (save && moved) commitSchedule();
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const lost = () => finish(true);
    const blurFinish = () => finish(false);
    grip.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", blurFinish);
    grip.addEventListener("lostpointercapture", lost);
    dragState = { finish };
  });
}

function nextSlotDefaults() {
  const last = el.schedList.lastElementChild;
  if (!last) return { start: "09:00", end: "12:00", type: "cycle" };
  const times = last.querySelectorAll("input");
  const type = last.querySelector("select");
  const nextType = type && type.value === "break" ? "cycle" : "break";
  const end = times[1].value || "18:00";
  const endMin = window.TimerEngine.validHM(end) ? window.TimerEngine.hmToMin(end) : 18 * 60;
  if (endMin >= 23 * 60 + 55) {
    return { start: "09:00", end: "12:00", type: nextType };
  }
  const toHM = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  return {
    start: toHM(endMin),
    end: toHM(Math.min(23 * 60 + 59, endMin + 60)),
    type: nextType,
  };
}

function validateScheduleDOM() {
  const d = window.TimerI18N.pick(currentLang);
  const rows = Array.from(el.schedList.children);
  const rules = rows.map((row) => {
    const times = row.querySelectorAll("input");
    const type = row.querySelector("select");
    return { start: times[0].value, end: times[1].value, type: type.value };
  });
  const flags = window.TimerEngine.analyzeSchedule(rules);
  let anyInvalid = false;
  let anyOverlap = false;
  for (let i = 0; i < rows.length; i++) {
    const f = flags[i];
    rows[i].classList.toggle("invalid", f.invalid);
    rows[i].classList.toggle("overlap", !f.invalid && f.overlap);
    if (f.invalid) anyInvalid = true;
    if (!f.invalid && f.overlap) anyOverlap = true;
  }
  hasInvalidSchedule = anyInvalid;
  if (el.schedWarn) {
    el.schedWarn.classList.remove("err", "warn");
    if (anyInvalid) {
      el.schedWarn.textContent = d.schedInvalid;
      el.schedWarn.classList.add("err");
    } else if (anyOverlap) {
      el.schedWarn.textContent = d.schedOverlap;
      el.schedWarn.classList.add("warn");
    } else {
      el.schedWarn.textContent = "";
    }
  }
  return { rules, anyInvalid };
}

function commitSchedule() {
  updateSchedHint();
  const { rules, anyInvalid } = validateScheduleDOM();
  if (anyInvalid) return;
  if (inMyGo) {
    window.mygo.call("Timer.SaveSchedule", rules).catch((e) => console.error(e));
  } else {
    const s = lsLoad();
    s.schedule = rules;
    localStorage.setItem("timer-state", JSON.stringify(s));
  }
}

function updateSchedHint() {
  el.schedHint.style.display = el.schedList.children.length ? "none" : "";
}

// ---- 导航分区 ----

function switchPanel(name) {
  for (const item of document.querySelectorAll(".nav-item")) {
    item.classList.toggle("active", item.dataset.panel === name);
  }
  for (const panel of document.querySelectorAll(".panel")) {
    panel.classList.toggle("active", panel.id === "panel-" + name);
  }
}

// ---- 检查更新 ----

function setUpdateUI() {
  const d = window.TimerI18N.pick(currentLang);
  el.updBtn.disabled = updateState === "checking" || updateState === "downloading";
  el.updBtn.textContent =
    updateState === "checking" ? d.checking :
    updateState === "downloading" ? d.downloading :
    updateState === "found" ? d.downloadUpdate :
    d.checkUpdate;
}

function setUpdStatus(text, isErr) {
  el.updStatus.textContent = text || "";
  el.updStatus.classList.toggle("err", !!isErr);
}

async function onCheckUpdate() {
  const d = window.TimerI18N.pick(currentLang);
  if (updateState === "idle") {
    updateState = "checking";
    setUpdStatus("");
    setUpdateUI();
    const info = await window.mygo.call("Timer.CheckUpdate").catch((e) => ({ message: String(e) }));
    if (updateState !== "checking") return;
    if (info.message) {
      setUpdStatus(d.updateFailed + ": " + info.message, true);
      updateState = "idle";
    } else if (info.hasUpdate) {
      pendingUpdate = info;
      updateState = "found";
      setUpdStatus(d.updateFound + ": v" + info.latest);
    } else {
      setUpdStatus(d.upToDate);
      updateState = "idle";
      setTimeout(() => { if (updateState === "idle") setUpdStatus(""); }, 3000);
    }
    setUpdateUI();
  } else if (updateState === "found" && pendingUpdate) {
    updateState = "downloading";
    setUpdateUI();
    const err = await window.mygo.call("Timer.ApplyUpdate", pendingUpdate.url)
      .then(() => null)
      .catch((e) => String(e));
    if (err) {
      setUpdStatus(d.downloadFailed + ": " + err, true);
      updateState = "found";
      setUpdateUI();
      return;
    }
    setUpdStatus(d.downloading);
  }
}

// ---- 自定义铃声与试听 ----

function togglePreview() {
  if (previewing) {
    stopPreview();
    return;
  }
  previewing = true;
  updatePreviewBtn();
  const vol = Math.min(100, Math.max(1, parseInt(el.volumeRange.value, 10) || 80));
  AudioPlayer.playOnce({
    ringtone: el.ringtoneSel.value,
    ringtoneUrl: currentRingtoneUrl,
    volume: vol,
    onEnded: () => {
      previewing = false;
      updatePreviewBtn();
    },
  });
}

async function onPickRingtone() {
  el.customErr.textContent = "";
  if (!inMyGo) return;
  el.pickRingtoneBtn.disabled = true;
  try {
    const res = await window.mygo.call("Timer.PickRingtone");
    if (res && res.error) {
      const d = window.TimerI18N.pick(currentLang);
      el.customErr.textContent = res.error === "file_too_large"
        ? d.fileTooLarge
        : `${d.pickFailed}: ${res.error}`;
    }
  } catch (e) {
    const d = window.TimerI18N.pick(currentLang);
    el.customErr.textContent = `${d.pickFailed}: ${String(e)}`;
  } finally {
    el.pickRingtoneBtn.disabled = false;
  }
}

function lsLoad() {
  try { return JSON.parse(localStorage.getItem("timer-state")) || {}; }
  catch { return {}; }
}

function saveLocalPatch(patch) {
  const s = Object.assign(lsLoad(), patch);
  localStorage.setItem("timer-state", JSON.stringify(s));
  applyState(s);
}

async function init() {
  for (const item of document.querySelectorAll(".nav-item")) {
    item.addEventListener("click", () => switchPanel(item.dataset.panel));
  }

  el.lang.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetLang", el.lang.value).catch((e) => console.error(e))
      : saveLocalPatch({ lang: el.lang.value }));
  el.themeSel.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetTheme", el.themeSel.value).catch((e) => console.error(e))
      : saveLocalPatch({ theme: el.themeSel.value }));
  el.scaleSel.addEventListener("change", () => {
    const sc = parseInt(el.scaleSel.value, 10) || 100;
    return inMyGo
      ? window.mygo.call("Timer.SetScale", sc).catch((e) => console.error(e))
      : saveLocalPatch({ scale: sc });
  });
  el.opacityRange.addEventListener("input", () => {
    el.opacityVal.textContent = el.opacityRange.value + "%";
  });
  el.opacityRange.addEventListener("change", () => {
    const op = Math.min(100, Math.max(40, parseInt(el.opacityRange.value, 10) || 100));
    return inMyGo
      ? window.mygo.call("Timer.SetOpacity", op).catch((e) => console.error(e))
      : saveLocalPatch({ opacity: op });
  });
  el.alarmSel.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetAlarm", el.alarmSel.value).catch((e) => console.error(e))
      : saveLocalPatch({ alarm: el.alarmSel.value }));
  el.ringtoneSel.addEventListener("change", () => {
    stopPreview();
    return inMyGo
      ? window.mygo.call("Timer.SetRingtone", el.ringtoneSel.value).catch((e) => console.error(e))
      : saveLocalPatch({ ringtone: el.ringtoneSel.value });
  });
  el.volumeRange.addEventListener("input", () => {
    el.volVal.textContent = el.volumeRange.value + "%";
    if (previewing) AudioPlayer.setLiveVolume(parseInt(el.volumeRange.value, 10));
  });
  el.volumeRange.addEventListener("change", () => {
    const vol = Math.min(100, Math.max(1, parseInt(el.volumeRange.value, 10) || 80));
    return inMyGo
      ? window.mygo.call("Timer.SetVolume", vol).catch((e) => console.error(e))
      : saveLocalPatch({ volume: vol });
  });
  el.previewBtn.addEventListener("click", togglePreview);
  el.pickRingtoneBtn.addEventListener("click", onPickRingtone);
  el.clearRingtoneBtn.addEventListener("click", () => {
    stopPreview();
    el.customErr.textContent = "";
    return inMyGo
      ? window.mygo.call("Timer.ClearCustomRingtone").catch((e) => console.error(e))
      : saveLocalPatch({ ringtone: "chime", ringtoneUrl: "", ringtoneName: "" });
  });

  el.modeSel.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetMode", el.modeSel.value).catch((e) => console.error(e))
      : saveLocalPatch({ mode: el.modeSel.value }));
  el.cycleWork.addEventListener("change", commitCycle);
  el.cycleRest.addEventListener("change", commitCycle);
  el.cycleLongRest.addEventListener("change", commitCycle);
  el.cycleLongEvery.addEventListener("change", commitCycle);
  el.cycleAutoChk.addEventListener("change", commitCycle);
  el.schedAdd.addEventListener("click", () => {
    el.schedList.appendChild(makeSchedRow(nextSlotDefaults()));
    commitSchedule();
  });
  el.soundChk.addEventListener("change", () => {
    if (!el.soundChk.checked) stopPreview();
    return inMyGo
      ? window.mygo.call("Timer.SetSound", el.soundChk.checked).catch((e) => console.error(e))
      : saveLocalPatch({ sound: el.soundChk.checked });
  });
  el.notifyChk.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetNotify", el.notifyChk.checked).catch((e) => console.error(e))
      : saveLocalPatch({ notify: el.notifyChk.checked }));
  el.animChk.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetAnim", el.animChk.checked).catch((e) => console.error(e))
      : saveLocalPatch({ anim: el.animChk.checked }));
  el.onTopChk.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetAlwaysOnTop", el.onTopChk.checked).catch((e) => console.error(e))
      : saveLocalPatch({ alwaysOnTop: el.onTopChk.checked }));
  el.autoStartChk.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetAutoStart", el.autoStartChk.checked).catch((e) => console.error(e))
      : saveLocalPatch({ autoStart: el.autoStartChk.checked }));

  window.addEventListener("beforeunload", stopPreview);

  if (inMyGo) {
    el.updBtn.addEventListener("click", () => onCheckUpdate().catch((e) => console.error(e)));
    if (typeof window.mygo.on === "function") {
      window.mygo.on("state", applyState);
    }
    applyState(await window.mygo.call("Timer.LoadSettings"));
  } else {
    const demo = Object.assign({
      version: "0.3.0", lang: "zh-CN", theme: "light", opacity: 100, scale: 100,
      sound: true, notify: true, anim: true, alwaysOnTop: true, autoStart: false,
      alarm: "loop", ringtone: "chime", ringtoneUrl: "", ringtoneName: "", volume: 80,
      mode: "cycle", cycleWork: 45, cycleRest: 10, cycleLongEvery: 4, cycleLongRest: 15,
      cycleAuto: true,
      schedule: [
        { start: "09:00", end: "12:00", type: "cycle" },
        { start: "12:00", end: "13:30", type: "break" },
        { start: "13:30", end: "18:30", type: "cycle" },
      ],
    }, lsLoad());
    applyState(demo);
  }
}

function commitCycle() {
  const clamp = (input, min, max, fallback) => {
    const n = parseInt(input.value, 10);
    const v = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    input.value = v;
    return v;
  };
  const work = clamp(el.cycleWork, 1, 99, lastCycle.work);
  const rest = clamp(el.cycleRest, 1, 99, lastCycle.rest);
  const longEvery = clamp(el.cycleLongEvery, 0, 99, lastCycle.longEvery);
  const longRest = clamp(el.cycleLongRest, 1, 99, lastCycle.longRest);
  const auto = el.cycleAutoChk.checked;
  lastCycle = { work, rest, longEvery, longRest, auto };
  if (inMyGo) {
    window.mygo.call("Timer.SaveCycle", work, rest, longEvery, longRest, auto)
      .catch((e) => console.error(e));
  } else {
    saveLocalPatch({
      cycleWork: work, cycleRest: rest, cycleLongEvery: longEvery,
      cycleLongRest: longRest, cycleAuto: auto,
    });
  }
}

init();
