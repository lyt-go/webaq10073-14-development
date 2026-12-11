// 访问等待结算规则复验。运行：node --check 后 node 本文件（仅依赖纯领域模块）。
import assert from 'node:assert/strict';
import {
  SECTION_NAMES,
  identifySection,
  createRound,
  issueEarlySettlement,
  completeRound,
  issueFullSettlement,
} from '/workspace/frontend/desk-settlement.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`✓ ${name}`);
}

const northPath = '/desk-segments/north.png';
const ridgePath = '/desk-segments/ridge.png';
const T0 = 1000;
const fixedNow = '2026-12-11T00:00:00.000Z';
const opts = { now: fixedNow, id: 'round-1' };

function wait(section, path, requestedAtMs, state, extra = {}) {
  return { section, path, requestedAtMs, state, ...extra };
}

// 场景一：同一次测量，北坡先发起并延迟 850ms；山脊后发先完成，先出提前交付。
check('山脊已实收、北坡仍在传输时建立轮次，轮次为 waiting 且北坡无耗时/字节', () => {
  const waits = [
    wait('北坡', northPath, T0, 'pending'),
    wait('山脊', ridgePath, T0 + 120, 'complete', {
      observedAtMs: T0 + 620, elapsedMs: 500, transferBytes: 15125,
    }),
  ];
  const round = createRound(waits, opts);
  assert.equal(round.status, 'waiting');
  const north = round.windows.find(w => w.section === '北坡');
  const ridge = round.windows.find(w => w.section === '山脊');
  assert.equal(north.state, 'pending');
  assert.equal(north.elapsedMs, null);
  assert.equal(north.transferBytes, null);
  assert.equal(ridge.state, 'complete');
  assert.equal(ridge.elapsedMs, 500);
});

check('提前交付只认已核对的山脊，北坡列为待完成且不预记实际费时', () => {
  const waits = [
    wait('北坡', northPath, T0, 'pending'),
    wait('山脊', ridgePath, T0 + 120, 'complete', {
      observedAtMs: T0 + 620, elapsedMs: 500, transferBytes: 15125,
    }),
  ];
  const round = createRound(waits, opts);
  const doc = issueEarlySettlement(round, { id: 'doc-early-1' });
  assert.equal(doc.kind, 'early');
  assert.deepEqual(doc.covered.map(w => w.section), ['山脊']);
  assert.deepEqual(doc.pending.map(w => w.section), ['北坡']);
  assert.equal(doc.pending[0].elapsedMs, undefined);
  assert.match(doc.notice, /未预记/);
  // 轮次记录山脊已被该凭据占用。
  const ridgeKey = `山脊|${ridgePath}|${T0 + 120}`;
  assert.equal(round.windowSettlements[ridgeKey], 'doc-early-1');
  assert.deepEqual(round.settlementIds, ['doc-early-1']);
});

check('北坡实收后补全轮次，原安排能辨别山脊已占用、北坡未占用且可补办', () => {
  const waits = [
    wait('北坡', northPath, T0, 'pending'),
    wait('山脊', ridgePath, T0 + 120, 'complete', {
      observedAtMs: T0 + 620, elapsedMs: 500, transferBytes: 15125,
    }),
  ];
  const round = createRound(waits, opts);
  issueEarlySettlement(round, { id: 'doc-early-1' });
  // 北坡实际 850ms 后才发起传输并完成：总等待约 1300ms。
  completeRound(round, [
    wait('北坡', northPath, T0, 'complete', {
      observedAtMs: T0 + 1300, elapsedMs: 1300, transferBytes: 12740,
    }),
  ]);
  assert.equal(round.status, 'finalized');
  const north = round.windows.find(w => w.section === '北坡');
  assert.equal(north.elapsedMs, 1300);
  const ridgeKey = `山脊|${ridgePath}|${T0 + 120}`;
  const northKey = `北坡|${northPath}|${T0}`;
  assert.equal(round.windowSettlements[ridgeKey], 'doc-early-1');
  assert.equal(Object.hasOwn(round.windowSettlements, northKey), false);
});

check('全轮结算分清：北坡新增一截、山脊早已计给提前凭据、无未看图', () => {
  const waits = [
    wait('北坡', northPath, T0, 'pending'),
    wait('山脊', ridgePath, T0 + 120, 'complete', {
      observedAtMs: T0 + 620, elapsedMs: 500, transferBytes: 15125,
    }),
  ];
  const round = createRound(waits, opts);
  issueEarlySettlement(round, { id: 'doc-early-1' });
  completeRound(round, [
    wait('北坡', northPath, T0, 'complete', {
      observedAtMs: T0 + 1300, elapsedMs: 1300, transferBytes: 12740,
    }),
  ]);
  const full = issueFullSettlement(round, { id: 'doc-full-1' });
  assert.deepEqual(full.covered.map(w => w.section), ['北坡']);
  assert.deepEqual(full.alreadySettled.map(w => w.section), ['山脊']);
  assert.equal(full.alreadySettled[0].settlementId, 'doc-early-1');
  assert.deepEqual(full.unseen, []);
  assert.equal(full.overlapGuard.excluded[0].settlementId, 'doc-early-1');
});

check('同一轮重叠等待：第一笔已交付的等待在全轮里不重复结算', () => {
  const waits = [
    wait('北坡', northPath, T0, 'complete', { observedAtMs: T0 + 300, elapsedMs: 300, transferBytes: 100 }),
    wait('山脊', ridgePath, T0 + 50, 'complete', { observedAtMs: T0 + 250, elapsedMs: 200, transferBytes: 200 }),
  ];
  const round = createRound(waits, { now: fixedNow, id: 'round-overlap' });
  const early = issueEarlySettlement(round, { id: 'early-overlap' });
  assert.equal(early.covered.length, 2);
  // 再次提前交付应被拒绝：没有未结算的完成窗口。
  assert.throws(() => issueEarlySettlement(round, { id: 'early-again' }), /不重复结算/);
  const full = issueFullSettlement(round, { id: 'full-overlap' });
  assert.equal(full.covered.length, 0);
  assert.equal(full.alreadySettled.length, 2);
});

check('全轮结算时仍未实收/失败的图片进入 unseen，不预记也不占用', () => {
  const waits = [
    wait('北坡', northPath, T0, 'pending'),
    wait('山脊', ridgePath, T0 + 40, 'complete', {
      observedAtMs: T0 + 400, elapsedMs: 360, transferBytes: 9,
    }),
  ];
  const round = createRound(waits, opts);
  const full = issueFullSettlement(round, { id: 'doc-full-unseen' });
  assert.deepEqual(full.covered.map(w => w.section), ['山脊']);
  assert.deepEqual(full.unseen.map(w => w.section), ['北坡']);
  assert.equal(full.unseen[0].reason, '出具全轮结算时仍未实收');
  assert.equal(round.status, 'finalized');
});

// 场景二：两次串行打开的独立时段分别核算，互不占用。
check('两个串行轮次独立核算，第一轮凭据不占用第二轮窗口', () => {
  const first = createRound(
    [wait('北坡', northPath, 100, 'complete', { observedAtMs: 300, elapsedMs: 200, transferBytes: 1 })],
    { now: fixedNow, id: 'round-a' },
  );
  const firstDoc = issueEarlySettlement(first, { id: 'doc-a' });
  const second = createRound(
    [wait('北坡', northPath, 5000, 'complete', { observedAtMs: 5300, elapsedMs: 300, transferBytes: 2 })],
    { now: fixedNow, id: 'round-b' },
  );
  const secondDoc = issueEarlySettlement(second, { id: 'doc-b' });
  assert.notEqual(
    first.windowSettlements[`北坡|${northPath}|100`],
    second.windowSettlements[`北坡|${northPath}|5000`],
  );
  assert.equal(firstDoc.covered[0].requestedAtMs, 100);
  assert.equal(secondDoc.covered[0].requestedAtMs, 5000);
  // 第二轮全轮结算时只有它自己的提前凭据占用，绝不会引用第一轮的 doc-a。
  const fullB = issueFullSettlement(second, { id: 'doc-b-full' });
  assert.equal(fullB.alreadySettled.length, 1);
  assert.equal(fullB.alreadySettled[0].settlementId, 'doc-b');
  assert.equal(fullB.alreadySettled[0].requestedAtMs, 5000);
  assert.equal(fullB.covered.length, 0);
  assert.ok(!JSON.stringify(fullB).includes('doc-a'));
});

check('已出具的原凭据是静态快照，后续补全与全轮不会回改原文件内容', () => {
  const waits = [
    wait('北坡', northPath, T0, 'pending'),
    wait('山脊', ridgePath, T0 + 120, 'complete', {
      observedAtMs: T0 + 620, elapsedMs: 500, transferBytes: 15125,
    }),
  ];
  const round = createRound(waits, opts);
  const early = issueEarlySettlement(round, { id: 'doc-freeze' });
  const frozen = JSON.stringify(early);
  completeRound(round, [
    wait('北坡', northPath, T0, 'complete', { observedAtMs: T0 + 1300, elapsedMs: 1300, transferBytes: 12740 }),
  ]);
  issueFullSettlement(round, { id: 'doc-freeze-full' });
  assert.equal(JSON.stringify(early), frozen);
  assert.equal(early.pending.length, 1);
  assert.equal(early.covered[0].section, '山脊');
});

check('轮次持有等待快照，外部数组后续变化不影响已建轮次与凭据', () => {
  const source = [wait('山脊', ridgePath, 10, 'complete', { observedAtMs: 20, elapsedMs: 10, transferBytes: 5 })];
  const round = createRound(source, { now: fixedNow, id: 'round-snap' });
  source[0].elapsedMs = 9999;
  source.push(wait('北坡', northPath, 11, 'complete', { observedAtMs: 12, elapsedMs: 1, transferBytes: 1 }));
  assert.equal(round.windows.length, 1);
  assert.equal(round.windows[0].elapsedMs, 10);
});

check('未匹配窗口键的迟到记录不会错误补齐其它窗口', () => {
  const round = createRound([wait('北坡', northPath, T0, 'pending')], opts);
  completeRound(round, [
    wait('北坡', northPath, T0 + 999, 'complete', { observedAtMs: T0 + 1000, elapsedMs: 1, transferBytes: 1 }),
  ]);
  assert.equal(round.status, 'waiting');
  assert.equal(round.windows[0].state, 'pending');
});

check('路段识别按资源路径中的中文段名匹配，未知路径返回 null', () => {
  assert.equal(identifySection('/desk-segments/north.png'), null);
  assert.equal(identifySection('/desk-segments/北坡.png'), '北坡');
  assert.equal(identifySection('/x/山脊/y'), '山脊');
  assert.ok(SECTION_NAMES.includes('北坡') && SECTION_NAMES.includes('山脊'));
});

console.log(`\n全部 ${passed} 项复验通过`);
