import { identifySection, settlementWindowKey } from './desk-settlement.js';
import {
  deliverEarly,
  deliverFull,
  downloadSettlement,
  linkMeasurement,
  loadRounds,
  loadSettlements,
  settleComplete,
} from './desk-settlement-store.js';

const storageKey = 'bundle-audit-desk:route-visits';

function loadRecords() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function buildElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function readResources(startedAt) {
  return performance.getEntriesByType('resource')
    .filter(entry => entry.startTime >= startedAt)
    .map(entry => ({
      path: new URL(entry.name).pathname,
      kind: entry.initiatorType,
      startedAt: Math.round(entry.startTime - startedAt),
      elapsed: Math.round(entry.duration),
      bytes: entry.transferSize,
    }));
}

export function createMeasurementPanel() {
  const start = document.querySelector('#capture-start');
  const stop = document.querySelector('#capture-stop');
  const status = document.querySelector('#capture-status');
  const measurements = document.querySelector('#measurements');
  const review = document.querySelector('#review-result');
  const layoutShifts = [];
  let capture = null;
  // 当前记录中的图片等待，用绝对时间戳登记，与测量起点无关。
  const imageWaits = [];
  let activeRoundId = null;
  if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
    new PerformanceObserver(list => layoutShifts.push(...list.getEntries()))
      .observe({ type: 'layout-shift', buffered: true });
  }

  // 一次高程详图请求的发起登记（用户点开图的瞬间），返回该等待记录。
  // 路段以剖面传入的名称为准（构建后的资源路径只含英文文件名与哈希）。
  function recordImageRequest(src, sectionName) {
    const path = new URL(src, location.href).pathname;
    const entry = {
      section: sectionName ?? identifySection(path),
      path,
      requestedAtMs: Math.round(performance.now()),
      observedAtMs: null,
      elapsedMs: null,
      transferBytes: null,
      state: 'pending',
    };
    if (capture) imageWaits.push(entry);
    return entry;
  }

  // 图片实收或失败后回填；耗时与字节只在实收时记录，不预记。
  function recordImageOutcome(entry, outcome) {
    if (!entry || entry.state !== 'pending') return;
    const observedAt = Math.round(performance.now());
    entry.observedAtMs = observedAt;
    if (outcome === 'complete') {
      const resource = performance
        .getEntriesByType('resource')
        .find(item => new URL(item.name).pathname === entry.path && item.responseEnd >= entry.requestedAtMs);
      entry.state = 'complete';
      entry.elapsedMs = Math.max(0, observedAt - entry.requestedAtMs);
      entry.transferBytes = resource ? resource.transferSize : 0;
    } else {
      entry.state = 'error';
      entry.note = '高程详图加载失败';
    }
    if (activeRoundId) {
      try {
        settleComplete(activeRoundId, [entry]);
        showSettlements();
      } catch {
        // 轮次可能已被清掉；本轮明细仍保留在测量记录里。
      }
    }
  }

  function showDetails(record) {
    const body = document.createElement('ol');
    for (const entry of record.resources) {
      body.append(buildElement('li', `${entry.path}：${entry.bytes} 字节，${entry.startedAt} ms 发出，耗时 ${entry.elapsed} ms`));
    }
    const imageBody = document.createElement('ol');
    for (const wait of record.imageWaits ?? []) {
      const timing = wait.state === 'complete'
        ? `实收耗时 ${wait.elapsedMs} ms，${wait.transferBytes} 字节`
        : wait.state === 'error'
          ? '加载失败，未取得实收'
          : '测量保存时仍未实收，未预记耗时与字节';
      imageBody.append(buildElement('li', `${wait.section ?? '未知路段'} ${wait.path}：发起于 ${wait.requestedAtMs} ms，${timing}`));
    }
    const order = record.views.map(view => `${view.section} ${view.view}`).join('、');
    review.replaceChildren(
      buildElement('h3', '本次测量明细'),
      buildElement('p', `查看顺序：${order || '没有成功打开的内容'}`),
      buildElement('p', `布局位移：${record.shiftScore.toFixed(3)}`),
      body,
      buildElement('h4', '图片等待记录'),
      imageBody,
    );
  }

  function showRecords() {
    const records = loadRecords();
    if (!records.length) {
      measurements.replaceChildren(buildElement('p', '还没有保存的测量'));
      return;
    }
    const rows = records.map(record => {
      const row = buildElement('div', `${record.viewport} · ${record.views.length} 次查看 · ${record.resources.length} 个资源 `);
      row.className = 'measurement-row';
      const inspect = buildElement('button', '查看请求明细');
      inspect.type = 'button';
      inspect.addEventListener('click', () => showDetails(record));
      const repeat = buildElement('button', '按此记录复跑');
      repeat.type = 'button';
      repeat.addEventListener('click', () => begin(record));
      row.append(inspect, repeat);
      return row;
    });
    measurements.replaceChildren(...rows);
  }

  // 轮次与凭据列表：可提前交付、可出全轮结算、可下载已出具凭据。
  function showSettlements() {
    const container = document.querySelector('#settlements');
    if (!container) return;
    const rounds = loadRounds();
    const settlements = loadSettlements();
    if (!rounds.length) {
      container.replaceChildren(buildElement('p', '还没有等待轮次。记录中先点开任一高程详图即可建立。'));
      return;
    }
    const blocks = rounds.map(round => {
      const block = document.createElement('div');
      block.className = 'settlement-round';
      const docs = settlements.filter(doc => doc.roundId === round.id);
      const earlyButton = buildElement('button', '导出访问等待结算（提前交付）');
      earlyButton.type = 'button';
      earlyButton.disabled = round.status === 'finalized'
        || !round.windows.some(window => window.state === 'complete'
          && !Object.hasOwn(round.windowSettlements, settlementWindowKey(window)));
      earlyButton.addEventListener('click', () => {
        try {
          const { doc } = deliverEarly(imageWaits, { roundId: round.id });
          status.textContent = `已出具提前交付凭据 ${doc.id}，覆盖 ${doc.covered.length} 笔已核对等待`;
          downloadSettlement(doc);
          showSettlements();
        } catch (error) {
          status.textContent = error.message;
        }
      });
      const fullButton = buildElement('button', '出具全轮结算');
      fullButton.type = 'button';
      fullButton.addEventListener('click', () => {
        try {
          // 先尝试用当前等待补齐迟到窗口，再出全轮。
          settleComplete(round.id, imageWaits);
          const { doc } = deliverFull(round.id);
          status.textContent = `已出具全轮结算 ${doc.id}：新增 ${doc.covered.length}、已占用 ${doc.alreadySettled.length}、未实收 ${doc.unseen.length}`;
          downloadSettlement(doc);
          showSettlements();
        } catch (error) {
          status.textContent = error.message;
        }
      });
      const heading = buildElement('h3', `等待轮次 ${round.id.slice(0, 8)} · ${round.status === 'finalized' ? '已完结' : '等待中'}`);
      const windowList = document.createElement('ul');
      for (const window of round.windows) {
        const owner = round.windowSettlements[settlementWindowKey(window)];
        const stateText = window.state === 'complete'
          ? `已实收 ${window.elapsedMs} ms / ${window.transferBytes} B`
          : window.state === 'error'
            ? '加载失败，未取得实收'
            : '未实收，未预记';
        const ownerText = owner ? ` · 已由凭据 ${owner.slice(0, 8)} 占用` : ' · 尚未结算';
        windowList.append(buildElement('li', `${window.section ?? '未知路段'}：${stateText}${ownerText}`));
      }
      const docList = document.createElement('ul');
      for (const doc of docs) {
        const item = document.createElement('li');
        item.textContent = `${doc.title} · ${doc.id} · 覆盖 ${doc.covered.length}、已占用 ${doc.alreadySettled.length}、未实收 ${doc.unseen.length}、待完成 ${doc.pending.length} `;
        const download = buildElement('button', '下载凭据');
        download.type = 'button';
        download.addEventListener('click', () => downloadSettlement(doc));
        item.append(download);
        docList.append(item);
      }
      block.append(heading, windowList, earlyButton, fullButton, docList);
      return block;
    });
    container.replaceChildren(...blocks);
  }

  function begin(previous = null) {
    if (capture) return;
    capture = {
      startedAt: performance.now(),
      viewport: `${window.innerWidth} × ${window.innerHeight}`,
      views: [],
      previous,
    };
    imageWaits.length = 0;
    activeRoundId = null;
    start.disabled = true;
    stop.disabled = false;
    document.querySelector('#early-export')?.setAttribute('disabled', '');
    const order = previous?.views.map(view => `${view.section} ${view.view}`).join('、');
    status.textContent = previous ? `正在复跑。请按原次序查看：${order || '原测量没有成功查看'}` : '已开始记录，请操作路线';
  }

  // 记录中可趁某张图未完成，先把已核对的等待提前交付给复验排班。
  function exportEarlyNow() {
    if (!capture) {
      status.textContent = '提前交付需要先开始一次记录';
      return;
    }
    const done = imageWaits.some(wait => wait.state === 'complete');
    if (!done) {
      status.textContent = '还没有已实收的图片等待，暂无可提前交付的内容';
      return;
    }
    try {
      const { round, doc } = deliverEarly(imageWaits);
      activeRoundId = round.id;
      status.textContent = `已提前交付凭据 ${doc.id}：覆盖 ${doc.covered.length} 笔已核对等待，待完成 ${doc.pending.length} 笔（未预记其耗时）`;
      downloadSettlement(doc);
      showSettlements();
    } catch (error) {
      status.textContent = error.message;
    }
  }

  start.addEventListener('click', () => begin());
  document.querySelector('#early-export')?.addEventListener('click', exportEarlyNow);
  stop.addEventListener('click', () => {
    if (!capture) return;
    const { startedAt, viewport, views, previous } = capture;
    const record = {
      id: crypto.randomUUID(),
      previousId: previous?.id ?? null,
      viewport,
      views,
      resources: readResources(startedAt),
      imageWaits: imageWaits.map(wait => ({ ...wait })),
      shiftScore: layoutShifts.filter(entry => entry.startTime >= startedAt)
        .reduce((sum, entry) => sum + entry.value, 0),
    };
    try {
      localStorage.setItem(storageKey, JSON.stringify([record, ...loadRecords()]));
    } catch {
      status.textContent = '测量未能保存，请释放本地存储空间后再试';
      return;
    }
    if (activeRoundId) {
      linkMeasurement(activeRoundId, record.id);
      settleComplete(activeRoundId, imageWaits);
    }
    capture = null;
    start.disabled = false;
    stop.disabled = true;
    document.querySelector('#early-export')?.setAttribute('disabled', '');
    status.textContent = `已保存 ${record.resources.length} 个资源的测量`;
    if (previous) {
      const matches = JSON.stringify(previous.views) === JSON.stringify(views);
      review.textContent = matches ? '本次复跑查看顺序与原记录一致' : '本次复跑查看顺序与原记录不同';
    }
    showRecords();
    showSettlements();
  });

  showRecords();
  showSettlements();
  return {
    recordView: view => capture?.views.push(view),
    recordImageRequest,
    recordImageOutcome,
    // 有图片进入等待后，提前交付按钮可用；记录外的调用仍安全。
    onImageActivity: () => {
      if (capture) document.querySelector('#early-export')?.removeAttribute('disabled');
    },
  };
}
