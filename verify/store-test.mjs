// 持久化层复验：用极简 localStorage / DOM 垫片走真实 store 流程。
// 与业务代码隔离，运行：node 本文件。
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = {
  getItem: key => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: key => memory.delete(key),
};
let downloads = [];
globalThis.document = {
  createElement: tag => {
    if (tag === 'a') {
      return {
        click() { downloads.push(this.download); },
        set href(_) {},
        get href() { return ''; },
        download: '',
      };
    }
    return {};
  },
};
globalThis.Blob = class Blob { constructor(parts) { this.parts = parts; } };
globalThis.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };

const {
  deliverEarly,
  deliverFull,
  settleComplete,
  downloadSettlement,
  loadRounds,
  loadSettlements,
  linkMeasurement,
} = await import('/workspace/frontend/desk-settlement-store.js');

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`✓ ${name}`); };

const north = {
  section: '北坡', path: '/assets/north-x.png', requestedAtMs: 1000,
  observedAtMs: null, elapsedMs: null, transferBytes: null, state: 'pending',
};
const ridge = {
  section: '山脊', path: '/assets/ridge-x.png', requestedAtMs: 1120,
  observedAtMs: 1620, elapsedMs: 500, transferBytes: 15125, state: 'complete',
};

check('提前交付：建轮、出凭据并落盘，凭据只含山脊且北坡未预记', () => {
  const { round, doc } = deliverEarly([north, ridge]);
  assert.equal(doc.kind, 'early');
  assert.deepEqual(doc.covered.map(w => w.section), ['山脊']);
  assert.deepEqual(doc.pending.map(w => w.section), ['北坡']);
  assert.equal(doc.pending[0].elapsedMs, undefined);
  assert.equal(loadRounds().length, 1);
  assert.equal(loadSettlements().length, 1);
});

check('同一轮再次提前交付在没有新完成窗口时被拒绝', () => {
  const roundId = loadRounds()[0].id;
  assert.throws(() => deliverEarly([north, ridge], { roundId }), /不重复结算/);
});

check('北坡迟到实收后补全，轮次完结且山脊占用归属不变', () => {
  const roundId = loadRounds()[0].id;
  const arrived = { ...north, state: 'complete', observedAtMs: 2300, elapsedMs: 1300, transferBytes: 12740 };
  const round = settleComplete(roundId, [arrived]);
  assert.equal(round.status, 'finalized');
  const northWindow = round.windows.find(w => w.section === '北坡');
  assert.equal(northWindow.elapsedMs, 1300);
  const ridgeOwner = round.windowSettlements[`山脊|/assets/ridge-x.png|1120`];
  assert.ok(ridgeOwner);
  assert.equal(round.windowSettlements[`北坡|/assets/north-x.png|1000`], undefined);
});

check('全轮结算：北坡进 covered、山脊进 alreadySettled，无 unseen', () => {
  const roundId = loadRounds()[0].id;
  const { doc } = deliverFull(roundId);
  assert.equal(doc.kind, 'full');
  assert.deepEqual(doc.covered.map(w => w.section), ['北坡']);
  assert.deepEqual(doc.alreadySettled.map(w => w.section), ['山脊']);
  assert.equal(doc.alreadySettled[0].settlementId, loadSettlements()[0].id);
  assert.deepEqual(doc.unseen, []);
});

check('已下载的原提前凭据内容不被后续全轮静默改写', () => {
  const early = loadSettlements().find(d => d.kind === 'early');
  assert.equal(early.covered.length, 1);
  assert.equal(early.pending.length, 1);
  const before = JSON.stringify(early);
  deliverFull(loadRounds()[0].id); // 重复出全轮不应改动旧凭据
  assert.equal(JSON.stringify(loadSettlements().find(d => d.id === early.id)), before);
});

check('下载只序列化凭据本身，不触发历史图片访问', () => {
  downloads = [];
  const doc = loadSettlements()[0];
  downloadSettlement(doc);
  assert.equal(downloads.length, 1);
  assert.match(downloads[0], /^visit-wait-early-/);
});

check('串行独立时段：新建第二轮，与第一轮互不占用', () => {
  const solo = {
    section: '北坡', path: '/assets/north-x.png', requestedAtMs: 9000,
    observedAtMs: 9300, elapsedMs: 300, transferBytes: 1, state: 'complete',
  };
  const { round, doc } = deliverEarly([solo]);
  assert.equal(loadRounds().length, 2);
  assert.deepEqual(doc.covered.map(w => w.requestedAtMs), [9000]);
  const full = deliverFull(round.id).doc;
  // 第二轮的已占用只指向它自己的凭据。
  assert.equal(full.alreadySettled[0].settlementId, doc.id);
  assert.ok(!JSON.stringify(full).includes(loadRounds()[0].id));
});

check('测量关联写入轮次，不影响已出具凭据', () => {
  const roundId = loadRounds()[0].id;
  linkMeasurement(roundId, 'measure-xyz');
  assert.equal(loadRounds()[0].measurementId, 'measure-xyz');
  const early = loadSettlements().find(d => d.kind === 'early');
  assert.equal(early.measurementId, null); // 出具时尚未保存测量，凭据保持原样
});

check('未实收图片的全轮结算进入 unseen，且不产生字节/耗时', () => {
  const waiting = [{
    section: '东谷', path: '/assets/valley-x.png', requestedAtMs: 3000, state: 'pending',
  }];
  const { round } = deliverEarly([
    ...waiting,
    { section: '山脊', path: '/assets/ridge-2.png', requestedAtMs: 3050, state: 'complete', elapsedMs: 100, transferBytes: 7, observedAtMs: 3150 },
  ]);
  const full = deliverFull(round.id).doc;
  assert.deepEqual(full.unseen.map(w => w.section), ['东谷']);
  assert.equal(full.unseen[0].reason, '出具全轮结算时仍未实收');
});

console.log(`\n全部 ${passed} 项持久化复验通过`);
