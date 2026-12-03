# 参与拾帧开发

开发环境使用 Node.js 24、Python 3、FFmpeg（含 ffprobe）和 Playwright Chromium。运行下列命令安装测试依赖、执行检查并生成可加载的 ZIP。

```sh
npm ci --ignore-scripts
npx --no-install playwright install chromium
npm test
npm run package
```

在 Linux 上，缺少系统库时可使用 `npx --no-install playwright install --with-deps chromium`。从源码试用时，在 Chrome 扩展管理页加载 `extension/`。浏览器用例使用临时配置和生成的示例文件。

## 从哪里改

| 希望增加的能力 | 相关实现 | 验证起点 |
| --- | --- | --- |
| 新社区的帖子媒体 | `extension/detect.js` 识别页面和帖子，`extension/inline-target.js` 和 `inline-source.js` 将点击的元素与来源匹配 | `tests/detect.mjs`、`tests/inline-target-feed.mjs`；覆盖时间线有多个帖子的情况 |
| 新文件类型 | `extension/link-formats.js` 识别链接和格式，`extension/resource.js` 校验文档和音频内容 | `tests/resource-export.mjs`；提供可公开的有效样本和一个类型错误的样本 |
| 下载后的操作 | `extension/history.js` 管理本地记录，`extension/popup.js` 和 `inline.js` 提供用户入口 | `tests/history.mjs`、`tests/inline-browser.mjs`；检查工具栏与网页按钮是否一致 |

可用 `node --test tests/history.mjs` 这样的命令运行单组检查。新增能力应延续按来源授权、本地处理的方式。界面组件和媒体处理代码随 ZIP 发布。

报告站点兼容性时，请说明 Chrome 版本、入口（时间线、单帖、附件链接或工具栏）、预期结果和实际结果，附一个允许公开访问的例子。[提交反馈](https://github.com/CuiYuYuan1/shizhen/issues)
