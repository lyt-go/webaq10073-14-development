// 访问等待结算的本地持久化：轮次与结算凭据各自落盘。
// 结算凭据只追加、不回改，保证已下载的原文件不会在后续操作中静默变化。
import {
  completeRound,
  createRound,
  issueEarlySettlement,
  issueFullSettlement,
} from './desk-settlement.js';

const ROUNDS_KEY = 'bundle-audit-desk:visit-wait-rounds';
const SETTLEMENTS_KEY = 'bundle-audit-desk:visit-wait-settlements';

function readArray(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeArray(key, rows) {
  localStorage.setItem(key, JSON.stringify(rows));
}

export function loadRounds() {
  return readArray(ROUNDS_KEY);
}

export function loadSettlements() {
  return readArray(SETTLEMENTS_KEY);
}

function saveRounds(rounds) {
  writeArray(ROUNDS_KEY, rounds);
}

function appendSettlement(doc) {
  const settlements = loadSettlements();
  if (settlements.some(item => item.id === doc.id)) return;
  writeArray(SETTLEMENTS_KEY, [...settlements, doc]);
}

function findRound(rounds, roundId) {
  const round = rounds.find(item => item.id === roundId);
  if (!round) throw new Error('该等待轮次已不存在');
  return round;
}

// 提前交付：用当前等待记录快照建轮（或更新未实收窗口），出具 early 凭据。
export function deliverEarly(waits, options = {}) {
  const rounds = loadRounds();
  let round;
  if (options.roundId) {
    round = findRound(rounds, options.roundId);
    completeRound(round, waits);
  } else {
    round = createRound(waits, { measurementId: options.measurementId ?? null });
    rounds.push(round);
  }
  const doc = issueEarlySettlement(round);
  saveRounds(rounds);
  appendSettlement(doc);
  return { round, doc };
}

// 迟到窗口实收后补齐轮次；不存在可匹配轮次时按测量号查找。
export function settleComplete(roundId, waits) {
  const rounds = loadRounds();
  const round = findRound(rounds, roundId);
  completeRound(round, waits);
  saveRounds(rounds);
  return round;
}

// 全轮结算：区分新增等待、已被提前凭据占用的等待与未实收图片。
export function deliverFull(roundId) {
  const rounds = loadRounds();
  const round = findRound(rounds, roundId);
  const doc = issueFullSettlement(round);
  saveRounds(rounds);
  appendSettlement(doc);
  return { round, doc };
}

// 测量保存时把活动轮次与测量记录关联。
export function linkMeasurement(roundId, measurementId) {
  const rounds = loadRounds();
  const round = rounds.find(item => item.id === roundId);
  if (!round) return;
  round.measurementId = measurementId;
  saveRounds(rounds);
}

// 下载只序列化已出具的凭据本身，不重新访问任何历史图片或资源。
export function downloadSettlement(doc) {
  const link = document.createElement('a');
  const blob = new Blob([JSON.stringify(doc, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  link.href = URL.createObjectURL(blob);
  link.download = `visit-wait-${doc.kind}-${doc.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
