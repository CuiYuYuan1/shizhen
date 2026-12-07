import {readSettings, storageKey} from './settings.js';

const [active] = await chrome.tabs.query({active:true,currentWindow:true});
if (!chrome.extension.inIncognitoContext && !active?.incognito) {
  const release = await chrome.runtime.sendMessage({type:'check-release'}).catch(() => null);
  if (release) {
    const link = document.querySelector('#release-update');
    link.href = release.url;
    function render(language) {
      link.textContent = language === 'en' ? 'Shizhen ' + release.version + ' is available. View update' :
        '拾帧 ' + release.version + ' 已发布，查看更新';
    }
    chrome.storage.local.onChanged.addListener(changes => {
      if (changes[storageKey]) render(changes[storageKey].newValue?.uiLanguage);
    });
    render((await readSettings()).uiLanguage);
    link.hidden = false;
  }
}
