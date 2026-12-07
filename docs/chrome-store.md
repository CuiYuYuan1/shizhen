# Chrome 商店发布与自动更新

首次上架审核通过后，从 Chrome 应用商店安装的用户会由 Chrome 接收同一商店条目的后续版本。GitHub 解压版会在浏览器启动或打开弹窗时检查稳定版本，每 24 小时最多查询一次。发现更新时，可从弹窗打开对应发行页，解压 ZIP、替换原扩展目录的内容并在扩展管理页重新加载。切换到商店版需要首次从商店安装。两者使用不同的扩展 ID 时，已有下载记录和站点授权各自保存在原来的安装中。[Chrome 扩展分发说明](https://developer.chrome.com/docs/extensions/how-to/distribute)

## 本次送审候选

审核对象是 `shizhen-store-版本号.zip`。它在清单中显示 `版本号 (Chrome Web Store)`。GitHub 用户使用的 `shizhen-版本号.zip` 包含不同的站点支持。商店候选排除 YouTube、Pornhub、其列出的媒体域名及项目原有的成人聚合站规则；网页快捷按钮、工具栏扫描、粘贴平台链接、直接媒体地址和后台读取都执行该限制。候选包不包含这两个平台的播放提取器。其他站点的公共播放资源能否下载仍取决于内容所有者的授权和站点条款。Google 将促成下载 YouTube 视频列为常见的下架或拒绝原因。发布者应检查其目标使用场景及所有剩余平台，商店审核结果以后台为准。[Google 禁止产品政策与常见拒绝原因](https://developer.chrome.com/docs/webstore/troubleshooting/#prohibited-products)

用 `python3 scripts/package.py --store` 构建本机候选。在仓库根目录对照 `dist/STORE-SHA256SUMS` 核验 ZIP。初审使用候选包、下面的隐私披露与无个人数据的截图。完成首审后，带商店身份的版本由 Chrome 自动更新。

## 商店条目文案

**名称**　拾帧 · 帖子媒体下载

**简介**　保存网页图片、视频、音频和文档，用 ChatGPT、火山或 DeepSeek 分析素材并生成创作提示词。

**详情**　拾帧帮助你保存和整理有权使用的网页素材。打开含素材的页面，在工具栏查看本页资源，选择要保存的图片、媒体或附件；也可以在已启用的页面通过资源旁的按钮操作。下载进度、原文件位置和来源可在浏览器内查看。

使用「做同款」时，可先在本机查看参考图和视频分镜，再选择服务商，发送所选素材生成可复制的创作提示词。API 模式使用你自己的 Key，网页版 ChatGPT 登录和最近文件回读使用可选的本机连接器。供应商的账户权限、用量和价格由各服务商决定。此商店版本的站点覆盖范围见上节。

**单一用途**　识别、保存并复用用户选择且有权使用的网页素材。

**支持**　[问题反馈](https://github.com/CuiYuYuan1/shizhen/issues) · [隐私政策](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md)

### English listing

**Summary**  Save webpage media and attachments, and turn selected reference images or video frames into prompts with your own AI provider.

**Description**  Open a page with reference material you have permission to save. Use the toolbar to review available assets, download a file, or find it again in Recent saves. For supported sites you can also save from the button beside an asset.

Open the workbench to inspect a reference image or a video storyboard locally. Starting analysis sends the selected material to the provider you choose; model availability and charges depend on that account. The optional desktop connector supports ChatGPT account sign-in and reopening an item from your saved files. This Store edition excludes YouTube and the restricted sites described above. [Support](https://github.com/CuiYuYuan1/shizhen/issues) · [Connector setup](native-connector.en.md)

## 首次建项

本仓库已备好可上传的[使用场景截图（1280×800）](store/screenshot-1280x800.png)、[视频分镜工作台截图（1280×800）](store/workbench-1280x800.png)、[宣传图（440×280）](store/promo-440x280.png)和[扩展图标（128×128）](../extension/icons/128.png)。隐私政策可填写[拾帧隐私说明](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md)。

1. 发布者用自己的 Google 账号注册 Chrome Web Store 开发者、完成注册费用与账户验证、启用两步验证，在后台确认公开联系信息。由发布者接受协议并决定发布地区和可见性。[注册说明](https://developer.chrome.com/docs/webstore/register)
2. 在开发者后台创建条目，上传对应的 `shizhen-store-版本号.zip`。商店 API 用于更新已有条目。准备面向实际使用的介绍、128×128 图标、至少一张无私人内容的 1280×800 功能截图，并备好 440×280 宣传图。[首次发布](https://developer.chrome.com/docs/webstore/publish) · [图像规格](https://developer.chrome.com/docs/webstore/images)
3. 在隐私表单说明单一用途「识别、保存并复用用户选择且有权使用的网页素材」，逐项填写权限用途，提供公众可读的隐私政策网址及可联系的支持渠道。申报须覆盖用户点击后向来源站点、平台接口和 CDN 发出的请求，以及用于定位和去重的本地下载记录。发布者应核实实际表单与本次发行代码的一致性。[拾帧隐私说明](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md) · [隐私填写说明](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
4. 在「提交审核」确认框选择发布时间。若本次只授权提审，取消审核通过后自动发布的勾选；审核通过后的待发布版本由发行人手动上线。从后台记录 Publisher ID 和该条目的 32 字母扩展 ID。之后在同一条目递增版本。变更条目可见性后，先在后台用新的可见性发布一次。[商店 API 使用说明](https://developer.chrome.com/docs/webstore/using-api)

| 权限 | 可在隐私表单中说明的用途 |
| --- | --- |
| `activeTab`、`scripting` | 用户打开工具栏时识别当前页资源，在已打开的页面按需补充快捷按钮。 |
| `downloads` | 创建下载、查询本扩展发起的保存是否完成、确认文件是否仍在，并在文件夹中显示。 |
| `storage` | 保存设置、最近保存记录、提示词记录、去重标识、当前会话的下载任务与用户配置的 API 凭据。 |
| `unlimitedStorage` | 较大资源和转换中间结果写入扩展本机私有文件系统。完成、失败或取消时释放临时文件。 |
| `nativeMessaging` | 用户选择网页版 ChatGPT 时与其安装的本机连接器通信；用户从最近保存选择素材时，通过对应连接器读取指定下载原件。 |
| `offscreen` | 后台处理音视频并把本地生成的文件交给 Chrome 下载。 |
| HTTP/HTTPS 网站权限与内容脚本 | 在 Chrome 授权的普通网页上自动显示快捷按钮。安装或更新时，后台对仍打开的顶层页面重新接入按钮，以便不中断当前播放。下载时按所选资源访问站点或 CDN，模型请求使用所选渠道的固定官方地址。 |

## 数据披露核对

| 数据 | 用途与传输 |
| --- | --- |
| 网站内容和浏览活动 | 当前页面、附件 URL、文件名和用户选择的图片、视频分镜、音频或文档。识别在本地进行；读取素材联系来源站点或 CDN。打开工具栏或处理特定帖子可能请求该平台的公开接口。最近记录只留在浏览器，用户可以清除。 |
| 用户生成内容 | 启动分析后将所选内容发送给用户选定的 OpenAI、火山方舟或 DeepSeek。用 OpenAI API 分析有音轨的视频还会发送提取的音频用作转写。生成结果记录在本机。 |
| 身份与认证信息 | 只有配置 API 或账号联接时才处理。API Key 供官方模型服务认证并暂存于 Chrome 会话；ChatGPT 授权凭据由本机连接器保存在系统用户目录，支持注销。 |
| 收集与用途 | 按代码在 Dashboard 如实申报网站内容、相关网页浏览记录和认证信息；用户主动选择的附件可能含其他敏感内容。区分本地处理、来源网站请求和用户同意的模型传输。仓库没有业务自建收集端点或广告分析脚本。 |

提交人须在自己的发布者账号确认数据使用承诺、个人身份资料（账号标识及 OpenAI 提供时的邮箱）、公开联系方式和受众分级。发布状态依据 Google 回执，ZIP 生成或本地验收都不会改变该状态。[隐私表单](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) · [单一用途和最小权限](https://developer.chrome.com/docs/webstore/program-policies/policies)

**审核人员复现**　在本地或公开自有网页放置一张自制图片与一份 PDF。在扩展工具栏中扫描并下载，检查最近保存与打开文件夹，再选择图片打开「做同款」。预览在本机进行；如需体验模型请求，请使用有测试授权的账户，并在提交工单的私密测试说明内提供必要信息。切勿在公开仓库填写账户或 Key。

## GitHub Actions 身份与开关

在 Google Cloud 项目启用 Chrome Web Store API、IAM Service Account Credentials API 和 Security Token Service，创建专用服务账号。在 Chrome 商店开发者后台的 Account 中关联该服务账号邮箱。此关联授予它管理该发布者名下条目的能力。[商店服务账号](https://developer.chrome.com/docs/webstore/service-accounts)

为 GitHub Actions 建立 Workload Identity Pool 和 OIDC Provider，issuer 为 `https://token.actions.githubusercontent.com`。将 `google.subject` 映射到 `assertion.sub`，将 `attribute.repository_id` 映射到 `assertion.repository_id`。在 Provider 上用下列 CEL 条件限定仓库和发布标签，将尖括号占位符替换为自己的 GitHub 数字 ID。在该服务账号上，仅向该池的 `principalSet://iam.googleapis.com/projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/<POOL_ID>/attribute.repository_id/<REPOSITORY_ID>` 授予 `roles/iam.workloadIdentityUser`。限制谁可以创建或移动该仓库的 `v*` 标签。工作流用这些身份换取含 `chromewebstore` scope 的短期访问令牌。[Google Cloud 配置说明](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) · [Google 的 GitHub 身份验证动作](https://github.com/google-github-actions/auth)

```text
assertion.repository_owner_id == '<OWNER_ID>' &&
assertion.repository_id == '<REPOSITORY_ID>' &&
assertion.ref.startsWith('refs/tags/v')
```

在仓库 Settings → Secrets and variables → Actions → Variables 配置下列变量。

| 变量 | 值 |
| --- | --- |
| `CWS_IDENTITY_PROVIDER` | 完整资源名 `projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/<POOL_ID>/providers/<PROVIDER_ID>` |
| `CWS_SERVICE_ACCOUNT` | 关联的服务账号邮箱 |
| `CWS_PUBLISHER_ID` | 商店开发者后台的 Publisher ID |
| `CWS_ITEM_ID` | 拾帧商店条目的扩展 ID |
| `CHROME_STORE_PUBLISH` | 填 `true` 启用后续自动提审。初始留空可先验证 GitHub 包。 |

## 试跑、发布和重试

- **试跑**。在 Actions → Chrome Web Store → Run workflow 填写已有稳定版标签，保留 `submit` 默认关闭。工作流只接受已经包含商店专用 ZIP 的发行标签。工作流验证该 ZIP 的 GitHub 构建证明、发布工作流路径、标签、源提交及压缩包内的清单版本。在开关关闭、尚未登记 Google 身份时也能试跑。
- **自动提交**。启用开关后，推送新版本标签。测试和 GitHub Release 成功后，同一条流水线调用商店流程，重新取回并验证刚发布的商店专用 ZIP，再上传同一文件并请求按当前可见性发布。此自动发布流程使用 `DEFAULT_PUBLISH`，Google 审核通过后即上线，商店分发给从该条目安装的用户。上传、受理审核、商店上线是三个不同状态。[发布行为](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish)
- **查看状态和恢复**。Actions 摘要会显示商店返回的状态。`PENDING_REVIEW` 表示正在审核。如果 GitHub Release 已成功而商店步骤失败，在开发者后台检查草稿及审核状态。需要重试时，手动运行工作流，选择对应**标签**作为运行 ref，填写相同标签并勾选 `submit`。也可用 `gh workflow run chrome-store.yml --ref vX.Y.Z -f tag=vX.Y.Z -f submit=true`，把版本替换为要重试的实际版本。相同版本已提交或已上线时，流程直接报告当前状态。遇到其他待审版本时，先在后台处理。单次传输中断且后台已有同版本草稿时，核对已上传文件后从后台继续或发布递增版本。
