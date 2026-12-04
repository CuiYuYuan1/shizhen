import {isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const origin = 'https://creator.douyin.com';
const loginURL = origin + '/creator-micro/home';
const jobs = new WeakMap();
const preparing = new WeakSet();

function official(page) {
  const u = new URL(page.url());
  return u.origin === origin && !u.username && !u.password;
}

function action(page,kind) {
  return page.getByRole('button',{name:kind === 'image' ? /^发布图文/ : /^发布视频/});
}

async function signedIn(page) {
  if (!official(page)) return false;
  const path = new URL(page.url()).pathname;
  if (path === '/creator-micro/home') {
    // The official home initially returns a loading shell, even for an authenticated profile.
    await action(page,'image').waitFor({state:'visible',timeout:5000}).catch(()=>{});
    return await action(page,'image').isVisible() && await action(page,'video').isVisible();
  }
  if (path.startsWith('/creator-micro/content/')) {
    return Boolean(await page.getByRole('button',{name:/^上传(?:图文|视频)$/}).filter({visible:true}).count()) ||
      await page.getByRole('button',{name:'发布',exact:true}).isVisible();
  }
  return false;
}

function draftFiles(draft) {
  if (!draft || !['image','video'].includes(draft.kind) || !Array.isArray(draft.files) ||
      !draft.files.every(file=>typeof file==='string' && isAbsolute(file)) || !draft.files.length ||
      (draft.kind==='video' ? draft.files.length!==1 : draft.files.length>35) ||
      typeof draft.title !== 'string' || !draft.title.trim() || typeof draft.description !== 'string' ||
      (draft.coverPath != null && (typeof draft.coverPath !== 'string' || !isAbsolute(draft.coverPath)))) {
    throw new Error('请检查抖音发布素材、标题、描述和封面。图文支持 1 至 35 张图片，视频支持单个文件。');
  }
}

async function chooseFiles(page,control,files) {
  if (!official(page)) throw new Error('上传前页面已离开抖音创作者中心。');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser',{timeout:10000}),control.click({timeout:10000})]);
  if (!official(page) || chooser.page() !== page || (files.length>1 && !chooser.isMultiple())) throw new Error('抖音文件选择器与当前素材不匹配。');
  await chooser.setFiles(files);
}

function fields(page) {
  return {
    title:page.locator('input[placeholder*="标题"]:visible'),
    description:page.locator('[contenteditable="true"].editor-comp-publish:visible, [contenteditable="true"][data-placeholder*="描述"]:visible, [contenteditable="true"][data-placeholder*="简介"]:visible, textarea[placeholder*="描述"]:visible, textarea[placeholder*="简介"]:visible')
  };
}

async function editorText(field) {
  return field.evaluate(el=>(typeof el.value === 'string' ? el.value : el.innerText).replace(/\u200b/g,''));
}

const comparable = text => text.replace(/\r\n?/g,'\n').replace(/\u200b/g,'').replace(/\u00a0/g,' ');

export async function readDouyinDescription(page) {
  if (!official(page)) throw new Error('请在抖音官方编辑页面核对正文。');
  const value=await fields(page).description.evaluate(el=>{
    if (typeof el.value === 'string') return el.value;
    if (!el.matches('.editor-comp-publish,.editor-kit-container') && !el.querySelector('.ace-line')) return el.innerText;
    const lines=[...el.querySelectorAll('.ace-line')];
    if (!lines.length || lines.some(line=>!line.querySelector('[data-string]'))) return null;
    return lines.map(line=>[...line.querySelectorAll('[data-string]')].filter(s=>!s.querySelector('[data-string]'))
      .map(s=>s.textContent).join('')).join('\n');
  });
  if (value === null) throw new Error('抖音尚未建立可核对的正文段落，请重新打开作品编辑页。');
  return comparable(value);
}

export async function setDouyinDescription(page,text) {
  if (!official(page) || typeof text !== 'string') throw new Error('请在抖音官方编辑页面填写正文。');
  const field=fields(page).description, expected=comparable(text);
  await field.waitFor({state:'visible',timeout:15000});
  const ace=await field.evaluate(el=>el.matches('.editor-comp-publish,.editor-kit-container') || !!el.querySelector('.ace-line'));
  if (ace) {
    const first=field.locator('.ace-line').first();
    await first.waitFor({timeout:10000});
    await first.click();
    // Select the text inside ACE's leaves. Selecting the entire contenteditable can replace its line elements.
    const selected=await field.evaluate(el=>{
      const leaves=[...el.querySelectorAll('.ace-line [data-string]')].filter(s=>!s.querySelector('[data-string]'));
      if (!leaves.length) return false;
      const firstText=document.createTreeWalker(leaves[0],NodeFilter.SHOW_TEXT).nextNode();
      const walker=document.createTreeWalker(leaves[leaves.length-1],NodeFilter.SHOW_TEXT);
      let lastText=null;
      for (let node=walker.nextNode();node;node=walker.nextNode()) lastText=node;
      const range=document.createRange();
      range.setStart(firstText || leaves[0],0);
      if (lastText) range.setEnd(lastText,lastText.length);
      else range.setEnd(leaves[leaves.length-1],leaves[leaves.length-1].childNodes.length);
      if (leaves.length===1 && !leaves[0].textContent.replace(/\u200b/g,'')) range.collapse(true);
      const selection=window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    });
    if (!selected) throw new Error('抖音正文输入位置未就绪。');
    // Delete using the editor's own keyboard handler, then let Chrome deliver real editing events.
    if (await readDouyinDescription(page)) await page.keyboard.press('Backspace');
    const lines=expected.split('\n');
    for (const [index,line] of lines.entries()) {
      if (index) await page.keyboard.press('Enter');
      if (line) await page.keyboard.type(line);
    }
  } else {
    await field.fill(text);
  }
  await field.press('Tab');
  const deadline=Date.now()+3000;
  do {
    if (await readDouyinDescription(page) === expected) {
      // ACE reconciles the visible edit with its document after focus leaves the field.
      await delay(200);
      if (await readDouyinDescription(page) === expected) return;
    }
    await delay(75);
  } while (Date.now()<deadline);
  throw new Error('抖音编辑器尚未保存完整正文，请核对后再发布。');
}

async function setCover(page,path) {
  await page.getByText('编辑封面',{exact:true}).click();
  const tab=page.getByRole('tab',{name:'上传封面',exact:true});
  await tab.waitFor();
  if (!official(page)) throw new Error('封面编辑页已离开抖音创作者中心。');
  await tab.click();
  const upload=page.getByText('点击上传或直接将文件拖入此区域',{exact:true});
  await chooseFiles(page,upload,[path]);
  await upload.waitFor({state:'hidden',timeout:30000});
  await page.getByRole('button',{name:'确定',exact:true}).click();
  await fields(page).title.waitFor({timeout:30000});
}

async function finishEditor(page,draft) {
  const editor = fields(page);
  await editor.title.waitFor({state:'visible',timeout:90000});
  if (!official(page)) throw new Error('编辑页已离开抖音创作者中心。');
  if (draft.kind === 'image') {
    await page.getByText(new RegExp('已添加\\s*'+draft.files.length+'\\s*张图片')).waitFor({timeout:90000});
  } else {
    await page.getByText(/^(?:重新上传|上传成功|视频已上传|更换视频)$/).filter({visible:true}).first().waitFor({timeout:180000});
  }
  await editor.title.fill(draft.title);
  await setDouyinDescription(page,draft.description);
  if (draft.coverPath) await setCover(page,draft.coverPath);
  await verify(page,draft);
  jobs.set(page,{title:draft.title,description:draft.description,editorURL:page.url(),attempted:false});
  return {ready:true};
}

async function verify(page,draft) {
  if (!official(page)) throw new Error('已离开抖音创作者中心。');
  const editor = fields(page), submit = page.getByRole('button',{name:'发布',exact:true});
  if (await editorText(editor.title) !== draft.title || await readDouyinDescription(page) !== comparable(draft.description) ||
      !await submit.isVisible() || !await submit.isEnabled()) throw new Error('请检查抖音编辑页的标题、描述和素材状态。');
  return submit;
}

async function prepare(page,draft) {
  draftFiles(draft);
  if (jobs.has(page) || preparing.has(page)) throw new Error('此编辑页已有发布任务。');
  if (!official(page) || new URL(page.url()).pathname !== '/creator-micro/home') throw new Error('请从已登录的抖音创作者首页准备发布。');
  preparing.add(page);
  try {
    const start = action(page,draft.kind);
    await start.waitFor({state:'visible',timeout:15000});
    await start.click();
    const upload = page.getByRole('button',{name:draft.kind==='image'?'上传图文':'上传视频',exact:true});
    await chooseFiles(page,upload,draft.files);
    return await finishEditor(page,draft);
  } finally { preparing.delete(page); }
}

// The session can let the user prepare again only when the publish button was never clicked.
const notSent = error => Object.assign(error instanceof Error ? error : new Error(String(error)),{submitted:false});

async function submit(page) {
  const job = jobs.get(page);
  if (job?.attempted) throw new Error('此抖音编辑页已提交过。');
  if (!job || job.editorURL!==page.url()) throw notSent(new Error('此抖音编辑页未准备好，请重新准备。'));
  let button;
  try { button = await verify(page,job); } catch (error) { throw notSent(error); }
  const done = page.getByText(/^(?:作品)?(?:发布成功|提交成功|已提交审核)[！!。]?$/).filter({visible:true});
  if (await done.count()) throw new Error('页面上已有提交结果，请在抖音作品管理中核对。');
  if (job.attempted) throw new Error('此抖音编辑页已提交过。');
  const observed = done.first().waitFor({state:'visible',timeout:30000}).then(()=>true,()=>false);
  job.attempted=true;
  try {
    await button.click({timeout:10000});
    if (!await observed || !official(page)) throw new Error();
  } catch {
    throw new Error('已点击抖音发布，尚未收到平台的成功确认，请先在作品管理核对。');
  }
  return {success:true,status:'submitted'};
}

export const douyin={loginURL,signedIn,prepare,submit};
