# 山间日出 · Sunrise study

用同一幅原创风景测试图片和视频的「做同款」。两份输入都包含在仓库里，可以保存到本机后选用。它们适用仓库的 [MIT 许可证](../../LICENSE)。

| 输入素材 | 文件规格 | 可观察的细节 |
| --- | --- | --- |
| [日出静帧 PNG](sunrise.png) | 960 × 640，横幅 3∶2 | 太阳在画面右上区域，前景山坡铺有弯曲的细线。 |
| [日出短片 MP4](sunrise.mp4) | 960 × 640，6 秒，24 fps，H.264，无音轨 | 太阳向上、略向右移动。山坡的细微位移呈现前后景的层次。 |

在拾帧的「做同款」工作台选取素材，或在网页素材上直接点「做同款」。短片会先在本机抽帧。展开分镜，可以对照太阳在 0.50、1.50、2.50、3.50、4.50、5.50 秒的位置。需要生成自己的提示词时，再选择渠道和模型并发起分析。

![拾帧工作台中展开的六个取样画面](video-workbench.png)

## 提示词示例

以下两段是随演示素材编写的参考答案，便于比较模型有无看清构图、颜色与动作。工作台截图记录了扩展实际准备素材的过程。录制时没有调用外部模型。

**静帧**

> 创作一幅 3∶2 横幅风景版画。淡杏色的天空占据画面上半部分，右侧悬着一轮陶土橙色的圆日，圆内有细密的水平刻线。山脊从远处的暖褐色，过渡到灰绿色、蓝绿色，近处为深松绿色。前景的浅绿曲线顺着坡面起伏，疏密略有变化。整个画面保留细小纸张颗粒，色面干净，无文字或边框。

**六秒短片**

> 用一个连续的六秒横向全景镜头呈现同一幅版画风景，画幅 3∶2。起始时，橙色太阳靠近右侧远山；随后匀速向上、略向右移动，结束时太阳与山脊之间的间隙增大。保持太阳的圆形和水平刻线，前景等高线随坡面轻微横移。维持由暖褐到深绿的山层、淡杏色天空和纸面质感。全程无切镜、无字幕，保持静音。

[查看真实操作录屏](../media/download-demo.mp4) · [中文字幕](../media/download-demo.zh-CN.srt) · [English captions](../media/download-demo.en.srt) · [查看图片工作台截图](image-workbench.png)

## Try it in English

Download the [still image](sunrise.png) or the [six-second clip](sunrise.mp4). Open the workbench with **做同款** (Recreate) and choose a file, or click the button beside media on a page where it is enabled. The clip yields six local samples at half-second offsets from 0.5 through 5.5 seconds. Use **展开** (Expand) to compare them. Starting a model analysis is a separate action.

The example still prompt calls for a landscape-format print with an orange, horizontally hatched sun, layers of muted green hills and curved lines on the foreground slopes. The video prompt adds a continuous six-second shot, the sun moving upward and slightly right, small shifts in the foreground, and silence. These are editorial examples. The recording shows actual browser actions and local storyboard preparation.
