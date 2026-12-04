import {historyLimits, readSettings, storageKey, updateSettings} from './settings.js';

const form = document.querySelector('main');
const sites = document.getElementById('sites');
const empty = document.getElementById('sites-empty');
const status = document.getElementById('status');
const limit = form.querySelector('select[name=historyLimit]');
limit.replaceChildren(...historyLimits.map(value => new Option(String(value), String(value))));
let statusTimer;

function render(settings) {
  for (const input of form.querySelectorAll('input[type=radio]')) input.checked = settings[input.name] === input.value;
  for (const input of form.querySelectorAll('input[type=checkbox]')) input.checked = settings[input.name] === true;
  limit.value = String(settings.historyLimit);
  const entries = Object.entries(settings.inlineSites).sort(([a],[b]) => a.localeCompare(b));
  empty.hidden = entries.length > 0;
  sites.replaceChildren(...entries.map(([origin, on]) => {
    const row = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'origin';
    name.textContent = origin;
    const state = document.createElement('span');
    state.className = 'state';
    state.textContent = on ? '显示按钮' : '不显示按钮';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '恢复默认';
    remove.setAttribute('aria-label', '恢复 ' + origin + ' 的默认设置');
    remove.addEventListener('click', () => save(current => {
      const next = {...current.inlineSites};
      delete next[origin];
      return {inlineSites:next};
    }));
    row.append(name, state, remove);
    return row;
  }));
}

async function save(change) {
  try {
    render(await updateSettings(change));
    status.textContent = '已保存';
  } catch (error) {
    status.textContent = '未能保存：' + (error.message || '请重试。');
  }
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.textContent = ''; }, 2400);
}

form.addEventListener('change', event => {
  const input = event.target;
  if (!input.name) return;
  if (input.type === 'radio') save({[input.name]:input.value});
  else if (input.type === 'checkbox') save({[input.name]:input.checked});
  else if (input === limit) save({historyLimit:Number(limit.value)});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.hasOwn(changes, storageKey)) readSettings().then(render);
});
readSettings().then(render);
