// 表盘倒计时 Cinnamon applet
// 交互：面板显示剩余时间；点击面板图标弹出表盘；
//       空闲时滑动鼠标设定时间（一圈 60 分钟），左键开始/暂停，
//       右键归零，滚轮 ±1 分钟；到点播放提示音并弹通知。
// 绘制逻辑在 DialPaint.js，与 test.js 离线渲染冒烟测试共用同一份代码。

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;

const UUID = "dial-countdown@aug";
const Settings = imports.ui.settings;

// 文案表：手动语言切换需绕开进程级 locale，故不用 gettext
const STRINGS = {
    en: {
        tooltip: "Dial countdown: slide the hand to set the time, click to start/pause, right-click to reset",
        start: "Start",
        pause: "Pause",
        reset: "Reset",
        sound: "Sound alert",
        on: "on",
        off: "off",
        finishedTitle: "Countdown finished",
        finishedBody: "Time is up!",
        timeUp: "Time is up",
        hintSet: "Slide the hand to set the time",
        hintStart: "Click to start · scroll to adjust",
        hintReset: "Right-click to reset"
    },
    zh_CN: {
        tooltip: "表盘倒计时：滑动指针设定时间，点击开始/暂停，右键归零",
        start: "开始",
        pause: "暂停",
        reset: "归零",
        sound: "声音提示",
        on: "开",
        off: "关",
        finishedTitle: "倒计时结束",
        finishedBody: "时间到！",
        timeUp: "时间到",
        hintSet: "滑动指针设定时间",
        hintStart: "点击开始 · 滚轮微调",
        hintReset: "右键归零"
    }
};

// 引入同目录绘制模块（本机 xlet 惯用法：appletMeta[uuid].path）
const APPLET_PATH = imports.ui.appletManager.appletMeta[UUID].path;
imports.searchPath.unshift(APPLET_PATH);
const DialPaint = imports.DialPaint;

const MIN_PER_REV = DialPaint.MIN_PER_REV;   // 表盘一圈 = 60 分钟
const DIAL_SIZE = 240;                       // 表盘逻辑尺寸（乘 ui_scale）
const AREA_W = 256;                          // 画布逻辑宽度：弹窗定宽 304 的内容行
const TICK_MS = 250;

class DialCountdownApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.metadata = metadata;

        this.settings = new Settings.AppletSettings(this, UUID, instance_id);
        this.settings.bindProperty(Settings.BindingDirection.IN, "soundOn", "soundOn", null);
        this._applyLang();

        // 样式表不会随 applet 自动挂载（get_stylesheets 里没有），手动加载；
        // 其中 min-width:0 覆盖主题 .menu 的 15em，否则弹窗被撑宽、表盘偏左
        try {
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            theme.load_stylesheet(this.metadata.path + "/stylesheet.css");
        } catch (e) {
            global.logError("dial-countdown stylesheet: " + e);
        }

        this._total = 0;       // 目标时长（秒）
        this._remaining = 0;   // 剩余（秒）
        this._running = false;
        this._paused = false;
        this._tickId = 0;
        this._lastT = 0;
        this._scrollAcc = 0;   // 平滑滚动增量累积
        this._alertTimer = 0;  // 到点重复响铃
        this._alertCount = 0;

        this.set_applet_tooltip(this.tr("tooltip"));
        this.set_applet_icon_path(this.metadata.path + "/dial-icon.svg");
        this.set_applet_label("--:--");

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.connect("open-state-changed", (menu, open) => {
            if (open) this._stopAlert();   // 用户打开弹窗 = 已知悉，停止响铃
        });
        // 主题 .menu 的 min-width:15em 会撑宽弹窗；样式表已覆盖为 min-width:0。
        // 弹窗与画布宽度定死为常量：若画布宽度跟随菜单宽度，会形成
        // 「画布加宽→菜单加宽→画布再加宽」的反馈回路，表盘每次打开偏移 ~8px
        this.menu.actor.add_style_class_name("dial-countdown-menu");
        this.menu.actor.width = Math.round((AREA_W + 44) * (global.ui_scale || 1));
        this._buildMenu();
        this._sync();
    }

    _buildMenu() {
        const S = global.ui_scale || 1;
        const size = Math.round(DIAL_SIZE * S);

        this._area = new St.DrawingArea({ reactive: true, width: size, height: size });
        this._canvas = new Clutter.Canvas();
        this._area.width = Math.round(AREA_W * S);
        this._canvas.set_size(Math.round(AREA_W * S), Math.round(DIAL_SIZE * S));
        this._area.set_content(this._canvas);
        this._canvas.connect("draw", (canvas, cr, w, h) => this._onDraw(cr, w, h));

        this._area.connect("motion-event", (a, e) => this._onMotion(e));
        this._area.connect("button-press-event", (a, e) => this._onPress(e));
        this._area.connect("scroll-event", (a, e) => this._onScroll(e));

        const dialItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        this._dialItem = dialItem;
        dialItem.addActor(this._area);
        this.menu.addMenuItem(dialItem);

        this._startItem = new PopupMenu.PopupMenuItem(this.tr("start"));
        this._startItem.connect("activate", () => this._toggle());
        this.menu.addMenuItem(this._startItem);

        const resetItem = new PopupMenu.PopupMenuItem(this.tr("reset"));
        resetItem.connect("activate", () => this._reset());
        this.menu.addMenuItem(resetItem);

        this._soundItem = new PopupMenu.PopupMenuItem("");
        // 覆盖实例的 activate：默认行为是点击即关弹窗；
        // 这里切换声音状态并保持弹窗打开 1 秒，让用户看到 on/off 变化
        this._soundItem.activate = () => {
            this.settings.setValue("soundOn", !this.soundOn);
            this._sync();
            if (this._closeTimer) GLib.source_remove(this._closeTimer);
            this._closeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._closeTimer = 0;
                this.menu.close();
                return GLib.SOURCE_REMOVE;
            });
        };
        this.menu.addMenuItem(this._soundItem);
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    // ---- 交互 ----

    _pointerFrac(event) {
        const [sx, sy] = event.get_coords();
        const [ok, x, y] = this._area.transform_stage_point(sx, sy);
        if (!ok) return -1;
        const w = this._area.width, h = this._area.height;
        const dx = x - w / 2, dy = y - h / 2;
        if (Math.sqrt(dx * dx + dy * dy) < w * 0.12) return -1; // 中心死区
        let frac = Math.atan2(dx, -dy) / (2 * Math.PI); // 12 点方向为 0，顺时针
        if (frac < 0) frac += 1;
        return frac;
    }

    _fresh() { // 未开始或已归零：可以改设定时长
        return !this._running && this._remaining === this._total;
    }

    _onMotion(e) {
        if (!this._fresh()) return Clutter.EVENT_PROPAGATE;
        const frac = this._pointerFrac(e);
        if (frac >= 0) {
            let mins = Math.round(frac * MIN_PER_REV);
            if (mins === 0) mins = MIN_PER_REV; // 12 点整 = 60 分钟
            this._setTotal(mins * 60);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onPress(e) {
        const btn = e.get_button();
        if (btn === Clutter.BUTTON_PRIMARY) this._toggle();
        else if (btn === Clutter.BUTTON_SECONDARY) this._reset();
        return Clutter.EVENT_PROPAGATE;
    }

    _onScroll(e) {
        if (!this._fresh()) return Clutter.EVENT_PROPAGATE;
        if (e.get_scroll_direction() === Clutter.ScrollDirection.SMOOTH) {
            // 触控板/平滑滚动：方向恒为 SMOOTH，必须用增量累积（向上 dy<0）
            const [, dy] = e.get_scroll_delta();
            this._scrollAcc += -dy;
        } else {
            this._scrollAcc += e.get_scroll_direction() === Clutter.ScrollDirection.UP ? 1 : -1;
        }
        while (this._scrollAcc >= 1) {
            this._scrollAcc -= 1;
            this._setTotal(Math.min(MIN_PER_REV * 60, this._total + 60));
        }
        while (this._scrollAcc <= -1) {
            this._scrollAcc += 1;
            this._setTotal(Math.max(60, this._total - 60));
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // ---- 计时 ----

    _setTotal(sec) {
        this._total = sec;
        this._remaining = sec;
        this._sync();
    }

    _toggle() {
        if (this._running) {                                          // 暂停
            this._running = false;
            this._paused = true;
            this._stopTick();
        } else if (this._paused) {                                    // 继续
            this._running = true;
            this._paused = false;
            this._lastT = GLib.get_monotonic_time();
            this._startTick();
        } else if (this._total > 0 && this._remaining === this._total) { // 开始
            this._running = true;
            this._lastT = GLib.get_monotonic_time();
            this._startTick();
        } else {                                                      // 已结束 → 归零
            this._reset();
        }
        this._sync();
    }

    _reset() {
        this._stopTick();
        this._stopAlert();
        this._running = false;
        this._paused = false;
        this._total = 0;
        this._remaining = 0;
        this._sync();
    }

    _startTick() {
        if (this._tickId) return;
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => this._tick());
    }

    _stopTick() {
        if (this._tickId) {
            GLib.source_remove(this._tickId);
            this._tickId = 0;
        }
    }

    _tick() {
        const now = GLib.get_monotonic_time();
        this._remaining -= (now - this._lastT) / 1e6;
        this._lastT = now;
        if (this._remaining <= 0) {
            this._remaining = 0;
            this._running = false;
            this._paused = false;
            this._stopTick();
            this._onFinished();
        }
        this._sync();
        return this._running ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
    }

    _onFinished() {
        Main.notify(this.tr("finishedTitle"), this.tr("finishedBody"));
        if (this.soundOn) this._startAlert();
    }

    _playSound() {
        try {
            // 不用 canberra：系统事件音效关闭时它会拒绝播放
            GLib.spawn_command_line_async("paplay /usr/share/sounds/freedesktop/stereo/complete.oga");
        } catch (e) {
            global.logError("dial-countdown sound: " + e);
        }
    }

    _startAlert() {
        this._stopAlert();
        this._alertCount = 10;
        this._playSound();
        // 重复响铃直到次数用完或用户打开弹窗确认
        this._alertTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._alertCount -= 1;
            if (this._alertCount <= 0) {
                this._alertTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._playSound();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopAlert() {
        if (this._alertTimer) {
            GLib.source_remove(this._alertTimer);
            this._alertTimer = 0;
        }
    }

    // ---- 显示 ----

    _sync() {
        if (this._running || this._paused) this.set_applet_label(DialPaint._fmt(this._remaining));
        else if (this._total > 0 && this._remaining === 0) this.set_applet_label(this.tr("timeUp"));
        else this.set_applet_label("");
        if (this._startItem) this._startItem.label.set_text(this._running ? this.tr("pause") : this.tr("start"));
        if (this._soundItem) this._soundItem.label.set_text(
            this.tr("sound") + ": " + (this.soundOn ? this.tr("on") : this.tr("off")));
        this._repaint();
    }

    _repaint() {
        if (this._canvas) this._canvas.invalidate();
    }

    _hint() {
        if (this._total === 0) return this.tr("hintSet");
        if (this._remaining === this._total) return this.tr("hintStart");
        if (!this._running && !this._paused) return this.tr("hintReset");
        return "";
    }

    tr(key) {
        return this._tr[key];
    }

    _applyLang() {   // 跟随系统语言，无手动选项
        let lang = GLib.get_language_names().some((l) => l.indexOf("zh") === 0) ? "zh_CN" : "en";
        this._tr = STRINGS[lang] || STRINGS.en;
        if (this._soundItem) this._soundItem.setToggleState(!!this.soundOn);
        this._sync();
    }

    _onDraw(cr, w, h) {
        DialPaint.paintDial(cr, w, h, global.ui_scale || 1, {
            total: this._total,
            remaining: this._remaining,
            running: this._running,
            paused: this._paused,
            hint: this._hint()
        });
    }

    on_applet_removed_from_panel() {
        this._stopTick();
        this._stopAlert();
        if (this._closeTimer) {
            GLib.source_remove(this._closeTimer);
            this._closeTimer = 0;
        }
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new DialCountdownApplet(metadata, orientation, panel_height, instance_id);
}
