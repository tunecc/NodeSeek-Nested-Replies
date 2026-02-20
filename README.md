# NodeSeek 楼中楼（NodeSeek Nested Replies）

一句话：把 NodeSeek 评论变成更清晰的楼中楼，跨页也能正确引用，回复更顺手。

## 参考代码来源
- 参考项目：
  1.https://github.com/deanhzed/NodeSeekThreads 
  （大部分是从这来的）
  2.https://github.com/zyronon/V2Next-script
  3.https://github.com/NodeSeekX/userscript




## 安装指南（新手版）
### 1. 安装脚本管理器
- Chrome / Edge：安装 `Tampermonkey` 扩展。
- Firefox：安装 `Tampermonkey` 或 `Violentmonkey` 扩展。
- Safari：安装 `Userscripts` 或可用的用户脚本扩展。

### 2. 安装本脚本
- 打开脚本管理器面板，选择“创建新脚本”。
- 删除默认模板，把 `nodeseek-threads-v1.6.user.js` 全部内容粘贴进去。
- 保存脚本，并确认脚本状态为“已启用”。

### 3. 打开 NodeSeek 验证
- 打开任意帖子页（`https://www.nodeseek.com/post-*`）。
- 刷新页面后，如果看到楼中楼样式和左侧彩条，说明安装成功。

### 4. 常用设置入口
- 点击浏览器扩展图标打开脚本管理器。
- 在脚本菜单里可调整：
  - 显示/隐藏签名栏
  - 跨页解析范围
  - 深层折叠开关

### 5. 常见问题（快速排查）
- 没效果：先确认脚本是“已启用”，再强制刷新页面。
- 菜单没出现：确认你在帖子页（`/post-*`）而不是首页。
- 仍无效：暂时关闭其他同类脚本，排除冲突后再逐个开启。

## 主打功能
- 自动楼中楼：按楼层引用和 `@用户` 关系自动整理回复层级。
- 跨页引用：自动加载其他分页被引用的楼层内容（作者、时间、正文）。
- 深层折叠：嵌套太深时自动折叠，减少长帖阅读压力。
- 彩条点击隐藏：点击左侧彩色边框可快速隐藏/展开单个楼层。
- 快速回复/引用：菜单中直接把“回复对象”或“引用内容”插入输入框。
- 菜单补全：跨页导入的评论也有可用操作菜单，不会出现“有按钮没反应”。
- 界面优化：卡片化层级、彩虹边框、骨架加载、提示弹窗。

## 可配置项（Tampermonkey 菜单）
- 显示/隐藏签名栏
- 设置跨页解析范围（全量 / 最近 N 页）
- 开启/关闭深层折叠

## 配图位（你可直接替换）
![图1-楼中楼效果](./images/01-threaded-view.png)
![图2-跨页引用加载](./images/02-cross-page-quote.png)
![图3-左侧彩条隐藏楼层](./images/03-stripe-toggle.png)
![图4-快速回复与引用](./images/04-quick-reply-quote.png)

