"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Engine = require("../frontend/engine.js");

function at(year, month, day, hh, mm, ss = 0) {
  return new Date(year, month - 1, day, hh, mm, ss, 0).getTime();
}

test("cyclePhaseIn without long break alternates work and rest", () => {
  const cfg = { cycleWork: 45, cycleRest: 10, cycleLongEvery: 0, cycleLongRest: 15 };
  const p1 = Engine.cyclePhaseIn(0, cfg);
  assert.equal(p1.phase, "work");
  assert.equal(p1.kind, "work");
  assert.equal(p1.end, 45 * 60000);

  const p2 = Engine.cyclePhaseIn(45 * 60000, cfg);
  assert.equal(p2.phase, "rest");
  assert.equal(p2.kind, "rest");
  assert.equal(p2.end, 55 * 60000);

  const p3 = Engine.cyclePhaseIn(55 * 60000, cfg);
  assert.equal(p3.phase, "work");
  assert.equal(p3.end, 100 * 60000);
});

test("cyclePhaseIn with long break tracks rounds and longRest kind", () => {
  const cfg = { cycleWork: 25, cycleRest: 5, cycleLongEvery: 2, cycleLongRest: 15 };
  const r1Work = Engine.cyclePhaseIn(10 * 60000, cfg);
  assert.equal(r1Work.kind, "work");
  assert.equal(r1Work.round, 1);
  assert.equal(r1Work.totalRounds, 2);
  assert.equal(r1Work.end, 25 * 60000);

  const r1Rest = Engine.cyclePhaseIn(25 * 60000, cfg);
  assert.equal(r1Rest.kind, "rest");
  assert.equal(r1Rest.end, 30 * 60000);

  const r2Work = Engine.cyclePhaseIn(30 * 60000, cfg);
  assert.equal(r2Work.kind, "work");
  assert.equal(r2Work.round, 2);
  assert.equal(r2Work.end, 55 * 60000);

  const r2Long = Engine.cyclePhaseIn(55 * 60000, cfg);
  assert.equal(r2Long.phase, "rest");
  assert.equal(r2Long.kind, "longRest");
  assert.equal(r2Long.end, 70 * 60000);
});

test("scheduleAt resolves timetable slots, gaps, done, and is pure across dates", () => {
  const cfg = {
    cycleWork: 45,
    cycleRest: 10,
    cycleLongEvery: 0,
    cycleLongRest: 15,
    cycleOrigin: 0,
    schedule: [
      { start: "13:30", end: "18:00", type: "cycle" },
      { start: "09:00", end: "12:00", type: "cycle" },
      { start: "12:00", end: "13:30", type: "break" },
    ],
  };

  // Before first slot -> gap waiting until 09:00
  const s1 = Engine.scheduleAt(at(2026, 5, 1, 8, 30), cfg);
  assert.equal(s1.phase, "rest");
  assert.equal(s1.kind, "gap");
  assert.equal(s1.endTs, at(2026, 5, 1, 9, 0));

  // Inside morning cycle -> work ending at 09:45
  const s2 = Engine.scheduleAt(at(2026, 5, 1, 9, 20), cfg);
  assert.equal(s2.phase, "work");
  assert.equal(s2.endTs, at(2026, 5, 1, 9, 45));

  // Lunch break -> rest ending at 13:30
  const s3 = Engine.scheduleAt(at(2026, 5, 1, 12, 15), cfg);
  assert.equal(s3.phase, "rest");
  assert.equal(s3.endTs, at(2026, 5, 1, 13, 30));

  // After last slot -> done
  const s4 = Engine.scheduleAt(at(2026, 5, 1, 18, 0), cfg);
  assert.equal(s4.phase, "done");
  assert.equal(s4.endTs, 0);

  // Next day morning -> pure in timestamp t, resolves to May 2 09:00
  const s5 = Engine.scheduleAt(at(2026, 5, 2, 8, 50), cfg);
  assert.equal(s5.phase, "rest");
  assert.equal(s5.endTs, at(2026, 5, 2, 9, 0));
});

test("fmtTime marks >= 100 minutes as hours", () => {
  assert.deepEqual(Engine.fmtTime(90), { text: "01.30", isHours: false });
  assert.deepEqual(Engine.fmtTime(99 * 60 + 59), { text: "99.59", isHours: false });
  assert.deepEqual(Engine.fmtTime(100 * 60), { text: "1.40", isHours: true });
  assert.deepEqual(Engine.fmtTime(125 * 60), { text: "2.05", isHours: true });
});

test("analyzeSchedule flags invalid ranges and overlaps without mutating order", () => {
  const flags = Engine.analyzeSchedule([
    { start: "09:00", end: "18:00", type: "cycle" },
    { start: "12:00", end: "13:30", type: "break" }, // overlapped by 09:00-18:00
    { start: "15:00", end: "14:00", type: "cycle" }, // invalid
    { start: "18:00", end: "19:00", type: "cycle" }, // touches 18:00, not overlapping
  ]);
  assert.deepEqual(flags, [
    { invalid: false, overlap: false },
    { invalid: false, overlap: true },
    { invalid: true, overlap: false },
    { invalid: false, overlap: false },
  ]);
});
