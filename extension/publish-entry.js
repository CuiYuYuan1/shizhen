import {publishingEnabled} from './publish-kinds.js';

if (publishingEnabled) {
  await import('./publish.js');
  document.title = '发布作品 · 拾帧';
  document.body.hidden = false;
} else {
  location.replace('popup.html#recent');
}
