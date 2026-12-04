import {mkdir,chmod} from 'node:fs/promises';
import {creatorProfile} from './platform.mjs';

export const creatorHomes = {
  douyin:'https://creator.douyin.com/creator-micro/home',
  kuaishou:'https://cp.kuaishou.com/profile'
};

// Load Playwright only when a platform window opens. Reading saved files for 做同款 uses the same
// connector and must keep working when the publishing runtime is not installed.
let playwright;
async function chromium() {
  try { playwright ??= await import('playwright'); }
  catch { throw new Error('发布功能需要 Playwright。请在拾帧源码目录运行 npm ci --omit=dev 后重试。'); }
  return playwright.chromium;
}

export async function openCreator(channel,headless) {
  if (!Object.hasOwn(creatorHomes,channel)) throw new Error('请选择有效的发布平台。');
  const profile = creatorProfile(channel);
  await mkdir(profile,{recursive:true,mode:0o700});
  if (process.platform !== 'win32') await chmod(profile,0o700);
  const browser = await chromium();
  let context;
  try {
    context = await browser.launchPersistentContext(profile,{channel:'chrome',headless,locale:'zh-CN',
      acceptDownloads:false,viewport:{width:1365,height:900},args:['--no-first-run']});
    const page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(15000);
    // The creator portal's anonymous Passport redirect can return 404. Its main site
    // provides the official sign-in dialog in the same dedicated browser profile.
    if (channel==='kuaishou' && !headless) {
      await page.goto('https://www.kuaishou.com/',{waitUntil:'domcontentloaded',timeout:45000});
      const login=page.getByRole('button',{name:/^立即\s*登录$/});
      if(await login.waitFor({state:'visible',timeout:7000}).then(()=>true,()=>false)) await login.click();
    } else {
      await page.goto(creatorHomes[channel],{waitUntil:'domcontentloaded',timeout:45000});
    }
    return {context,page};
  } catch (error) {
    await context?.close().catch(()=>{});
    if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(error.message)) throw new Error('该平台正在另一个拾帧窗口中使用，请先完成或关闭那个窗口。');
    if (/Chromium distribution 'chrome' is not found|chrome.*not found/i.test(error.message)) {
      throw new Error('未找到 Google Chrome。发布功能使用本机安装的 Google Chrome，请安装后重试。');
    }
    throw new Error('无法打开官方创作者中心，请检查本机 Google Chrome 和网络。');
  }
}
