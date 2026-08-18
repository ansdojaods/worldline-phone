# 世界通讯 · 小手机

一个只做通讯的 SillyTavern 浏览器扩展。它把好友请求、角色消息、角色私有记忆和正文注入放进一台紧凑的小手机里，不包含世界演算、日历、舆情、朋友圈或独立社交平台。

## 功能

- 添加当前角色或手动创建联系人。
- 好友请求不会即时成功，由下一段 AI 正文完成后的后台同步决定接受、等待或拒绝。
- 手机消息先进入待同步状态；默认等正文结束后再生成角色回复。
- “立即同步”按钮可以不等待下一段正文，手动处理当前待办。
- 每个联系人维护独立的角色记忆，包括正文、通讯、关系、约定和偏好。
- 通讯与记忆可注入主正文，并明确区分“角色说过/记得”与“客观上已经发生”。
- 通讯生态可按联系人选择现代、书信、超自然、未来、低技术或自动判断。手机 UI 不会强行把古代或奇幻世界改成现代即时通讯。
- 当前聊天的数据保存在 `chatMetadata.worldline_phone_v1`，不同聊天互不共享。

## 更新时序

```text
发送好友请求或手机消息
        |
        v
进入当前聊天的待同步队列
        |
        +---- 下一段 AI 正文完成 ----+
        |                            |
        +---- 点击“立即同步” --------+
                                     v
                         一次后台结构化生成
                                     |
                    好友状态 / 回复 / 角色记忆
                                     |
                         刷新下一轮正文注入
```

后台生成不会新增主聊天楼层。失败时保留待办，切换聊天后旧请求的结果不会写进新聊天。

## 安装

在 SillyTavern 扩展管理器中选择“安装扩展”，粘贴：

```text
https://github.com/ansdojaods/worldline-phone
```

刷新 SillyTavern 后，页面右下角会出现手机入口。

手动安装时，把仓库放到：

```text
SillyTavern/data/<用户>/extensions/worldline-phone/
```

确保该目录下直接存在 `manifest.json`、`index.js`、`core.js` 和 `style.css`。

## 使用

1. 打开右下角手机。
2. 在“联系人”中添加当前角色或填写新联系人资料。
3. 继续生成一段正文，好友请求会在正文完成后同步；也可点击“立即同步”。
4. 联系建立后发送手机消息。消息默认等下一段正文结束后再由角色回复。
5. 在“记忆”中查看或删除角色私有记忆。
6. 在“设置”中控制自动同步、主动消息和正文注入。

## 数据与隐私

- 联系人、消息和角色记忆保存在当前聊天 metadata 中。
- 扩展设置保存在 SillyTavern 的扩展设置中。
- 不保存或复制 API Key；后台生成使用当前 SillyTavern 连接。
- 模型输出以纯文本渲染，不作为 HTML 执行。
- 每段会话和记忆都有数量上限，避免聊天文件无限增长。

## 兼容性

目标版本：SillyTavern 1.18.0 或更新版本。

运行时依赖：

| 能力 | 来源 | 用途 | 降级 |
| --- | --- | --- | --- |
| `SillyTavern.getContext()` | SillyTavern 宿主 | 状态、事件、设置和聊天 metadata | 缺失时不初始化 |
| `setExtensionPrompt` | SillyTavern 宿主上下文 | 正文注入 | 缺失时手机仍可显示，但不注入 |
| `generateRaw` | SillyTavern 宿主上下文 | 结构化后台同步 | 回退到 `generateQuietPrompt` |
| `generateQuietPrompt` | SillyTavern 宿主上下文 | 兼容后台同步 | 两者都缺失时保留待办并报错 |

精确接口依据：SillyTavern 1.18.0 官方源码 commit `51ad27fb86d39a3daca3adaa970375c9670c12df`，包括 `public/script.js` 的 `setExtensionPrompt`、`GenerateRawParams`、`JsonSchema` 与 `public/scripts/events.js` 的事件常量。静态检查不能代替实际安装后的事件时序、设置持久化和生成接口验收。

## 开发

需要 Node.js 20 或更新版本：

```bash
npm run check
npm test
```

离线交互预览：

```bash
npx http-server .
```

然后打开 `preview.html`。预览使用确定性模拟上下文，不代表真实 SillyTavern 运行时已经通过验收。

## 设计参考与版权边界

- [world-backstage](https://github.com/h675786161-prog/world-backstage)（MIT）用于理解“通讯记录不是客观事实”“角色知识边界”和“正文后统一结算”的产品思路。本项目重新实现了独立、精简的数据模型与代码。
- [yuzuki-phone](https://github.com/gaigai315/yuzuki-phone)只作为用户提供的“小手机产品形态”参考。其 README 禁止二改发布、抄袭核心逻辑和 UI；本项目没有复制其源码、图片、主题、专属布局或资源。

## 当前边界

- 未在你的真实 SillyTavern 实例中安装或运行，因此真实事件时序、模型兼容性和主题冲突仍需一次运行时验收。
- 角色记忆是通讯用途的轻量摘要，不是完整世界数据库，也不跨聊天共享。
- 模型是否严格遵守知识边界仍取决于当前模型能力；扩展会用结构化提示、状态校验和注入规则降低偏差。

## License

MIT
