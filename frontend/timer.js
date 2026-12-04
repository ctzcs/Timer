// 计时逻辑：基于时间戳差值（不靠 tick 累加），并由 Go 侧截止唤醒兜底隐藏/遮挡场景。
// 两种模式：
//   countdown  单次倒计时（经典模式）
//   cycle      循环作息：有课表时按钟点锚定，无课表时退化为可冻结暂停的自由循环。
// 窗口操作（隐藏/唤回/唤醒）与偏好持久化走 mygo.call("Timer.xxx")；
// 语言等状态以 Go 为唯一事实源，通过 state 事件推送同步。
// 在普通浏览器里打开时自动降级到 localStorage，便于单独调试样式。
"use strict";

const SEGMENTS = 30; // 刻度条段数，与实体机一致
const BLINK_WARN_SEC = 10; // 最后 N 秒末段闪红

const Engine = window.TimerEngine;
const AudioPlayer = window.TimerAudio;

const stage = document.getElementById("stage");
const bar = document.getElementById("bar");
const lcd = document.getElementById("lcd");
const digitsEl = document.getElementById("digits");
const controls = document.getElementById("controls");
const minsInput = document.getElementById("mins");
const durPresets = document.getElementById("durPresets");
const unitEl = document.getElementById("unit");
const durWrap = document.getElementById("durWrap");
const device = document.getElementById("device");
const phaseEl = document.getElementById("phase");
const hmTagEl = document.getElementById("hmTag");

// 段元素
const segs = [];
for (let i = 0; i < SEGMENTS; i++) {
  const s = document.createElement("div");
  s.className = "seg";
  bar.appendChild(s);
  segs.push(s);
}

// ---- 状态 ----

let initialized = false;
let totalSec = 30 * 60;   // 设定时长（循环模式=当前相位的全长）
let remainSec = totalSec; // 剩余秒（暂停/未开始时等于当前值）
let endTs = 0;            // 运行中的结束时间戳（ms）
let running = false;
let finished = false;
let mode = "countdown";   // countdown / cycle
let phase = "idle";       // 循环模式当前相位：idle / work / rest / done
let phaseKind = "idle";   // idle / work / rest / longRest / gap / done
let phaseRound = 0;       // 启用长休息时的当前工作轮次
let phaseTotalRounds = 0; // 长休息间隔轮数
let doneDay = 0;          // 进入 done 态对应的自然日 0 点，用于跨午夜自动复位
let cycleWork = 45;       // 循环段内工作时长（分）
let cycleRest = 10;       // 循环段内休息时长（分）
let cycleLongEvery = 0;   // 每工作 N 轮长休息，0=不启用
let cycleLongRest = 15;   // 长休息时长（分）
let cycleAuto = true;     // 相位结束自动进入下一段
let schedule = [];        // 每日课表 [{start,end,type}]（已按开始时间排序）
let cycleOrigin = 0;      // 空课表自由循环的起点（ms）
let pausedAt = 0;         // 暂停时间戳（用于无课表自由循环冻结暂停）
let soundOn = true;
let lang = "zh-CN";
let alarmSetting = "loop"; // once / 10 / 30 / loop
let ringtone = "chime";    // chime / bell / soft / digital / custom
let ringtoneUrl = "";      // 自定义音频 URL
let volume = 80;           // 1-100
let theme = "light";       // light / dark / system
let opacity = 100;         // 40-100
let scale = 100;           // 80 / 100 / 115
let notifyOn = true;       // 到点桌面通知
let animOn = true;         // 动态效果开关
let lastWakeupTs = -1;     // 避免重复下发相同的唤醒时间戳
let lastTrayTip = null;    // 避免每秒重复调用 IPC
let currentRuleRange = ""; // 当前课表时段起止（用于 hover tooltip）
const systemDarkMQ = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

// ---- MyGo IPC（带浏览器降级） ----

const inMyGo = typeof window.mygo !== "undefined" && !!window.mygo.call;

function lsDefaults() {
  return {
    minutes: 30, sound: true, alwaysOnTop: true, autoStart: false, lang: "zh-CN",
    alarm: "loop", ringtone: "chime", ringtoneUrl: "", volume: 80,
    theme: "light", opacity: 100, scale: 100, notify: true, anim: true,
    mode: "countdown", cycleWork: 45, cycleRest: 10, cycleLongEvery: 0, cycleLongRest: 15,
    cycleAuto: true, schedule: [],
  };
}

function lsLoad() {
  try { return JSON.parse(localStorage.getItem("timer-state")) || lsDefaults(); }
  catch { return lsDefaults(); }
}

async function ipc(method, ...args) {
  if (inMyGo) {
    try { return await window.mygo.call("Timer." + method, ...args); }
    catch (e) { console.error("ipc failed:", method, e); }
    return;
  }
  // 浏览器调试降级
  if (method === "LoadSettings") return lsLoad();
  const s = lsLoad();
  if (method === "SaveMinutes") s.minutes = args[0];
  else if (method === "SetMode") { s.mode = args[0]; localStorage.setItem("timer-state", JSON.stringify(s)); applyState(s); return; }
  else if (method === "SaveCycle") { s.cycleWork = args[0]; s.cycleRest = args[1]; s.cycleLongEvery = args[2]; s.cycleLongRest = args[3]; s.cycleAuto = args[4]; }
  else if (method === "SaveSchedule") s.schedule = args[0];
  else return;
  localStorage.setItem("timer-state", JSON.stringify(s));
}

// syncWakeup 把当前截止时间戳同步给 Go 侧唤醒器（0 表示取消）。
function syncWakeup() {
  const target = running && endTs > 0 ? Math.ceil(endTs) : 0;
  if (target === lastWakeupTs) return;
  lastWakeupTs = target;
  if (inMyGo) ipc("ScheduleWakeup", target);
}

// ---- 课表辅助 ----

function cycleCfg() {
  return { schedule, cycleOrigin, cycleWork, cycleRest, cycleLongEvery, cycleLongRest };
}

function scheduleAt(t) {
  return Engine.scheduleAt(t, cycleCfg());
}

// joinPhase 从 now 起加入某相位：全长按「到相位终点」计，段条从满格开始消耗。
function joinPhase(slot, now) {
  phase = slot.phase;
  phaseKind = slot.kind || slot.phase;
  phaseRound = slot.round || 0;
  phaseTotalRounds = slot.totalRounds || 0;
  currentRuleRange = slot.ruleStart && slot.ruleEnd ? `${slot.ruleStart}–${slot.ruleEnd}` : "";
  doneDay = 0;
  pausedAt = 0;
  endTs = slot.endTs;
  totalSec = Math.max(1, (slot.endTs - now) / 1000);
  remainSec = totalSec;
}

function applyTheme(t) {
  theme = t === "dark" || t === "system" ? t : "light";
  const resolved = theme === "system" && systemDarkMQ && systemDarkMQ.matches ? "dark" : (theme === "dark" ? "dark" : "light");
  document.documentElement.dataset.theme = resolved;
}

if (systemDarkMQ && typeof systemDarkMQ.addEventListener === "function") {
  systemDarkMQ.addEventListener("change", () => {
    if (theme === "system") applyTheme("system");
  });
}

// ---- 文案与状态应用 ----

function applyTexts() {
  const d = window.TimerI18N.pick(lang);
  bar.title = mode === "cycle" ? d.barTipCycle : d.barTip;
  lcd.title = d.lcdTip;
  durWrap.title = d.durTip;
  minsInput.title = d.durTip;
  unitEl.textContent = d.unit;
  for (const [act, key] of [["m5", "actM5"], ["m1", "actM1"], ["toggle", "actToggle"],
    ["p1", "actP1"], ["p5", "actP5"], ["reset", "actReset"], ["settings", "actSettings"],
    ["hide", "actHide"], ["skip", "actSkip"], ["mode", "actMode"]]) {
    const btn = controls.querySelector(`[data-act="${act}"]`);
    if (btn) btn.title = d[key];
  }
}

// updateControlsMode 按模式切换控制条布局：循环模式隐藏时长/±，显示跳过。
function updateControlsMode() {
  controls.classList.toggle("cycle", mode === "cycle");
  const modeBtn = controls.querySelector('[data-act="mode"]');
  if (modeBtn) modeBtn.textContent = mode === "countdown" ? "∞" : "1×";
}

function sameSchedule(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].start !== b[i].start || a[i].end !== b[i].end || a[i].type !== b[i].type) return false;
  }
  return true;
}

function applyState(s) {
  if (!s) return;
  const firstInit = !initialized;
  initialized = true;

  soundOn = s.sound !== false;
  if (!soundOn) stopAlarm(); // 提示音被关掉时立即静音
  if (s.alarm) alarmSetting = s.alarm;
  if (s.ringtone) ringtone = s.ringtone;
  ringtoneUrl = s.ringtoneUrl || "";
  if (Number.isFinite(Number(s.volume)) && Number(s.volume) >= 1) {
    volume = Math.min(100, Math.max(1, Math.round(Number(s.volume))));
  }
  animOn = s.anim !== false;
  if (!animOn) stopDeviceAnim();
  notifyOn = s.notify !== false;
  applyTheme(s.theme || "light");
  opacity = Number.isFinite(Number(s.opacity)) ? Math.min(100, Math.max(40, Math.round(Number(s.opacity)))) : 100;
  device.style.setProperty("--idle-opacity", (opacity / 100).toFixed(2));
  scale = s.scale === 80 || s.scale === 115 ? s.scale : 100;
  if (stage) stage.style.setProperty("--scale", (scale / 100).toFixed(2));

  const newMode = s.mode === "cycle" ? "cycle" : "countdown";
  const newWork = s.cycleWork > 0 ? s.cycleWork : cycleWork;
  const newRest = s.cycleRest > 0 ? s.cycleRest : cycleRest;
  const newLongEvery = s.cycleLongEvery > 0 ? s.cycleLongEvery : 0;
  const newLongRest = s.cycleLongRest > 0 ? s.cycleLongRest : cycleLongRest;
  const newSchedule = Engine.sortRules(Array.isArray(s.schedule) ? s.schedule : []);
  const cycleChanged = newWork !== cycleWork || newRest !== cycleRest ||
    newLongEvery !== cycleLongEvery || newLongRest !== cycleLongRest ||
    !sameSchedule(newSchedule, schedule);

  cycleWork = newWork;
  cycleRest = newRest;
  cycleLongEvery = newLongEvery;
  cycleLongRest = newLongRest;
  cycleAuto = s.cycleAuto !== false;
  schedule = newSchedule;

  const mins = s.minutes ? Math.min(99, Math.max(1, s.minutes)) : 30;

  if (firstInit || newMode !== mode) {
    mode = newMode;
    running = false;
    finished = false;
    phase = "idle";
    phaseKind = "idle";
    phaseRound = 0;
    phaseTotalRounds = 0;
    currentRuleRange = "";
    doneDay = 0;
    endTs = 0;
    cycleOrigin = 0;
    pausedAt = 0;
    stopAlarm();
    stopDeviceAnim();
    if (mode === "countdown") {
      totalSec = remainSec = mins * 60;
    } else {
      totalSec = remainSec = 0;
    }
    minsInput.value = mins;
    minsInput.readOnly = false;
    syncWakeup();
  } else {
    // 同模式下同步自定义时长（输入框未在编辑时回写）
    if (mode === "countdown" && document.activeElement !== minsInput && s.minutes) {
      minsInput.value = mins;
      if (!running && !finished) {
        const wasIdle = remainSec === totalSec;
        totalSec = mins * 60;
        if (wasIdle || remainSec > totalSec) remainSec = totalSec;
      }
    }
    // 运行中修改了循环时长或课表：立即按新配置对齐当前相位
    if (mode === "cycle" && running && cycleChanged) {
      const now = Date.now();
      if (!schedule.length && !cycleOrigin) cycleOrigin = now;
      const slot = scheduleAt(now);
      if (!slot || slot.phase === "done") {
        dayComplete();
      } else {
        joinPhase(slot, now);
        syncWakeup();
      }
    }
  }

  if (s.lang) lang = s.lang;
  applyTexts();
  updateControlsMode();
  render();
}

// ---- 渲染 ----

function render() {
  const formatted = Engine.fmtTime(remainSec);
  digitsEl.textContent = formatted.text;
  const d = window.TimerI18N.pick(lang);
  if (hmTagEl) hmTagEl.textContent = formatted.isHours ? d.hoursTag : "";

  const ratio = totalSec > 0 ? remainSec / totalSec : 0;
  const lit = remainSec <= 0 ? 0 : Math.max(1, Math.ceil(ratio * SEGMENTS));
  const blinkLast = running && remainSec <= BLINK_WARN_SEC;

  for (let i = 0; i < SEGMENTS; i++) {
    const on = i < lit;
    segs[i].classList.toggle("on", on);
    segs[i].classList.toggle("warn", on && blinkLast && i === lit - 1);
  }
  bar.classList.toggle("rest", mode === "cycle" && phase === "rest" && phaseKind !== "longRest");
  bar.classList.toggle("long-rest", mode === "cycle" && phase === "rest" && phaseKind === "longRest");

  lcd.classList.toggle("running", running);
  lcd.classList.toggle("paused", !running && !finished && remainSec < totalSec);
  lcd.classList.toggle("finished", finished);
  device.classList.toggle("ringing", finished);
  controls.classList.toggle("running", running);

  // 相位徽标：循环模式显示 工作（含轮次）/ 休息 / 长休息 / 今日完成
  let badge = "";
  if (mode === "cycle") {
    if (finished && phase === "done") {
      badge = d.phaseDone;
    } else if (phase !== "idle" && (running || finished || (remainSec > 0 && remainSec < totalSec))) {
      if (phase === "work") {
        badge = phaseTotalRounds > 0 ? `${d.phaseWork} ${phaseRound}/${phaseTotalRounds}` : d.phaseWork;
      } else if (phaseKind === "longRest") {
        badge = d.phaseLongRest;
      } else {
        badge = d.phaseRest;
      }
    }
  }
  phaseEl.textContent = badge;
  lcd.classList.toggle("phased", !!badge);

  // 循环模式活跃时，在 hover tooltip 里补充当前时段与切点钟点
  if (mode === "cycle" && badge && endTs > 0 && phase !== "done") {
    const dt = new Date(endTs);
    const endHM = String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0");
    const parts = [badge];
    if (currentRuleRange) parts.push(currentRuleRange);
    parts.push(`${d.tipUntil} ${endHM}`);
    bar.title = parts.join(" · ");
  } else {
    bar.title = mode === "cycle" ? d.barTipCycle : d.barTip;
  }

  syncTrayTip(formatted.text, badge);
}

function syncTrayTip(timeText, badge) {
  if (!inMyGo) return;
  const tip = running ? (badge ? `${badge} ${timeText}` : timeText) : "";
  if (tip === lastTrayTip) return;
  lastTrayTip = tip;
  ipc("UpdateTrayTip", tip);
}

function sendNotify(kind) {
  if (!notifyOn || !inMyGo) return;
  const d = window.TimerI18N.pick(lang);
  let body = d.notifyDoneTitle;
  if (kind === "workEnd") body = d.notifyWorkEnd;
  else if (kind === "restEnd") body = d.notifyRestEnd;
  else if (kind === "dayDone") body = d.notifyDayDone;
  ipc("Notify", "", body);
}

// ---- 到点铃音与动态效果 ----

let animCleanupTimer = null;

// playDeviceAnim 播放机身动画（"start"=钟摆轻晃，"finish"=铃声抖动）；
// 关闭动态效果时静默跳过。
function playDeviceAnim(name) {
  if (!animOn) return;
  stopDeviceAnim();
  void device.offsetWidth; // 强制重排，让同一动画可连续触发
  device.classList.add("anim-" + name);
  // 兜底清理（正常由 animationend 移除动画类）
  animCleanupTimer = setTimeout(stopDeviceAnim, 900);
}

function stopDeviceAnim() {
  device.classList.remove("anim-start", "anim-finish");
  if (animCleanupTimer) {
    clearTimeout(animCleanupTimer);
    animCleanupTimer = null;
  }
}

device.addEventListener("animationend", stopDeviceAnim);

function playTransitionChime() {
  if (!soundOn) return;
  AudioPlayer.playOnce({ ringtone, ringtoneUrl, volume, maxMs: 8000 });
}

// startAlarm 按设置循环播放铃音：once=一遍；10/30=限定秒数；loop=直到点击停止。
// 若此时窗口隐藏在托盘，无焦点唤回前台以便用户看到并停止响铃。
function startAlarm() {
  if (document.hidden && inMyGo) ipc("Reveal");
  if (!soundOn) return;
  AudioPlayer.startAlarm({
    ringtone,
    ringtoneUrl,
    volume,
    alarmSetting,
    onRound: () => {
      if (finished) playDeviceAnim("finish");
    },
  });
}

function stopAlarm() {
  AudioPlayer.stop();
}

// ---- 计时循环 ----

function checkDue() {
  // 跨午夜自动清除昨天的“今日完成”停滞态
  if (mode === "cycle" && phase === "done" && doneDay && Engine.dayStartOf(Date.now()) !== doneDay) {
    reset();
    return;
  }
  if (!running) return;
  remainSec = (endTs - Date.now()) / 1000;
  if (remainSec <= 0) {
    remainSec = 0;
    if (mode === "cycle") {
      cyclePhaseEnd();
    } else {
      running = false;
      finished = true;
      syncWakeup();
      playDeviceAnim("finish"); // 到点：铃声式抖动
      startAlarm();
      sendNotify("done");
    }
  }
  render();
}

function tick() {
  checkDue();
  requestAnimationFrame(tick);
}

// ---- 循环作息 ----

// cyclePhaseEnd 一个相位走完：按课表进下一段（自动），或响铃等待确认（手动）。
function cyclePhaseEnd() {
  const prevPhase = phase;
  const now = Date.now();
  const slot = scheduleAt(now);
  if (!slot || slot.phase === "done" || slot.endTs <= now) {
    dayComplete();
    return;
  }
  const notifyKind = prevPhase === "work" ? "workEnd" : "restEnd";
  if (cycleAuto) {
    // 上下课铃：单响一声随即自动进入下一段。
    // 不走铃声循环设置——下一段已经开始，持续响铃会盖过它。
    playDeviceAnim("finish");
    playTransitionChime();
    sendNotify(notifyKind);
    joinPhase(slot, now);
    syncWakeup();
  } else {
    running = false;
    finished = true; // 等待点击确认；点击后进入课表的当前相位
    syncWakeup();
    playDeviceAnim("finish");
    startAlarm();
    sendNotify(notifyKind);
  }
}

function dayComplete() {
  running = false;
  finished = true;
  phase = "done";
  phaseKind = "done";
  phaseRound = 0;
  phaseTotalRounds = 0;
  currentRuleRange = "";
  doneDay = Engine.dayStartOf(Date.now());
  remainSec = 0; // 收工显示干净的 00.00（跳过触发时残留上一步余数）
  syncWakeup();
  playDeviceAnim("finish");
  startAlarm(); // 今日收工按铃声设置响
  sendNotify("dayDone");
  render();
}

// advanceToSchedule 手动确认（或跳过等待态）后进入课表当前相位。
function advanceToSchedule() {
  stopAlarm();
  const now = Date.now();
  const slot = scheduleAt(now);
  finished = false;
  if (!slot || slot.phase === "done") {
    dayComplete();
    return;
  }
  joinPhase(slot, now);
  running = true;
  syncWakeup();
  playDeviceAnim("start");
  render();
}

// cycleStart 开始/恢复循环：
// - 无课表自由循环：暂停期间冻结剩余时间（顺延 cycleOrigin 与 endTs）；
// - 有课表钟点锚定：暂停期间课表照走，相位未过期则继续，已过期则按当下重对齐。
function cycleStart() {
  const now = Date.now();
  if (!schedule.length) {
    if (phase === "idle" || phase === "done") {
      cycleOrigin = now;
      pausedAt = 0;
    } else if (pausedAt > 0 && remainSec > 0) {
      cycleOrigin += now - pausedAt;
      endTs = now + remainSec * 1000;
      pausedAt = 0;
      running = true;
      syncWakeup();
      playDeviceAnim("start");
      return;
    }
  } else if (endTs > now) {
    remainSec = Math.max(0, (endTs - now) / 1000);
    pausedAt = 0;
    running = true;
    syncWakeup();
    playDeviceAnim("start");
    return;
  }
  const slot = scheduleAt(now);
  if (!slot) return;
  if (slot.phase === "done") {
    dayComplete(); // 已过今日全部时段还按开始 → 今日完成
    return;
  }
  joinPhase(slot, now);
  running = true;
  syncWakeup();
  playDeviceAnim("start");
}

// skipPhase 跳过当前相位：
// - 有课表时按原计划钟点跳到下一段（暂停态也以原 endTs 为界，避免多跳）；
// - 无课表自由循环时将起点前移至当前相位终点，立即以满时长开始下一段。
function skipPhase() {
  if (mode !== "cycle") return;
  if (finished) {
    if (phase === "done") reset();
    else advanceToSchedule();
    return;
  }
  if (phase === "idle") return; // 未开始，无事可跳
  stopAlarm();
  const now = Date.now();

  if (!schedule.length) {
    if (!running && pausedAt > 0) {
      cycleOrigin += now - pausedAt;
      endTs = now + remainSec * 1000;
      pausedAt = 0;
    }
    if (endTs > now) {
      cycleOrigin -= endTs - now;
    }
    const slot = scheduleAt(now);
    finished = false;
    if (!slot || slot.phase === "done") {
      dayComplete();
      return;
    }
    joinPhase(slot, now);
    running = true;
    syncWakeup();
    playDeviceAnim("start");
    render();
    return;
  }

  let t = Math.max(endTs, now + 1);
  let slot = scheduleAt(t);
  // 暂停越过若干时段时逐段快进，直到找到一个终点还没过去的相位
  for (let i = 0; slot && slot.phase !== "done" && slot.endTs <= now && i < 500; i++) {
    t = slot.endTs + 1;
    slot = scheduleAt(t);
  }
  finished = false;
  if (!slot || slot.phase === "done") {
    dayComplete();
    return;
  }
  joinPhase(slot, now);
  running = true;
  syncWakeup();
  playDeviceAnim("start");
  render();
}

// ---- 操作 ----

function setMinutes(min) {
  min = Math.min(99, Math.max(1, Math.round(min)));
  totalSec = min * 60;
  remainSec = totalSec;
  running = false;
  finished = false;
  stopAlarm();
  syncWakeup();
  if (document.activeElement !== minsInput) minsInput.value = min;
  ipc("SaveMinutes", min);
  render();
}

function nudge(delta) {
  if (running || mode === "cycle") return; // 运行中不改时长（与实体机一致）；循环模式无时长概念
  setMinutes(Math.round(totalSec / 60) + delta);
}

let cancelMinsEdit = false;

function commitMinutes() {
  if (cancelMinsEdit) {
    cancelMinsEdit = false;
    minsInput.value = Math.round(totalSec / 60);
    return;
  }
  const v = parseInt(minsInput.value, 10);
  if (Number.isFinite(v)) setMinutes(v);
  else minsInput.value = Math.round(totalSec / 60);
}

function toggleRun() {
  AudioPlayer.ensureContext();
  if (mode === "cycle") {
    if (finished) {
      if (phase === "done") reset();
      else advanceToSchedule(); // 手动确认进入下一段
    } else if (running) {
      remainSec = Math.max(0, (endTs - Date.now()) / 1000);
      running = false;
      pausedAt = Date.now();
      syncWakeup();
      render();
    } else {
      cycleStart();
      render();
    }
    return;
  }
  if (finished) { reset(); return; }
  if (running) {
    remainSec = Math.max(0, (endTs - Date.now()) / 1000);
    running = false;
    syncWakeup();
  } else {
    if (remainSec <= 0) remainSec = totalSec;
    endTs = Date.now() + remainSec * 1000;
    running = true;
    syncWakeup();
    playDeviceAnim("start"); // 开始计时：钟摆式轻晃
  }
  minsInput.readOnly = running; // 运行中锁定时长
  render();
}

function reset() {
  stopAlarm(); // 到点循环响时，点击/空格/R 停铃
  stopDeviceAnim();
  if (mode === "cycle") {
    running = false;
    finished = false;
    phase = "idle";
    phaseKind = "idle";
    phaseRound = 0;
    phaseTotalRounds = 0;
    currentRuleRange = "";
    doneDay = 0;
    totalSec = remainSec = 0;
    endTs = cycleOrigin = pausedAt = 0;
    syncWakeup();
    render();
    return;
  }
  remainSec = totalSec;
  running = false;
  finished = false;
  endTs = 0;
  minsInput.readOnly = false;
  syncWakeup();
  render();
}

// ---- 事件 ----

bar.addEventListener("click", toggleRun);
lcd.addEventListener("click", (e) => {
  if (e.detail > 1) return; // 双击的第二下不重复触发开始/暂停
  toggleRun();
});
lcd.addEventListener("dblclick", reset);

// 滚轮调分钟：累积 delta，每滚过一格（120）调 1 分钟，避免高分辨率滚轮一次跳多格
let wheelAcc = 0;
bar.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (running || mode === "cycle") return;
  wheelAcc += -e.deltaY;
  if (Math.abs(wheelAcc) >= 120) {
    nudge(wheelAcc > 0 ? 1 : -1);
    wheelAcc = 0;
  }
}, { passive: false });

// 自定义时长输入：Enter 确认，Esc 撤销并恢复原值
minsInput.addEventListener("focus", () => {
  cancelMinsEdit = false;
  minsInput.select();
});
minsInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    commitMinutes();
    minsInput.blur();
  } else if (e.key === "Escape") {
    e.preventDefault();
    cancelMinsEdit = true;
    minsInput.value = Math.round(totalSec / 60);
    minsInput.blur();
  }
  e.stopPropagation(); // 输入时不触发全局快捷键
});
minsInput.addEventListener("blur", commitMinutes);

if (durPresets) {
  durPresets.addEventListener("mousedown", (e) => {
    const btn = e.target.closest("[data-min]");
    if (!btn || running || mode === "cycle") return;
    e.preventDefault();
    cancelMinsEdit = false;
    setMinutes(parseInt(btn.dataset.min, 10));
    minsInput.blur();
  });
}

controls.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  switch (btn.dataset.act) {
    case "m5": nudge(-5); break;
    case "m1": nudge(-1); break;
    case "p1": nudge(1); break;
    case "p5": nudge(5); break;
    case "toggle": toggleRun(); break;
    case "reset": reset(); break;
    case "settings": ipc("OpenSettings"); break;
    case "hide": stopAlarm(); ipc("HideToTray"); break;
    case "mode": ipc("SetMode", mode === "countdown" ? "cycle" : "countdown"); break;
    case "skip": skipPhase(); break;
  }
});

window.addEventListener("keydown", (e) => {
  if (e.target === minsInput) return; // 输入框里不抢按键
  switch (e.key) {
    case " ": e.preventDefault(); toggleRun(); break;
    case "r": case "R": reset(); break;
    case "s": case "S": skipPhase(); break;
    case "ArrowUp": e.preventDefault(); nudge(e.shiftKey ? 5 : 1); break;
    case "ArrowDown": e.preventDefault(); nudge(e.shiftKey ? -5 : -1); break;
    case "Escape": stopAlarm(); ipc("HideToTray"); break;
  }
});

// Go 侧事件：状态同步 + 后台/遮挡到期唤醒
if (inMyGo && typeof window.mygo.on === "function") {
  window.mygo.on("state", applyState);
  window.mygo.on("due", checkDue);
}

// 窗口恢复可见时立刻对齐，避免依赖下一帧
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkDue();
});

// 普通浏览器降级兜底：无 Go 唤醒器时每秒检一次截止
if (!inMyGo) {
  setInterval(checkDue, 1000);
}

// 调试：URL 带 #controls（或运行中切到该 hash）时常显控制条，配合 --shot 截图核对顶栏
function applyDebugControls() {
  document.getElementById("device").classList.toggle("always", location.hash.includes("controls"));
}
applyDebugControls();
window.addEventListener("hashchange", applyDebugControls);

// ---- 启动 ----

(async function init() {
  const s = await ipc("LoadSettings");
  applyState(s || lsDefaults());
  requestAnimationFrame(tick);
})();
