// 访问等待结算：同一轮图片等待的提前交付 / 全轮结算与防重复占用规则。
// 纯数据模块，不接触 localStorage 与 DOM，可单独在 Node 中复验。
//
// 名词约定：
// - 等待窗口 window：一次高程详图请求，从发起到实收（或仍未实收）的一段等待。
// - 轮次 round：同一次测量里并行/重叠发起的若干图片等待，归在同一轮核算。
// - 等待结算 settlement：可下载的凭据，分“提前交付 early”与“全轮 full”两种。
// 同一轮内，已出具凭据的窗口不允许在后续凭据里重复结算；不同轮次互不影响。

export const SECTION_NAMES = ['北坡', '山脊', '东谷'];

export function identifySection(path = '') {
  const text = String(path);
  return SECTION_NAMES.find(name => text.includes(name)) ?? null;
}

function windowKey(window) {
  return `${window.section}|${window.path}|${window.requestedAtMs}`;
}

// 对外暴露同一套窗口键规则，界面层判断占用情况时直接复用，避免键格式漂移。
export function settlementWindowKey(window) {
  return windowKey(window);
}

function assertRound(round) {
  if (!round || round.kind !== 'round') {
    throw new Error('需要先建立一个等待轮次');
  }
}

function newId() {
  return crypto.randomUUID();
}

// 深拷贝等待记录，轮次持有自己的快照，后续测量数组再变化也不会改动旧凭据数据。
function cloneWaits(waits) {
  return waits.map(wait => ({ ...wait }));
}

function normalizeState(state) {
  return state === 'complete' || state === 'error' ? state : 'pending';
}

// 由测量面板记录的图片等待建立一轮。waits 中允许包含 pending（尚未实收）的窗口。
export function createRound(waits, options = {}) {
  if (!Array.isArray(waits)) {
    throw new Error('建立轮次需要等待记录数组');
  }
  const now = options.now ?? new Date().toISOString();
  const windows = cloneWaits(waits).map(wait => ({
    section: wait.section,
    path: wait.path,
    requestedAtMs: wait.requestedAtMs,
    observedAtMs: wait.observedAtMs ?? null,
    // 未实收的窗口不得预记实际等待耗时与传输字节。
    elapsedMs: wait.state === 'complete' ? (wait.elapsedMs ?? null) : null,
    transferBytes: wait.state === 'complete' ? (wait.transferBytes ?? null) : null,
    state: normalizeState(wait.state),
    note: wait.note ?? null,
  }));
  return {
    id: options.id ?? newId(),
    kind: 'round',
    measurementId: options.measurementId ?? null,
    createdAt: now,
    updatedAt: now,
    // waiting：尚有窗口未实收；finalized：全部窗口已有结论。
    status: windows.some(window => window.state === 'pending') ? 'waiting' : 'finalized',
    windows,
    // 窗口键 -> 首次结算它的凭据编号，用于辨别占用情况与防重复。
    windowSettlements: {},
    settlementIds: [],
  };
}

function snapshotWindow(window) {
  return {
    section: window.section,
    path: window.path,
    requestedAtMs: window.requestedAtMs,
    observedAtMs: window.observedAtMs,
    elapsedMs: window.elapsedMs,
    transferBytes: window.transferBytes,
    state: window.state,
  };
}

function pendingSnapshot(window) {
  return {
    section: window.section,
    path: window.path,
    requestedAtMs: window.requestedAtMs,
    state: 'pending',
    note: '出具本凭据时尚未实收，未预记实际等待耗时与传输字节',
  };
}

// 提前交付：只认出具时已核对完成、且本抡尚未结算过的等待。
export function issueEarlySettlement(round, options = {}) {
  assertRound(round);
  const covered = round.windows.filter(
    window => window.state === 'complete' && !Object.hasOwn(round.windowSettlements, windowKey(window)),
  );
  if (!covered.length) {
    throw new Error('没有可提前交付的已完成等待：已交付的等待不重复结算');
  }
  const pending = round.windows.filter(window => window.state === 'pending');
  const now = options.now ?? new Date().toISOString();
  const doc = {
    id: options.id ?? newId(),
    kind: 'early',
    title: '访问等待结算（提前交付）',
    roundId: round.id,
    measurementId: round.measurementId,
    issuedAt: now,
    scope: '仅覆盖出具时已核对完成的图片等待；未完成路段只列示、不预记',
    covered: covered.map(snapshotWindow),
    pending: pending.map(pendingSnapshot),
    unseen: [],
    alreadySettled: [],
    overlapGuard: {
      rule: '同一轮内已交付的等待不重复结算',
      excluded: [],
    },
    notice: '本凭据仅覆盖出具时已核对完成的等待；列为待完成的路段尚未实收，未预记其实际等待耗时与传输字节。补办全轮结算时，本凭据已覆盖的时段不再重复占用。',
  };
  for (const window of covered) {
    round.windowSettlements[windowKey(window)] = doc.id;
  }
  round.settlementIds.push(doc.id);
  round.updatedAt = now;
  return doc;
}

// 北坡等迟到窗口实收后，用最新等待记录补齐轮次；按窗口键逐笔匹配，未匹配的保持 pending。
export function completeRound(round, waits, options = {}) {
  assertRound(round);
  const now = options.now ?? new Date().toISOString();
  const incoming = new Map();
  for (const wait of cloneWaits(waits)) {
    if (wait.state === 'complete' || wait.state === 'error') {
      incoming.set(windowKey(wait), wait);
    }
  }
  for (const window of round.windows) {
    if (window.state !== 'pending') continue;
    const update = incoming.get(windowKey(window));
    if (!update) continue;
    window.state = normalizeState(update.state);
    window.observedAtMs = update.observedAtMs ?? null;
    window.elapsedMs = update.state === 'complete' ? (update.elapsedMs ?? null) : null;
    window.transferBytes = update.state === 'complete' ? (update.transferBytes ?? null) : null;
    window.note = update.note ?? (update.state === 'error' ? '图片加载失败，未取得实收记录' : null);
  }
  if (!round.windows.some(window => window.state === 'pending')) {
    round.status = 'finalized';
  }
  round.updatedAt = now;
  return round;
}

// 全轮结算：分清三段——新增可安排的 covered、早已被提前凭据占用的 alreadySettled、
// 始终没有实收的 unseen。同一轮已结算窗口不会重复计入。
export function issueFullSettlement(round, options = {}) {
  assertRound(round);
  const covered = [];
  const alreadySettled = [];
  const unseen = [];
  for (const window of round.windows) {
    const key = windowKey(window);
    if (window.state === 'complete') {
      const owner = round.windowSettlements[key];
      if (owner) {
        alreadySettled.push({ ...snapshotWindow(window), settlementId: owner });
      } else {
        covered.push(snapshotWindow(window));
      }
    } else {
      unseen.push({
        section: window.section,
        path: window.path,
        requestedAtMs: window.requestedAtMs,
        state: window.state,
        reason: window.state === 'error' ? '图片加载失败，未取得实收记录' : '出具全轮结算时仍未实收',
      });
    }
  }
  const now = options.now ?? new Date().toISOString();
  const doc = {
    id: options.id ?? newId(),
    kind: 'full',
    title: '访问等待结算（全轮）',
    roundId: round.id,
    measurementId: round.measurementId,
    issuedAt: now,
    scope: '全轮核算：新增等待、已被提前凭据占用的等待、未实收图片分别列示',
    covered,
    pending: [],
    unseen,
    alreadySettled,
    overlapGuard: {
      rule: '同一轮内已交付的等待不重复结算',
      excluded: alreadySettled.map(window => ({
        section: window.section,
        path: window.path,
        requestedAtMs: window.requestedAtMs,
        settlementId: window.settlementId,
        reason: `该等待已由凭据 ${window.settlementId} 提前交付，全轮结算不再重复占用`,
      })),
    },
    notice: 'covered 为本轮新增可安排的等待；alreadySettled 为早前凭据已计的时段，凭原凭据继续或由新增安排承接均可，均不重新占用旧时段；unseen 为实际没有看到的图。',
  };
  for (const window of round.windows) {
    if (window.state !== 'complete') continue;
    const key = windowKey(window);
    if (!Object.hasOwn(round.windowSettlements, key)) {
      round.windowSettlements[key] = doc.id;
    }
  }
  round.status = 'finalized';
  round.settlementIds.push(doc.id);
  round.updatedAt = now;
  return doc;
}
