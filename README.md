# 表盘倒计时 (Dial Countdown) · Cinnamon Applet

Linux Mint / Cinnamon 面板小程序：表盘状倒计时，滑动指针设定时间。

![预览](preview.png)

## 安装

```bash
mkdir -p ~/.local/share/cinnamon/applets
cp -r dial-countdown@aug ~/.local/share/cinnamon/applets/
```

然后「系统设置 → 小程序 → +」添加「表盘倒计时」，或重启 Cinnamon（`cinnamon --replace`）。

## 用法

点击面板图标弹出表盘：

| 操作 | 效果 |
|---|---|
| 滑动鼠标 | 指针跟随，一圈 = 60 分钟，大刻度 5 分钟 |
| 左键 | 开始 / 暂停（走完后再点 = 归零） |
| 右键 | 归零 |
| 滚轮 | ±1 分钟（支持平滑滚动） |
| 面板文字 | 启动后实时剩余 mm:ss；到点弹通知 + 提示音（菜单内可关） |
| 语言 | 菜单底部「Language / 语言」循环切换 Auto / English / 中文，也可在小程序设置对话框中选择，持久化保存 |

## 测试

绘制逻辑在 `DialPaint.js`（纯 cairo，不依赖 Cinnamon UI），与 applet 共用同一份代码。
离线渲染冒烟测试输出各状态 PNG 到 `/tmp/dialtest/`：

```bash
cjs test.js
```

## 目录结构

```
dial-countdown@aug/
├── metadata.json    # applet 元数据
├── applet.js        # 面板交互、计时、菜单
├── DialPaint.js     # 表盘绘制（纯 cairo，可独立测试）
├── test.js          # 离线渲染冒烟测试（cjs 运行）
├── settings-schema.json
└── stylesheet.css
```

## 许可

MIT
