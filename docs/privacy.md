# PatternMark 隐私政策

**最后更新：2026-11-25**

PatternMark（以下简称「本扩展」）是一个运行在 Chrome 里的英语学习工具。这份政策说明它保存什么、发送什么，以及你如何删除这些数据。

## 一句话总结

**默认情况下，本扩展不联网、不上传、不追踪。**所有数据只保存在你本机的浏览器里。只有当你自己在设置里填入第三方模型的 API Key 时，你选中的句子才会被发送到那家模型服务商。

## 本扩展保存的数据

以下数据全部写入 `chrome.storage.local`，只存在于你的设备上：

| 数据 | 内容 | 用途 |
|---|---|---|
| 单词记录 | 单词、所在句子、来源网址、页面标题、收录次数 | 单词本 |
| 句型记录 | 句型模板、说明、例句、译文 | 句型库 |
| 设置 | 功能开关、站点暂停列表、模型服务商与 API Key | 记住你的偏好 |

开发者无法读取这些数据：本扩展没有服务器，也没有把数据上传到任何地方的代码。

## 数据何时会离开你的设备

**只有一种情况**：你在「设置 → 翻译 / 句型模型」里把服务商从「模拟数据」改成了 DeepSeek / OpenAI / Ollama / 自定义地址，并填入 API Key。

此时，当你选中句子触发翻译时，本扩展会把**该句子的文本**和你设定的目标语言发送到你所配置的接口地址，API Key 作为请求的鉴权头一并发送。数据如何处理由该服务商的隐私政策决定，开发者不参与、也无法获取。

如果你保持默认的「模拟数据」，本扩展不会发起任何网络请求。

## 不收集的东西

- 不收集账号、邮箱、设备标识
- 不收集浏览历史（记录里只有你主动双击/选中的那一个页面地址）
- 无统计、无埋点、无广告、无第三方 SDK

## 权限说明

| 权限 | 为什么需要 |
|---|---|
| `storage` | 把单词本、句型库、设置保存在本机 |
| 页面访问权限（http/https/file） | 读取你双击的单词与选中的句子；把 `.pdf` 交给内置阅读器 |
| `webNavigation` | 判断当前导航是不是一个 PDF 文件 |
| `contextMenus` | 右键菜单存词/存句（Chrome 内置 PDF 查看器的兜底入口） |
| `clipboardRead` | 仅当你点击「剪贴板」按钮时，读取剪贴板内容以保存单词/句子 |

## 数据删除

- 在扩展弹窗「设置」里点「清空全部数据」，会删除单词本与句型库
- 卸载扩展会删除 `chrome.storage.local` 中的全部数据
- API Key 只保存在本机，可随时在设置里清空

## 儿童隐私

本扩展不面向 13 岁以下儿童，也不收集任何个人信息。

## 政策变更

如果本政策发生实质性变化，会更新本文档顶部的日期，并在仓库的提交记录中可见。

## 联系方式

通过 GitHub 仓库的 Issues 联系：<https://github.com/In9illusion/PatternMark/issues>

---

# Privacy Policy (English summary)

PatternMark stores your vocabulary, sentence patterns and settings **only** in `chrome.storage.local` on your device. By default it makes **no network requests**.

If — and only if — you configure a third-party model provider (DeepSeek, OpenAI, Ollama or a custom endpoint) and enter an API key, the sentence you select is sent to that endpoint together with your target language; the key is sent as an authentication header. The developer operates no server and has no access to this data.

No accounts, no analytics, no tracking, no ads, no third-party SDKs.

Permissions: `storage` (local data), host permissions (read the word you double-click), `webNavigation` (detect PDF navigation), `contextMenus` (save from the right-click menu), `clipboardRead` (only when you press the clipboard button).

Delete data by using "清空全部数据" in the popup settings or by uninstalling the extension.

Contact: <https://github.com/In9illusion/PatternMark/issues>
