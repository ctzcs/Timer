// 设置窗口：语言 + 计时模式/循环作息/课表 + 提示音/置顶/自启。
// 状态以 Go 为唯一事实源：任何一处改动后 Go 广播 state 事件，本页据此重渲染。
"use strict";

const inMyGo = typeof window.mygo !== "undefined" && !!window.mygo.call;

const el = {
  title: document.getElementById("t-settings"),
  language: document.getElementById("t-language"),
  sound: document.getElementById("t-sound"),
  anim: document.getElementById("t-anim"),
  onTop: document.getElementById("t-ontop"),
  autoStart: document.getElementById("t-autostart"),
  alarm: document.getElementById("t-alarm"),
  update: document.getElementById("t-update"),
  lang: document.getElementById("lang"),
  soundChk: document.getElementById("sound"),
  animChk: document.getElementById("anim"),
  onTopChk: document.getElementById("ontop"),
  autoStartChk: document.getElementById("autostart"),
  alarmSel: document.getElementById("alarm"),
  updBtn: document.getElementById("upd"),
  updStatus: document.getElementById("upd-status"),
  ver: document.querySelector(".ver"),
  navGeneral: document.getElementById("t-nav-general"),
  navTimetable: document.getElementById("t-nav-timetable"),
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

function applyTexts(d) {
  document.title = d.settings;
  document.documentElement.lang = currentLang;
  el.title.textContent = d.settings;
  el.language.textContent = d.language;
  el.sound.textContent = d.sound;
  el.anim.textContent = d.anim;
  el.onTop.textContent = d.onTop;
  el.autoStart.textContent = d.autoStart;
  el.alarm.textContent = d.alarm;
  el.update.textContent = d.update;
  // 循环作息
  el.modeLabel.textContent = d.modeLabel;
  el.navGeneral.textContent = d.navGeneral;
  el.navTimetable.textContent = d.navTimetable;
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
  // 模式选项文案随语言刷新（value 不变）
  for (const opt of el.modeSel.options) {
    if (opt.value === "countdown") opt.textContent = d.modeCountdown;
    else if (opt.value === "cycle") opt.textContent = d.modeCycle;
  }
  // 铃声时长选项文案随语言刷新（value 不变）
  for (const opt of el.alarmSel.options) {
    if (opt.value === "once") opt.textContent = d.alarmOnce;
    else if (opt.value === "10") opt.textContent = d.alarm10;
    else if (opt.value === "30") opt.textContent = d.alarm30;
    else if (opt.value === "loop") opt.textContent = d.alarmLoop;
  }
}

function applyState(s) {
  if (!s) return;
  currentLang = s.lang || "zh-CN";
  const d = window.TimerI18N.pick(currentLang);
  applyTexts(d);
  el.ver.textContent = "v" + (s.version || "0.2.4");

  lastCycle = {
    work: s.cycleWork > 0 ? s.cycleWork : 45,
    rest: s.cycleRest > 0 ? s.cycleRest : 10,
    longEvery: s.cycleLongEvery > 0 ? s.cycleLongEvery : 0,
    longRest: s.cycleLongRest > 0 ? s.cycleLongRest : 15,
    auto: s.cycleAuto !== false,
  };

  // 避免回显覆盖正在进行的交互
  if (document.activeElement !== el.lang) el.lang.value = currentLang;
  if (document.activeElement !== el.alarmSel) el.alarmSel.value = s.alarm || "loop";
  if (document.activeElement !== el.modeSel) el.modeSel.value = s.mode === "cycle" ? "cycle" : "countdown";
  if (document.activeElement !== el.cycleWork) el.cycleWork.value = lastCycle.work;
  if (document.activeElement !== el.cycleRest) el.cycleRest.value = lastCycle.rest;
  if (document.activeElement !== el.cycleLongRest) el.cycleLongRest.value = lastCycle.longRest;
  if (document.activeElement !== el.cycleLongEvery) el.cycleLongEvery.value = lastCycle.longEvery;
  el.cycleAutoChk.checked = lastCycle.auto;
  el.soundChk.checked = s.sound !== false;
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

// renderSchedule 按数据重建课表行。
function renderSchedule(rules) {
  el.schedList.textContent = "";
  for (const r of rules) el.schedList.appendChild(makeSchedRow(r));
  updateSchedHint();
  validateScheduleDOM();
}

// makeSchedRow 生成一行：[拖动手柄] [开始] – [结束] [类型] [删除]。任何改动立即整表保存。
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

// dragActive 标记有拖动正在进行：applyState 据此跳过课表重建，
// 避免上一次保存的广播恰好回来时把正在拖的行换掉。
let dragActive = false;

// makeDraggable 手柄拖动排序：按住手柄上下拖，越过相邻行中点即交换位置。
// 收尾有三层兜底——捕获正常时 pointerup 直接到达；捕获被静默释放时
// lostpointercapture 或 window 级 pointerup 兜住；窗口失焦时强制收尾。
// 缺了任何一层，行就会停在带 transform 的半途（表现为“卡住”）。
function makeDraggable(row, grip) {
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; // 只响应左键
    e.preventDefault();
    if (dragState) dragState.finish(false); // 上一次拖动异常残留时先收尾
    try { grip.setPointerCapture(e.pointerId); } catch { /* 合成事件无活动指针 */ }
    const step = row.offsetHeight + 5; // 行高 + 行距
    let startY = e.clientY;
    let dy = 0;
    let moved = false;
    let done = false;
    row.classList.add("dragging");
    dragActive = true;
    const move = (ev) => {
      dy = ev.clientY - startY;
      row.style.transform = `translateY(${dy}px)`;
      // 交换时必须移动相邻行、绝不能移动被拖行：行离开 DOM 的瞬间
      // 指针捕获会被隐式释放，拖动要么卡死（收不到 pointerup）、要么提前结束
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
      if (save && moved) commitSchedule(); // 顺序变了就整表保存
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    // 丢捕获时按键通常已松开，按正常收尾处理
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

// nextSlotDefaults 新增行的默认值：接着最后一行的结束时间开始（列表里始终追加
// 在末尾），类型与上一行交替（循环↔休息）；若最后一行已到 23:55 后，回退到合理时段确保合法。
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

// validateScheduleDOM 校验课表行（起止合法性与重叠），高亮问题行并刷新提示。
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

// commitSchedule 从 DOM 收集课表整表保存；存在临时非法行（如刚改了开始时间还没改结束时间）
// 时仅在界面标红提示而不落盘，避免后端 sanitizeSchedule 静默删掉正在编辑的行。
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

// switchPanel 切换左侧导航选中项与右侧显示的分区。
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
    if (updateState !== "checking") return; // 期间状态被外部改动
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
    // 更新已就绪，应用即将退出并自动重启
    setUpdStatus(d.downloading);
  }
}

// 浏览器调试降级用的本地状态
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
  el.alarmSel.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetAlarm", el.alarmSel.value).catch((e) => console.error(e))
      : saveLocalPatch({ alarm: el.alarmSel.value }));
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
  el.soundChk.addEventListener("change", () =>
    inMyGo
      ? window.mygo.call("Timer.SetSound", el.soundChk.checked).catch((e) => console.error(e))
      : saveLocalPatch({ sound: el.soundChk.checked }));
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

  if (inMyGo) {
    el.updBtn.addEventListener("click", () => onCheckUpdate().catch((e) => console.error(e)));
    if (typeof window.mygo.on === "function") {
      window.mygo.on("state", applyState);
    }
    applyState(await window.mygo.call("Timer.LoadSettings"));
  } else {
    // 浏览器调试：给一份带课表的样例，便于单独调样式和交互
    const demo = Object.assign({
      version: "0.2.4", lang: "zh-CN", sound: true, anim: true, alwaysOnTop: true, autoStart: false,
      alarm: "loop", mode: "cycle", cycleWork: 45, cycleRest: 10, cycleLongEvery: 4, cycleLongRest: 15,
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

// commitCycle 保存工作/休息/长休息参数与自动切换开关，空值或越界即时钳位并回写输入框。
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
