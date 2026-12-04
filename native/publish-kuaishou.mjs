import {stat} from 'node:fs/promises';
import {extname,isAbsolute} from 'node:path';

const origin = 'https://cp.kuaishou.com';
const editorPath = '/article/publish/video';
const pictureTypes = new Set(['.png','.jpg','.jpeg','.webp']);
const videoTypes = new Set('.mp4 .mov .flv .f4v .webm .mkv .rm .rmvb .m4v .3gp .3g2 .wmv .avi .asf .mpg .mpeg .ts'.split(' '));
const jobs = new WeakMap();

function official(page) {
  const url = new URL(page.url());
  return url.origin === origin && !url.username && !url.password ? url : null;
}

async function signedIn(page) {
  const url = official(page);
  if (!url || !['/profile',editorPath].includes(url.pathname)) return false;
  const marker = url.pathname === editorPath ? page.getByRole('tab',{name:'上传图文',exact:true}) :
    page.getByText('新的创作',{exact:true});
  await marker.or(page.getByText('立即登录',{exact:true})).filter({visible:true}).first()
    .waitFor({state:'visible',timeout:8000}).catch(()=>{});
  return marker.isVisible();
}

async function checkFile(file, image) {
  if (typeof file !== 'string' || !isAbsolute(file)) throw new Error('快手需要本机文件的完整路径。');
  if (image && !pictureTypes.has(extname(file).toLowerCase())) throw new Error('快手图文支持 PNG、JPG、JPEG 和 WebP。');
  if (!image && !videoTypes.has(extname(file).toLowerCase())) throw new Error('请选择快手支持的视频文件，例如 MP4 或 MOV。');
  const info = await stat(file);
  if (!info.isFile() || !info.size) throw new Error('所选快手素材为空或不是文件。');
  if (info.size > (image ? 15 * 1024 ** 2 : 12 * 1024 ** 3)) {
    throw new Error(image ? '快手单张图片最大 15 MB。' : '快手单个视频最大 12 GB。');
  }
}

async function openUpload(page,draft) {
  const image = draft.kind === 'image';
  if (!image && draft.kind !== 'video') throw new Error('快手支持图文或视频作品。');
  if (!Array.isArray(draft.files) || !draft.files.length || draft.files.length > (image ? 31 : 1)) {
    throw new Error(image ? '快手图文每篇支持 1 至 31 张图片。' : '快手每篇视频作品需要一个视频。');
  }
  for (const file of draft.files) await checkFile(file,image);
  const url = official(page);
  if (!url) throw new Error('请先在快手官方创作者中心登录。');
  const name = image ? '上传图文' : '上传视频';
  if (url.pathname !== editorPath) await page.goto(origin+editorPath+'?tabType='+(image?'2':'1'),{waitUntil:'domcontentloaded'});
  const tab = page.getByRole('tab',{name,exact:true});
  await tab.waitFor({state:'visible',timeout:15000}).catch(()=>{throw new Error('请先登录快手创作者服务平台，再准备作品。');});
  if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
  const panel = page.getByRole('tabpanel',{name,exact:true});
  await panel.waitFor({state:'visible',timeout:8000});
  const fileInput = panel.locator('input[type=file]');
  // Check the initial upload control too: replacing files in an existing draft is destructive.
  await panel.getByRole('button',{name:image?'上传图片':'上传视频',exact:true}).waitFor({state:'visible',timeout:5000})
    .catch(()=>{throw new Error('快手编辑器里已有作品，请先处理该草稿，再准备新作品。');});
  if (official(page)?.pathname !== editorPath || await fileInput.count() !== 1) throw new Error('未能确定快手官方素材上传控件。');
  const handle = await fileInput.elementHandle();
  try { await handle.setInputFiles(draft.files); } finally { await handle.dispose(); }
  return panel;
}

function draftFields(panel) {
  return {
    title:panel.getByRole('textbox',{name:/标题/}).or(panel.getByPlaceholder(/标题/))
      .or(panel.locator('[contenteditable=true][data-placeholder*="标题"]')).filter({visible:true}),
    description:panel.getByRole('textbox',{name:/描述|正文/}).or(panel.getByPlaceholder(/描述|正文/))
      .or(panel.locator('[contenteditable=true][data-placeholder*="描述"],[contenteditable=true][data-placeholder*="正文"]')).filter({visible:true})
  };
}

async function fieldText(locator) {
  return locator.evaluate(el=>typeof el.value==='string'?el.value:el.innerText);
}

async function verify(page,job) {
  if (official(page)?.pathname !== editorPath || page.url() !== job.url) throw new Error('快手编辑页已切换，请重新准备作品。');
  const {title,description} = draftFields(job.panel);
  if (await title.count() !== 1 || await description.count() !== 1 ||
      await fieldText(title) !== job.title || (await fieldText(description)).trim() !== job.description.trim()) {
    throw new Error('快手作品标题或描述已变更，请重新核对草稿。');
  }
  const submit = job.panel.getByRole('button',{name:'发布',exact:true});
  if (await submit.count()!==1 || !await submit.isVisible() || !await submit.isEnabled()) {
    throw new Error('快手尚未准备好发布，请查看上传进度与表单提示。');
  }
  return submit;
}

async function prepare(page,draft) {
  if (jobs.has(page)) throw new Error('该快手编辑页已有发布任务。');
  if (!draft || typeof draft.title!=='string' || typeof draft.description!=='string') throw new Error('请填写快手标题和描述。');
  if (draft.coverPath) throw new Error('此快手作品请使用平台默认封面；如需自定义封面，请在官方编辑器选择。');
  const job = {title:draft.title,description:draft.description};
  jobs.set(page,job);
  try {
    job.panel = await openUpload(page,draft);
    job.url = page.url();
    const {title,description} = draftFields(job.panel);
    await description.waitFor({state:'visible',timeout:90000}).catch(()=>{throw new Error('快手未打开作品描述编辑器，请查看上传结果。');});
    if (official(page)?.pathname !== editorPath || await title.count() !== 1 || await description.count() !== 1) {
      throw new Error('当前快手编辑页未提供可确认的标题、描述输入框。');
    }
    await title.fill(job.title);
    await description.fill(job.description);
    await verify(page,job);
    job.ready = true;
    return {ready:true};
  } catch(error) {
    jobs.delete(page);
    throw error;
  }
}

// The session can let the user prepare again only when the publish button was never clicked.
const notSent = error => Object.assign(error instanceof Error ? error : new Error(String(error)),{submitted:false});

async function submit(page) {
  const job = jobs.get(page);
  if (!job) throw notSent(new Error('快手草稿尚未准备好，请重新准备。'));
  if (job.attempted || !job.ready) throw new Error('快手草稿尚未准备好或已提交过。');
  job.ready = false;
  let button;
  try { button = await verify(page,job); } catch (error) { throw notSent(error); }
  const success = page.getByText(/^(?:作品)?(?:发布成功|已提交审核)[！!。]?$/).filter({visible:true});
  if (await success.count()) throw new Error('快手页面已有发布结果，请先在作品管理中核对。');
  job.attempted = true;
  await button.click({timeout:10000});
  await success.first().waitFor({state:'visible',timeout:30000}).catch(()=>{
    throw new Error('已点击快手发布，尚未收到平台的明确确认，请在作品管理核对。');
  });
  if (!official(page)) throw new Error('快手发布结果待确认，请在作品管理核对。');
  return {success:true};
}

export const kuaishou = {loginURL:origin+'/profile',signedIn,prepare,submit};
