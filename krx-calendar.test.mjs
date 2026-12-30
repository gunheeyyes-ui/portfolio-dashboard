import test from "node:test";
import assert from "node:assert/strict";
import { closedReason, closeState, kstDateTime, marketDay, nextTradingDay, previousTradingDay, sessionHours, weekdayLabel } from "./server/alerts/krx-calendar.mjs";

function weekdayClosures(year) {
  const closed = [];
  for (let day = new Date(`${year}-01-01T00:00:00Z`); day.getUTCFullYear() === year; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    const reason = closedReason(date);
    if (reason && reason !== "주말") closed.push(date);
  }
  return closed;
}

test("the year-end of 2026 is closed on Christmas and on Dec 31 only", () => {
  assert.equal(closedReason("2026-12-24"), null);
  assert.equal(closedReason("2026-12-25"), "성탄절");
  assert.equal(closedReason("2026-12-30"), null);
  assert.equal(closedReason("2026-12-31"), "연말 휴장");
  assert.equal(closedReason("2026-12-26"), "주말");
});

test("2027 weekday closures match the published calendar plus the year-end closing day", () => {
  assert.deepEqual(weekdayClosures(2027), [
    "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-01", "2027-05-03", "2027-05-05", "2027-05-13",
    "2027-07-19", "2027-08-16", "2027-09-14", "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11",
    "2027-12-27", "2027-12-31"
  ]);
});

test("a year without a published list keeps only the certain dates", () => {
  assert.equal(closedReason("2028-03-01"), "삼일절");
  assert.equal(closedReason("2028-12-25"), "성탄절");
  assert.equal(closedReason("2028-12-29"), "연말 휴장", "Dec 31 2028 is a Sunday");
  assert.equal(closedReason("2028-12-28"), null);
  assert.equal(closedReason("2028-01-26"), null, "lunar holidays are left to the broker's answers");
});

test("previous trading day skips weekends, holidays and the year-end", () => {
  assert.equal(previousTradingDay("2026-12-24"), "2026-12-23");
  assert.equal(previousTradingDay("2026-12-28"), "2026-12-24");
  assert.equal(previousTradingDay("2027-01-04"), "2026-12-30");
  assert.equal(previousTradingDay("2027-02-10"), "2027-02-05");
  assert.equal(previousTradingDay("2027-09-17"), "2027-09-13");
});

test("KST conversion, weekday label and shifted sessions", () => {
  assert.deepEqual(kstDateTime("2026-12-23T15:05:00Z"), { date: "2026-12-24", time: "00:05" });
  assert.equal(kstDateTime("nonsense"), null);
  assert.equal(kstDateTime(undefined), null);
  assert.equal(weekdayLabel("2026-12-24"), "목");
  assert.deepEqual(sessionHours("2027-01-04"), { open: "10:00", close: "15:30" });
  assert.deepEqual(sessionHours("2027-01-05"), { open: "09:00", close: "15:30" });
});

test("the next trading day skips the year-end, and several can be counted", () => {
  assert.deepEqual([nextTradingDay("2026-12-30"), nextTradingDay("2026-12-30", 2), nextTradingDay("2027-01-08")], ["2027-01-04", "2027-01-05", "2027-01-11"]);
});

test("the broker's answer goes before the list, but opens no weekend", () => {
  const openDays = { "2026-12-31": false, "2027-01-29": false, "2027-01-30": true, "2027-03-01": true };
  assert.equal(closedReason("2027-01-29"), null);
  assert.equal(closedReason("2027-01-29", openDays), "임시 휴장");
  assert.equal(closedReason("2027-01-30", openDays), "주말");
  assert.equal(closedReason("2027-03-01", openDays), null, "a listed day that opens after all");
  assert.equal(closedReason("2026-12-31", openDays), "연말 휴장", "a listed day keeps its name");
  assert.equal(closedReason("2027-02-08", openDays), "설 연휴", "a day without an answer is looked up");
  assert.equal(previousTradingDay("2027-02-01", openDays), "2027-01-28");
  assert.deepEqual([nextTradingDay("2027-01-28", 1, openDays), nextTradingDay("2027-02-25", 2, openDays)], ["2027-02-01", "2027-03-01"]);
});

test("a day knows whether its session is still to come, running or over, and which one was the last", () => {
  const at = (time, openDays) => {
    const { closed, started, over, lastSession } = marketDay(new Date(`${time}:00+09:00`), openDays);
    return [closed, started, over, lastSession];
  };
  assert.deepEqual(at("2026-12-30T15:29"), [null, true, false, "2026-12-29"]);
  assert.deepEqual(at("2026-12-30T15:30"), [null, true, true, "2026-12-30"]);
  assert.deepEqual(at("2026-12-31T16:00"), ["연말 휴장", false, false, "2026-12-30"]);
  assert.deepEqual(at("2027-01-04T09:59"), [null, false, false, "2026-12-30"]);
  assert.deepEqual(at("2027-01-04T10:00"), [null, true, false, "2026-12-30"]);
  assert.deepEqual(at("2027-11-18T16:29"), [null, true, false, "2027-11-17"]);
  assert.deepEqual(at("2027-01-05T11:00", { "2027-01-05": false }), ["임시 휴장", false, false, "2027-01-04"]);
});

test("an index value is a close ten minutes after the closing time of its day", () => {
  const final = (value) => closeState(value).final;
  assert.deepEqual([final("2026-12-30T06:39:00Z"), final("2026-12-30T06:40:00Z"), final("2026-12-30T15:30:00Z")], [false, true, false]);
  assert.deepEqual([final("2027-11-18T06:50:00Z"), final("2027-11-18T07:40:00Z")], [false, true], "the exam day closes an hour later");
  assert.equal(closeState(null), null);
});
