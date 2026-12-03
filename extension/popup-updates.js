const [active] = await chrome.tabs.query({active:true,currentWindow:true});
if (!chrome.extension.inIncognitoContext && !active?.incognito) {
  const release = await chrome.runtime.sendMessage({type:'check-release'}).catch(() => null);
  if (release) {
    const link = document.querySelector('#release-update');
    link.href = release.url;
    link.textContent = '拾帧 ' + release.version + ' 已发布，查看更新';
    link.hidden = false;
  }
}
