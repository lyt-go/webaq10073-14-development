// 北坡慢传输演示：勾选后北坡详图发起后再延迟 850ms 才开始传输，
// 使后发起的山脊可以先实收，稳定复现“后发先完成、提前交付”的场景。
const SLOW_NORTH_MS = 850;

const sections = [
  { name: '北坡', start: 116, finish: 238, load: () => import('./desk-segments/north.js') },
  { name: '山脊', start: 238, finish: 351, load: () => import('./desk-segments/ridge.js') },
  { name: '东谷', start: 351, finish: 127, load: () => import('./desk-segments/valley.js') },
];

function textElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function action(text, run) {
  const button = textElement('button', text);
  button.type = 'button';
  button.addEventListener('click', run);
  return button;
}

function picture(name) {
  const image = new Image();
  image.alt = `${name}高程详图`;
  return image;
}

function slowDelayMs(sectionName) {
  const enabled = document.querySelector('#slow-north')?.checked;
  return enabled && sectionName === '北坡' ? SLOW_NORTH_MS : 0;
}

// capture 提供查看登记与图片等待的发起/实收登记。
export function renderProfile(container, capture) {
  const { recordView } = capture;
  const list = document.createElement('ol');
  const detail = document.createElement('div');
  detail.className = 'profile-detail';
  detail.setAttribute('aria-live', 'polite');

  for (const section of sections) {
    const row = textElement('li', `${section.name}：${section.start} 至 ${section.finish} 米 `);
    row.append(action(`查看${section.name}`, async () => {
      detail.replaceChildren(textElement('p', `正在读取${section.name}`));
      try {
        const { description, chart } = await section.load();
        const heading = textElement('h3', section.name);
        const summary = textElement('p', description);
        const graphic = document.createElement('div');
        const showChart = action('打开高程详图', () => {
          const image = picture(section.name);
          // 发起瞬间登记等待；慢传输时延迟分配 src，窗口从发起时起算。
          const entry = capture.recordImageRequest(chart, section.name);
          capture.onImageActivity?.();
          const delay = slowDelayMs(section.name);
          graphic.replaceChildren(textElement(
            'p',
            delay ? `${section.name}详图延迟 ${delay} 毫秒后开始传输` : `正在读取${section.name}高程详图`,
          ));
          image.addEventListener('load', () => {
            capture.recordImageOutcome(entry, 'complete');
            recordView({ section: section.name, view: '高程详图' });
          });
          image.addEventListener('error', () => {
            capture.recordImageOutcome(entry, 'error');
            graphic.replaceChildren(textElement('p', '高程详图暂时无法读取'));
          });
          const beginTransfer = () => { image.src = chart; };
          if (delay) setTimeout(beginTransfer, delay);
          else beginTransfer();
        });
        const closeChart = action('收起高程详图', () => graphic.replaceChildren());
        detail.replaceChildren(heading, summary, showChart, closeChart, graphic);
        recordView({ section: section.name, view: '路段概要' });
      } catch {
        detail.replaceChildren(textElement('p', `${section.name}暂时无法读取`));
      }
    }));
    list.append(row);
  }
  container.replaceChildren(list, detail);
}
