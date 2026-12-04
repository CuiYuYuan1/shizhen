import {loadPublisher,pickAssets,publisherRequest,readAssetPreview,releaseAsset} from './publish-client.js';
import {publishKind} from './publish-kinds.js';

const $ = id=>document.getElementById(id);
const channels = {
  douyin:{label:'抖音',site:'https://creator.douyin.com/',maxImages:35},
  kuaishou:{label:'快手',site:'https://cp.kuaishou.com/',maxImages:31}
};
const accountLabels = {
  checking:'正在检查账号…', login_required:'尚未登录', login_pending:'请在平台窗口完成登录',
  connected:'账号已连接', unknown:'暂时无法确认账号状态'
};
const imageTypes = '.jpg,.jpeg,.png,.webp';
const allTypes = imageTypes + ',.mp4,.m4v,.mov,.webm';
const channelTabs = [...document.querySelectorAll('.channel-switch [role=tab]')];
const states = Object.fromEntries(Object.keys(channels).map(key=>[key,{
  account:'checking',phase:'editing',revision:-1,
  message:'',error:false,checks:0,checking:false,cancelling:null
}]));
let channel = 'douyin', materials = [], active = 0, cover = null, fileAction = 'add', revision = 0, busy = 'initial';
const localURLs = new Set();
const nativeAssets = new Set();
let douyinManualCover = false;

function usesManualCover() {
  return channel === 'douyin' && douyinManualCover;
}

function feedback(el, message, error = false) {
  el.textContent = message;
  el.hidden = !message;
  el.dataset.error = String(error);
}
function setMessage(s,message,error = false) {
  s.message = message;
  s.error = error;
}
function redraw() {
  const s = states[channel], name = channels[channel].label;
  const locked = Boolean(busy);
  const ready = s.phase === 'ready' && s.revision === revision;
  const final = s.phase === 'published' || s.phase === 'uncertain';
  const editLocked = locked || final;
  const manual = usesManualCover();
  const chosen = materials[active];
  const tooMany = materials.length > channels[channel].maxImages;
  for (const tab of channelTabs) {
    const selected = tab.dataset.channel === channel;
    tab.disabled = locked;
    tab.setAttribute('aria-selected',String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  $('channel-panel').setAttribute('aria-labelledby','channel-'+channel);
  $('account-status').textContent = accountLabels[s.account];
  $('login').hidden = final || !['login_required','unknown'].includes(s.account);
  $('login').disabled = locked || s.checking;
  $('login').textContent = '登录' + name;
  $('refresh-account').disabled = locked || s.checking;
  $('add').hidden = chosen?.kind === 'video';
  $('add').textContent = chosen ? '添加图片' : '选择素材';
  $('replace').hidden = $('remove').hidden = !chosen;
  $('earlier').hidden = $('later').hidden = materials.length < 2;
  $('earlier').disabled = editLocked || active === 0;
  $('later').disabled = editLocked || active + 1 >= materials.length;
  for (const id of ['add','replace','remove','title','description','choose-cover']) $(id).disabled = editLocked;
  $('cover-auto').checked = !manual;
  $('cover-auto').disabled = editLocked;
  $('cover-manual').checked = manual;
  $('cover-manual').disabled = editLocked || channel === 'kuaishou';
  $('cover-support').hidden = channel !== 'kuaishou';
  for (const b of document.querySelectorAll('#asset-list button')) b.disabled = locked;
  $('cover-choice').hidden = !manual;
  $('cover-name').textContent = cover?.name || '';
  $('choose-cover').textContent = cover ? '更换封面' : '选择封面图片';
  $('prepare').hidden = ready || final;
  $('prepare').disabled = locked || s.checking || s.account !== 'connected' || !chosen || tooMany ||
    !$('title').value.trim() || (manual && !cover);
  $('prepare').textContent = busy === 'prepare' ? '正在准备…' : '准备发布';
  $('submit').hidden = !ready;
  $('submit').disabled = locked || s.checking || s.account !== 'connected';
  $('submit').textContent = busy === 'submit' ? '正在发布…' : '发布到' + name;
  $('cancel').hidden = !ready;
  $('cancel').disabled = locked;
  $('creator').hidden = !final;
  $('creator').href = channels[channel].site;
  feedback($('result'),tooMany && !final ? name+'一次最多可发布 '+channels[channel].maxImages+' 张图片，请移除部分素材。' : s.message,tooMany || s.error);
}

function previewURL(asset) {
  if (!asset?.url || !URL.canParse(asset.url)) return '';
  const u = new URL(asset.url);
  return u.protocol === 'blob:' || (u.protocol === 'data:' && /^data:(?:image|video)\//i.test(asset.url)) ||
    (u.protocol === 'chrome-extension:' && u.host === location.host) ? u.href : '';
}
function refreshMedia() {
  const asset = materials[active], box = $('preview');
  box.querySelectorAll('img,video').forEach(el=>el.remove());
  const placeholder = $('preview-placeholder');
  placeholder.hidden = false;
  placeholder.textContent = asset ? '此文件暂无预览' : '选择本地图片或视频';
  const url = previewURL(asset);
  if (url) {
    const playable = asset.kind === 'video' && !url.startsWith('data:image/');
    const el = document.createElement(playable ? 'video' : 'img');
    if (playable) { el.controls = true; el.preload = 'metadata'; el.playsInline = true; }
    else el.alt = asset.name;
    el.addEventListener('error',()=>{
      if (el.isConnected) { el.remove(); placeholder.hidden = false; }
    },{once:true});
    placeholder.hidden = true; el.src = url; box.append(el);
  }
  $('media-count').textContent = asset ? (asset.kind === 'video' ? '1 个视频' : materials.length+' 张图片') : '';
  $('filename').hidden = !asset; $('filename').textContent = asset?.name || '';
  const list = $('asset-list');
  list.replaceChildren(); list.hidden = materials.length < 2;
  if (!list.hidden) materials.forEach((a,i)=>{
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button'; b.title = a.name; b.setAttribute('aria-label','第 '+(i+1)+' 张，'+a.name);
    b.setAttribute('aria-pressed',String(i === active));
    const thumb = previewURL(a);
    if (thumb) { const img = document.createElement('img'); img.alt=''; img.src=thumb; b.append(img); }
    const number = document.createElement('span'); number.textContent = String(i+1);
    b.append(number); li.append(b); list.append(li);
    b.addEventListener('click',()=>{ if(!busy){ active=i; refreshMedia(); list.children[i]?.firstChild.focus({preventScroll:true}); } });
  });
  redraw();
}
async function releaseUnusedAssets() {
  const current = [...materials,cover].filter(Boolean);
  const urls = new Set(current.map(asset=>asset.url));
  for (const url of localURLs) if (!urls.has(url)) { URL.revokeObjectURL(url); localURLs.delete(url); }

  const keep = new Set(current.map(asset=>asset.id));
  const unused = [...nativeAssets].filter(id=>!keep.has(id));
  if (!unused.length) return;
  await states[channel].cancelling;
  const results = await Promise.allSettled(unused.map(id=>releaseAsset(id)));
  for (const [index,result] of results.entries()) {
    if (result.status === 'fulfilled') nativeAssets.delete(unused[index]);
  }
  if (results.some(r=>r.status === 'rejected')) {
    const currentMessage = $('asset-error').hidden ? '' : $('asset-error').textContent + ' ';
    feedback($('asset-error'),currentMessage+'部分临时素材尚未释放，下次修改时会重试。',true);
  }
}

async function finishMediaEdit() {
  try {
    await releaseUnusedAssets();
  } finally {
    busy = '';
    refreshMedia();
  }
}

function invalidate() {
  revision++;
  const s = states[channel];
  if (s.phase === 'ready') {
    const previous = channel;
    s.phase = 'editing'; s.revision = -1;
    // Finish discarding this native draft before preparing again in the same channel.
    s.cancelling = publisherRequest('cancel',{channel:previous}).catch(error=>{
      setMessage(s,error.message || '取消旧草稿失败，请重新准备。',true);
    }).finally(()=>{ s.cancelling = null; if (channel === previous) redraw(); });
  }
  if (s.phase === 'editing') setMessage(s,'');
  redraw();
}
function acceptStatus(key,status) {
  const s = states[key];
  const currentAccount = ['ready','published','connected'].includes(status) ? 'connected' :
    (['login_required','login_pending'].includes(status) ? status : 'unknown');
  const submitted = '作品已提交至'+channels[key].label+'，可在平台查看发布状态。';
  if (status === 'published') {
    s.account = 'connected'; s.phase = 'published';
    setMessage(s,submitted);
  } else if (s.phase === 'published') {
    s.account = currentAccount; setMessage(s,submitted);
  } else if (status === 'unknown' || s.phase === 'uncertain') {
    s.phase = 'uncertain';
    s.account = currentAccount;
    setMessage(s,'发布结果尚未确认，请到平台「作品管理」核对。',true);
  } else if (status === 'ready' || status === 'connected') {
    if (status === 'connected' && s.phase === 'ready') {
      s.phase = 'editing';
      s.revision = -1;
      setMessage(s,'平台草稿已关闭，请重新准备作品。');
    } else if (s.account !== 'connected' && s.phase === 'editing') setMessage(s,'');
    s.account = 'connected';
  } else {
    s.account = ['login_required','login_pending'].includes(status) ? status : 'unknown';
    if (s.phase === 'ready') { s.phase = 'editing'; s.revision = -1; }
  }
}
async function checkAccount(key = channel) {
  const s = states[key], seq = ++s.checks; s.checking = true; redraw();
  try {
    await s.cancelling;
    const reply = await publisherRequest('status',{channel:key});
    if (s.checks === seq) acceptStatus(key,reply.status);
  } catch (error) {
    if (s.checks === seq) { s.account='unknown'; setMessage(s,error.message || '未能连接发布工具。',true); }
  } finally { if (s.checks === seq) s.checking=false; redraw(); }
}

async function chooseFiles(files,mode) {
  if (!files.length || busy || (mode === 'cover' && !usesManualCover())) return;
  busy='files'; redraw(); feedback($('asset-error'),'');
  try {
    const chosen = mode === 'cover' || mode === 'replace' ? files.slice(0,1) : files;
    const kinds = chosen.map(f=>publishKind(f.name));
    if (kinds.includes(null)) throw Error('请选择 JPG、PNG、WebP 图片，或 MP4、M4V、MOV、WebM 视频。');
    if (mode === 'cover' && kinds[0] !== 'image') throw Error('请选择一张图片作为封面。');
    if (mode === 'add' && materials.length + chosen.length > 1 &&
        (kinds.includes('video') || materials.some(a=>a.kind === 'video'))) {
      throw Error('每次可发布一个视频或一组图片，请调整所选素材。');
    }
    if (mode === 'add' && materials.length + chosen.length > channels[channel].maxImages) {
      throw Error(channels[channel].label+'一次最多可发布 '+channels[channel].maxImages+' 张图片。');
    }
    const result = await pickAssets(chosen);
    if (Array.isArray(result)) {
      for (const asset of result) {
        if (asset?.id) nativeAssets.add(asset.id);
        if (typeof asset?.url === 'string' && asset.url.startsWith('blob:')) localURLs.add(asset.url);
      }
    }
    if (!Array.isArray(result) || result.length !== chosen.length ||
        result.some(a=>!a?.id || !['image','video'].includes(a.kind))) throw Error('所选文件未能读取，请重新选择。');
    const next = result.map((a,i)=>{
      if (previewURL(a)) return a;
      const url = URL.createObjectURL(chosen[i]); localURLs.add(url); return {...a,url};
    });
    if (mode === 'cover') {
      if (next[0].kind !== 'image') throw Error('请选择一张图片作为封面。');
      cover=next[0];
      const thumb=$('cover-thumb');
      const url=previewURL(cover);
      thumb.hidden=!url;
      if (url) thumb.src=url;
      else thumb.removeAttribute('src');
    } else {
      const updated = [...materials];
      if (mode === 'replace') updated.splice(active,1,next[0]);
      else updated.push(...next);
      if (updated.length > 1 && updated.some(a=>a.kind === 'video')) throw Error('每次可发布一个视频或一组图片，请调整所选素材。');
      active = mode === 'replace' ? active : materials.length; materials=updated;
    }
    invalidate();
  } catch (error) { feedback($('asset-error'),error.message || '导入素材失败。',true); }
  finally { await finishMediaEdit(); }
}

function selectChannel(next) {
  if (busy || next === channel) return;
  invalidate(); channel = next; redraw(); void checkAccount(next);
}
for (const [index,tab] of channelTabs.entries()) {
  tab.addEventListener('click',()=>selectChannel(tab.dataset.channel));
  tab.addEventListener('keydown',event=>{
    if (busy || event.altKey || event.ctrlKey || event.metaKey) return;
    let next;
    switch (event.key) {
      case 'ArrowLeft': next = (index-1+channelTabs.length)%channelTabs.length; break;
      case 'ArrowRight': next = (index+1)%channelTabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = channelTabs.length-1; break;
      default: return;
    }
    event.preventDefault();
    selectChannel(channelTabs[next].dataset.channel);
    channelTabs[next].focus();
  });
}
$('refresh-account').addEventListener('click',()=>{ if (!busy) void checkAccount(); });
$('login').addEventListener('click',async()=>{
  if (busy) return;
  const key = channel,s=states[key]; busy='login'; redraw();
  try { const reply=await publisherRequest('login',{channel:key}); acceptStatus(key,reply.status);
    if (s.account !== 'connected') { s.account='login_pending'; setMessage(s,'请在平台窗口完成登录，然后刷新账号状态。'); }
    else setMessage(s,''); }
  catch(error){ setMessage(s,error.message || '未能打开登录窗口。',true); }
  finally { busy=''; redraw(); }
});
for (const id of ['title','description']) $(id).addEventListener('input',invalidate);
for (const radio of document.querySelectorAll('input[name=cover]')) radio.addEventListener('change',async()=>{
  if (busy || channel !== 'douyin') return;
  douyinManualCover = radio.value === 'manual';
  busy = 'cover';
  feedback($('asset-error'),'');
  if (!douyinManualCover) {
    cover = null;
    $('cover-thumb').removeAttribute('src');
    $('cover-thumb').hidden = true;
  }
  invalidate();
  await finishMediaEdit();
});
for (const id of ['add','replace']) $(id).addEventListener('click',()=>{
  fileAction=id; $('files').multiple=id === 'add';
  const requireImages = (materials.length > 0 && id === 'add') || materials.length > 1;
  $('files').accept = requireImages ? imageTypes : allTypes;
  $('files').click();
});
$('files').addEventListener('change',()=>{ const files=Array.from($('files').files); $('files').value=''; void chooseFiles(files,fileAction); });
$('choose-cover').addEventListener('click',()=>$('cover-file').click());
$('cover-thumb').addEventListener('error',()=>{ $('cover-thumb').hidden=true; });
$('cover-file').addEventListener('change',()=>{ const files=Array.from($('cover-file').files); $('cover-file').value=''; void chooseFiles(files,'cover'); });
for (const [id,offset] of [['earlier',-1],['later',1]]) $(id).addEventListener('click',()=>{
  if (busy) return;
  const next=active+offset; if (!materials[next]) return;
  [materials[active],materials[next]]=[materials[next],materials[active]];
  active=next; invalidate(); refreshMedia();
  ($(id).disabled ? $('asset-list').children[active]?.firstChild : $(id))?.focus();
});
$('remove').addEventListener('click',async()=>{
  if (busy) return;
  busy='remove'; feedback($('asset-error'),'');
  materials.splice(active,1); active=Math.max(0,Math.min(active,materials.length-1)); invalidate();
  await finishMediaEdit();
});
$('prepare').addEventListener('click',async()=>{
  if (busy || $('prepare').disabled) return;
  const key=channel,s=states[key]; busy='prepare'; setMessage(s,'正在将素材和文案发送到'+channels[key].label+'…'); redraw();
  try {
    await s.cancelling;
    const reply=await publisherRequest('prepare',{channel:key,materialIds:materials.map(a=>a.id),
      coverId:usesManualCover() ? cover.id : null,
      title:$('title').value,description:$('description').value});
    if (reply.status === 'ready') { s.phase='ready'; s.revision=revision; s.account='connected'; setMessage(s,'已准备好，请核对素材和文案后发布。'); }
    else { acceptStatus(key,reply.status); if (s.phase==='editing') setMessage(s,reply.message || '作品尚未准备完成，请检查账号状态。',true); }
  } catch(error) { setMessage(s,error.message || '准备失败，请检查平台窗口。',true); }
  finally { busy=''; redraw(); }
});
$('cancel').addEventListener('click',async()=>{
  if (busy || $('cancel').disabled) return;
  busy='cancel'; invalidate(); await states[channel].cancelling; busy=''; redraw();
});
$('submit').addEventListener('click',async()=>{
  const key=channel,s=states[key];
  if (busy || s.phase!=='ready' || s.revision!==revision || $('submit').disabled) return;
  busy='submit'; setMessage(s,'正在提交到'+channels[key].label+'…'); redraw();
  try {
    const reply=await publisherRequest('submit',{channel:key});
    if (reply.status==='published') acceptStatus(key,'published');
    else if (reply.status === 'not_submitted') {
      s.phase='editing'; s.revision=-1;
      setMessage(s,(reply.message ? reply.message+' ' : '')+'作品没有发布，请核对后重新准备。',true);
    }
    else if (reply.status === 'login_required' || reply.status === 'login_pending') {
      s.phase='editing'; s.revision=-1; acceptStatus(key,reply.status);
      setMessage(s,'请在平台完成登录，再重新准备这份作品。',true);
    }
    else { s.phase='uncertain'; acceptStatus(key,'unknown'); }
  } catch(error) { s.phase='uncertain'; setMessage(s,'未能确认是否发布成功，请到平台「作品管理」核对。',true); }
  finally { busy=''; redraw(); }
});

async function showSavedPreview(asset) {
  try {
    const url=await readAssetPreview(asset);
    if (!url) return;
    if (!materials.includes(asset)) { URL.revokeObjectURL(url); return; }
    localURLs.add(url); asset.url=url; refreshMedia();
  } catch { /* The placeholder stays. Publishing still uses the staged file. */ }
}

async function init() {
  try {
    const {asset,warning}=await loadPublisher();
    if (asset?.id) {
      nativeAssets.add(asset.id);
      if (['image','video'].includes(asset.kind)) {
        materials=[asset];
        if (!previewURL(asset)) void showSavedPreview(asset);
      } else await releaseUnusedAssets();
    }
    if (warning) feedback($('asset-error'),warning,true);
  } catch(error){ feedback($('asset-error'),error.message || '原文件暂时不可用，请选择本地素材。',true); }
  finally { busy=''; refreshMedia(); }
  await checkAccount();
}
redraw();
void init();
