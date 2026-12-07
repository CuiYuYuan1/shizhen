<img src="docs/media/logo.svg" width="64" height="64" alt="">

# Shizhen 拾帧

**Save the image, video or attachment you’re looking at, directly from the page.** Downloads continue while you scroll. Open Recent Saves later to find the file on disk or revisit its source.

**[Download the Chrome extension](https://github.com/CuiYuYuan1/shizhen/releases/latest)** · [Watch the recorded demo](docs/media/download-demo.mp4) · [简体中文](README.md)

[![A recording of Shizhen saving a file from a page in Chrome](docs/media/download-demo.gif)](docs/media/download-demo.mp4)

## Install and try it

1. Use Chrome 122 or later. Under **Assets** on the release page, download the ZIP named `shizhen-<version>.zip` and extract it into a folder you intend to keep.
2. Open `chrome://extensions`, enable **Developer mode**, select **Load unpacked**, and choose the folder containing `manifest.json`. If you cloned the repository, select `extension/`.
3. Hover over an image or video on a supported page and click **↓ 下载** (Download). Alternatively, open Shizhen from Chrome’s toolbar. Saved files appear under **拾帧/** in your Chrome downloads folder.

For a first download, paste the address below into **粘贴链接或分享口令** (Paste link or share text) in the toolbar panel. Download the sample, open **最近保存** (Recent saves), then click **显示文件** (Show in folder). On macOS, select the file and press Space to preview it.

```text
https://raw.githubusercontent.com/CuiYuYuan1/shizhen/main/tests/fixtures/manual.pdf
```

## What you can save

| Source | Behavior |
| --- | --- |
| Images and galleries | Shizhen prefers the original or the largest identifiable copy of the same composition. On supported feeds, buttons also appear on newly loaded posts as you scroll. |
| Video | Save complete video files from supported sources. For supported Bilibili posts, Shizhen can combine separate video and audio tracks into one MP4. Results depend on the formats the site exposes and the codecs available in Chrome. |
| Audio and documents | Save audio, PDFs, Word documents, spreadsheets and other supported attachments. **本页资源 → 一键下载** (Page resources → Download all) skips items already saved. |

Supported sources include X, Bluesky, Reddit, Douyin, Xiaohongshu, Zhihu and Tieba. Support varies by media type and page. For other sites, open the toolbar panel and turn on **在此网站显示按钮** (Show buttons on this site). Chrome’s site-access controls take precedence. [Site-by-site guide in Chinese](docs/guide.zh-CN.md)

## Optional AI analysis

Choose **做同款** (Generate a creative prompt) beside a resource to preview the image or timestamped video frames. Pick a provider, then start the analysis. The workspace returns a prompt you can copy. The current GitHub release has a Chinese interface; the labels above match the controls you will see. [Image and video examples](docs/examples/README.md)

Downloads work without an AI account. Starting an analysis sends the selected material to the provider you choose. The extension can use an API key for OpenAI, Volcengine Ark or DeepSeek; available models and input types depend on the provider and account. ChatGPT account sign-in and reopening the original on disk from Recent Saves use the optional native connector. [Privacy and permissions](PRIVACY.md)

## Native connector on macOS and Windows

Install Node.js 24 or later and put the project source in a folder you intend to keep. From that folder, run the following command, substituting the actual location of the unpacked extension. Quote the path if it contains spaces.

```sh
node scripts/install-native.mjs --extension-dir "/path/to/unpacked/extension"
```

On Windows, use a Windows path in PowerShell. Check the printed extension ID against the ID shown in `chrome://extensions`. Rerun the installer after moving the project or Node. To uninstall, use `node scripts/install-native.mjs --uninstall`. [Connector installation, diagnostics and troubleshooting](docs/native-connector.en.md)

## Updates and feedback

To update a GitHub installation, replace the files in the same unpacked folder and click **Reload** in Chrome’s extension manager. The release panel links to new versions.

**Try one download and tell us how it went.** Include your Chrome version, where you clicked, and the result. Use a public sample and remove signed links or private account details before posting. [Trial feedback](https://github.com/CuiYuYuan1/shizhen/issues/new?template=trial.yml) · [Development guide](CONTRIBUTING.md) · [MIT license](LICENSE) · [Third-party notices](extension/vendor/SOURCE.md)
