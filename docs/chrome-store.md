# Chrome 商店发布与自动更新

从 Chrome 应用商店安装拾帧的用户会由 Chrome 接收同一商店条目的后续版本。GitHub 解压版会在浏览器启动或打开弹窗时检查稳定版本，每 24 小时最多查询一次。发现更新时，可从弹窗打开对应发行页，解压 ZIP、替换原扩展目录的内容并在扩展管理页重新加载。切换到商店版需要首次从商店安装。两者使用不同的扩展 ID 时，已有下载记录和站点授权各自保存在原来的安装中。[Chrome 扩展分发说明](https://developer.chrome.com/docs/extensions/how-to/distribute)

## 首次建项

本仓库已备好可上传的[使用场景截图（1280×800）](store/screenshot-1280x800.png)、[宣传图（440×280）](store/promo-440x280.png)和[扩展图标（128×128）](../extension/icons/128.png)。隐私政策可填写[拾帧隐私说明](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md)。

1. 发布者用自己的 Google 账号注册 Chrome Web Store 开发者、完成注册费用与账户验证、启用两步验证，在后台确认公开联系信息。由发布者接受协议并决定发布地区和可见性。[注册说明](https://developer.chrome.com/docs/webstore/register)
2. 在开发者后台创建条目，上传对应稳定版的 `shizhen-版本.zip`。商店 API 用于更新已有条目。准备面向实际使用的介绍、128×128 图标、至少一张无私人内容的 1280×800 功能截图，并备好 440×280 宣传图。[首次发布](https://developer.chrome.com/docs/webstore/publish) · [图像规格](https://developer.chrome.com/docs/webstore/images)
3. 在隐私表单说明单一用途「识别并保存当前网页的媒体和附件」，逐项填写权限用途，提供公众可读的隐私政策网址及可联系的支持渠道。申报须覆盖用户点击后向来源站点、平台接口和 CDN 发出的请求，以及用于定位和去重的本地下载记录。发布者应核实实际表单与本次发行代码的一致性。[拾帧隐私说明](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md) · [隐私填写说明](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
4. 提交首版审核并确认以预期可见性发布。从后台记录 Publisher ID 和该条目的 32 字母扩展 ID。之后在同一条目递增版本。变更条目可见性后，先在后台用新的可见性发布一次。[商店 API 使用说明](https://developer.chrome.com/docs/webstore/using-api)

| 权限 | 可在隐私表单中说明的用途 |
| --- | --- |
| `activeTab`、`scripting` | 用户打开工具栏时识别当前页资源，为用户主动启用的网站加载快捷下载控件。 |
| `downloads` | 创建下载、查询本扩展发起的保存是否完成、确认文件是否仍在，并在文件夹中显示。 |
| `storage` | 保存站点设置、最近保存记录、去重标识和短期下载任务状态。 |
| `offscreen` | 后台处理音视频并把本地生成的文件交给 Chrome 下载。 |
| 内置站点与固定主机 | 在列入清单的社区页面显示下载控件，向 X 的帖子信息端点和哔哩哔哩端点解析对应帖子资源。 |
| 可选 HTTP/HTTPS 主机 | 文件链接和 CDN 主机因网站而异；用户需要读取该资源或开启指定站点的快捷下载时按来源申请。 |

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

- **试跑**。在 Actions → Chrome Web Store → Run workflow 填写已有稳定版标签，保留 `submit` 默认关闭。工作流验证该 ZIP 的 GitHub 构建证明、发布工作流路径、标签、源提交及压缩包内的清单版本。在开关关闭、尚未登记 Google 身份时也能试跑。
- **自动提交**。启用开关后，推送新版本标签。测试和 GitHub Release 成功后，同一条流水线调用商店流程，重新取回并验证刚发布的 ZIP，再上传同一文件并请求按当前可见性发布。审核通过后，商店分发给从该条目安装的用户。上传、受理审核、商店上线是三个不同状态。[发布行为](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish)
- **查看状态和恢复**。Actions 摘要会显示商店返回的状态。`PENDING_REVIEW` 表示正在审核。如果 GitHub Release 已成功而商店步骤失败，在开发者后台检查草稿及审核状态。需要重试时，手动运行工作流，选择对应**标签**作为运行 ref，填写相同标签并勾选 `submit`。也可用 `gh workflow run chrome-store.yml --ref v1.4.0 -f tag=v1.4.0 -f submit=true`，把版本替换为要重试的实际版本。相同版本已提交或已上线时，流程直接报告当前状态。遇到其他待审版本时，先在后台处理。单次传输中断且后台已有同版本草稿时，核对已上传文件后从后台继续或发布递增版本。
