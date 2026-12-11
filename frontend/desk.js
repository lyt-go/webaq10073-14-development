import { createMeasurementPanel } from './desk-measurements.js';

const capture = createMeasurementPanel();
const profile = document.querySelector('#profile');
const status = document.querySelector('#profile-status');

document.querySelector('#open').addEventListener('click', async () => {
  status.textContent = '正在读取沿线剖面';
  try {
    const { renderProfile } = await import('./profile.js');
    renderProfile(profile, capture);
    capture.recordView({ section: '沿线剖面', view: '路线列表' });
    status.textContent = '已打开沿线剖面';
  } catch {
    status.textContent = '沿线剖面暂时无法读取';
  }
});
