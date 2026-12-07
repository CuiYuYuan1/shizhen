<img src="docs/media/logo.svg" width="64" height="64" alt="">

# 拾帧 Shizhen

**在网页上看到想留的图片、视频或附件，点它旁边的下载按钮。** 继续刷帖子时，下载会在后台进行。过几天想找回素材，打开「最近保存」，既能定位本地文件，也能回到来源。

**[下载 Chrome 扩展](https://github.com/CuiYuYuan1/shizhen/releases/latest)** · [观看实际操作](docs/media/download-demo.mp4) · [English](README.en.md)

[![在 Chrome 中从网页保存素材的实际操作画面，点击观看演示](docs/media/download-demo.gif)](docs/media/download-demo.mp4)

## 安装与使用

1. 在发行页的 **Assets** 下载 `shizhen-版本号.zip`，解压到一个准备长期保留的目录。
2. 用 Chrome 122 或更新版本打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹。
3. 打开支持的帖子，把鼠标移到图片或视频上，点 **↓ 下载**。也可在工具栏里查看「本页资源」。文件保存在 Chrome 下载目录下的 **拾帧/**。

在工具栏弹窗顶部点 **English** 或 **中文**，可以切换弹窗和网页快捷按钮的语言。下次打开时会记住你的选择。

**第一次可以用项目自带的 PDF 试一下。** 复制下面的地址，在拾帧工具栏里展开「粘贴链接或分享口令」，粘贴并下载。然后进入「最近保存 → 显示文件」。在 Mac 上选中文件后，按空格即可预览。

```text
https://raw.githubusercontent.com/CuiYuYuan1/shizhen/main/tests/fixtures/manual.pdf
```

## 什么时候用得上

| 你正在做的事 | 拾帧能做什么 |
| --- | --- |
| 从社区时间线收集参考图 | 在 X、知乎、贴吧等页面继续向下浏览时，快捷按钮会随新内容出现。下载时优先选择网站提供的原图，或可识别的同一画面的最大尺寸。 |
| 整理一个页面里的附件 | 音频、PDF、Word、Excel 等文件可逐项保存。「本页资源 → 一键下载」会跳过已经保存的条目。 |
| 保存视频给本机播放器 | 在支持的来源选择完整视频。对于支持的 B 站投稿，拾帧可以把分开的画面和音轨合成一个 MP4；实际格式取决于来源和 Chrome 的编解码能力。 |
| 根据参考素材写创作提示词 | 选择「做同款」，先预览图片或视频分镜，再选择渠道开始分析，最后复制提示词。[图片与视频示例](docs/examples/README.md) |

普通下载只需浏览器。AI 分析由你启动，所选供应商会收到此次使用的素材。网页版 ChatGPT 登录、从最近保存读取磁盘原件等操作需要本机连接器。[权限与隐私](PRIVACY.md) · [安装和检查连接器](docs/native-connector.md) · [使用手册](docs/guide.zh-CN.md)

**参与试用**　用上面的公开 PDF 或一张有权保存的图片试一次。成功或卡住都可以告诉我们。请带上 Chrome 版本、你点的入口和实际结果，公开反馈中不要放带签名的下载地址。[写一条试用反馈](https://github.com/CuiYuYuan1/shizhen/issues/new?template=trial.yml)

[完整使用手册与站点范围](docs/guide.zh-CN.md) · [发行记录](https://github.com/CuiYuYuan1/shizhen/releases) · [参与开发](CONTRIBUTING.md) · [MIT 许可证](LICENSE) · [第三方组件](extension/vendor/SOURCE.md)
