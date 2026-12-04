// 纯函数计时与课表引擎：供 timer.js、settings.js 及 Node 单元测试共用。
(function (root) {
  "use strict";

  const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

  function validHM(hm) {
    return typeof hm === "string" && HM_RE.test(hm);
  }

  function hmToMin(hm) {
    return parseInt(hm.slice(0, 2), 10) * 60 + parseInt(hm.slice(3, 5), 10);
  }

  // dayStartOf 返回时间戳 t 所在本地自然日 00:00:00.000 的时间戳。
  function dayStartOf(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  // sortRules 按开始时间升序返回课表副本（同开始时间保持原顺序）。
  function sortRules(rules) {
    return (Array.isArray(rules) ? rules : []).slice().sort((a, b) =>
      a.start < b.start ? -1 : a.start > b.start ? 1 : 0
    );
  }

  // cyclePhaseIn 计算循环段内「段起点起算 relMs 毫秒」所在的相位。
  // 启用长休息时按 N 轮一组循环：N 轮工作 + 前 N-1 轮短休息 + 最后 1 轮长休息。
  function cyclePhaseIn(relMs, cfg) {
    const w = Math.max(1, cfg.cycleWork || 45) * 60000;
    const r = Math.max(1, cfg.cycleRest || 10) * 60000;
    const n = cfg.cycleLongEvery > 0 ? cfg.cycleLongEvery : 0;
    if (!n) {
      const cyc = w + r;
      const pos = relMs % cyc;
      return {
        phase: pos < w ? "work" : "rest",
        kind: pos < w ? "work" : "rest",
        round: 0,
        totalRounds: 0,
        end: relMs - pos + (pos < w ? w : cyc),
      };
    }
    const l = Math.max(1, cfg.cycleLongRest || 15) * 60000;
    const roundMs = w + r;
    const block = n * roundMs - r + l;
    const pos = relMs % block;
    const lastWorkEnd = (n - 1) * roundMs + w;
    if (pos >= lastWorkEnd) {
      return {
        phase: "rest",
        kind: "longRest",
        round: n,
        totalRounds: n,
        end: relMs - pos + block,
      };
    }
    const i = Math.floor(pos / roundMs);
    const inRound = pos - i * roundMs;
    if (inRound < w) {
      return {
        phase: "work",
        kind: "work",
        round: i + 1,
        totalRounds: n,
        end: relMs - inRound + w,
      };
    }
    return {
      phase: "rest",
      kind: "rest",
      round: i + 1,
      totalRounds: n,
      end: relMs - inRound + roundMs,
    };
  }

  // scheduleAt 计算 t 时刻课表所在的相位：
  // { phase: "work"|"rest"|"done", kind: "work"|"rest"|"longRest"|"gap"|"done", round, totalRounds, endTs }。
  // 课表为空时退化为自由循环（从 cfg.cycleOrigin 起算）。
  function scheduleAt(t, cfg) {
    const rules = sortRules(cfg.schedule);
    if (!rules.length) {
      if (!cfg.cycleOrigin || t < cfg.cycleOrigin) return null;
      const x = cyclePhaseIn(t - cfg.cycleOrigin, cfg);
      return {
        phase: x.phase,
        kind: x.kind,
        round: x.round,
        totalRounds: x.totalRounds,
        endTs: cfg.cycleOrigin + x.end,
      };
    }
    const dayStart = dayStartOf(t);
    const rel = t - dayStart;
    let nextStart = null;
    for (const r of rules) {
      if (!validHM(r.start) || !validHM(r.end) || r.end <= r.start) continue;
      const s = hmToMin(r.start) * 60000;
      const e = hmToMin(r.end) * 60000;
      if (rel < s) {
        nextStart = s;
        break;
      }
      if (rel >= e) continue;
      if (r.type === "break") {
        return {
          phase: "rest",
          kind: "rest",
          round: 0,
          totalRounds: 0,
          endTs: dayStart + e,
          ruleStart: r.start,
          ruleEnd: r.end,
        };
      }
      const x = cyclePhaseIn(rel - s, cfg);
      return {
        phase: x.phase,
        kind: x.kind,
        round: x.round,
        totalRounds: x.totalRounds,
        endTs: dayStart + s + Math.min(x.end, e - s),
        ruleStart: r.start,
        ruleEnd: r.end,
      };
    }
    if (nextStart !== null) {
      return {
        phase: "rest",
        kind: "gap",
        round: 0,
        totalRounds: 0,
        endTs: dayStart + nextStart,
      };
    }
    return {
      phase: "done",
      kind: "done",
      round: 0,
      totalRounds: 0,
      endTs: 0,
    };
  }

  // fmtTime 格式化秒数：100 分钟以内显示 MM.SS，≥100 分钟切为 H.MM 并标记 isHours。
  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec >= 100 * 60) {
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      return { text: h + "." + String(m).padStart(2, "0"), isHours: true };
    }
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return { text: String(m).padStart(2, "0") + "." + String(s).padStart(2, "0"), isHours: false };
  }

  // analyzeSchedule 检查课表每一行的合法性与重叠情况，按原索引返回状态数组。
  function analyzeSchedule(rules) {
    const list = Array.isArray(rules) ? rules : [];
    const res = list.map(() => ({ invalid: false, overlap: false }));
    const valid = [];
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || !validHM(r.start) || !validHM(r.end) || r.end <= r.start) {
        res[i].invalid = true;
      } else {
        valid.push({ idx: i, start: r.start, end: r.end });
      }
    }
    valid.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.idx - b.idx));
    let maxEnd = "";
    for (const item of valid) {
      if (maxEnd && item.start < maxEnd) {
        res[item.idx].overlap = true;
      }
      if (!maxEnd || item.end > maxEnd) {
        maxEnd = item.end;
      }
    }
    return res;
  }

  const api = {
    validHM,
    hmToMin,
    dayStartOf,
    sortRules,
    cyclePhaseIn,
    scheduleAt,
    fmtTime,
    analyzeSchedule,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TimerEngine = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
