# 安装可选的本机连接器

[English guide](https://github.com/CuiYuYuan1/shizhen/blob/main/docs/native-connector.en.md)

普通下载和 API Key 模式可直接在浏览器使用。网页版 ChatGPT 套餐登录，以及从「最近保存」自动读取本机原件，需要连接器。支持 macOS 和 Windows 的 Google Chrome。

1. 安装 [Node.js 24 或更新版本](https://nodejs.org/en/download)。在终端运行 `node --version` 确认版本。
2. 使用 v1.14.2 时，请下载[同版本完整源码 ZIP](https://github.com/CuiYuYuan1/shizhen/archive/refs/tags/v1.14.2.zip)。该版首次发布的独立连接器包缺少启动文件，安装检查通过后仍会断开。解压到准备长期保留的目录，在包含 `scripts/` 的根目录打开终端。v1.14.1 也使用对应的源码包，其安装器没有 `--check`。其他版本请按发行说明选择对应的连接器包。[GitHub Releases](https://github.com/CuiYuYuan1/shizhen/releases)
3. 在 `chrome://extensions` 开启「开发者模式」，找到「拾帧」，复制 32 个小写字母的 ID。将下面的 `YOUR_EXTENSION_ID` 换成这个值。命令仅在当前系统用户下注册，无需管理员权限或 npm 安装。

```sh
node scripts/install-native.mjs --extension-id YOUR_EXTENSION_ID
node scripts/install-native.mjs --check --extension-id YOUR_EXTENSION_ID
```

「已核对」表示 Chrome 的注册位置、允许的扩展 ID 和启动文件均与当前安装匹配。打开拾帧工作台，在「网页版 → ChatGPT」中点「重新检测」可以验证浏览器与连接器的实际通信。同一 Chrome 用户内，这两个连接器名称各自只注册一个扩展 ID；切换商店版、源码版或解压版时，请为实际要使用的那一份重新注册。只安装账号连接器时在两条命令后都加 `--chatgpt`，只读取已保存文件时都加 `--publisher`。

| 情况 | 如何恢复 |
| --- | --- |
| 刚解压的扩展与连接器不匹配 | 以 Chrome 实际显示的 ID 重新注册。用源码 `extension/` 安装时，可以省略 ID；还可用 `--extension-dir "实际加载的目录"` 自动计算。 |
| 移动了解压目录、更换了 Node.js 或换了扩展安装渠道 | 在准备长期保留的目录重新运行上面的安装和核对命令。 |
| Windows 提示连接器正在运行 | 关闭工作台或退出 Chrome，然后重试。 |
| 检测成功，登录时提示套餐不符合资格 | 连接已建立。按 OpenAI 授权页说明处理账号，或在「API」标签使用相应供应商的 Key。 |

要移除当前用户的注册，运行 `node scripts/install-native.mjs --uninstall --extension-id YOUR_EXTENSION_ID`。如需移除 ChatGPT 授权，请先在工作台断开账号。下载到磁盘的媒体文件由你自行管理。[隐私说明](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md)
