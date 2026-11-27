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
const Gettext = imports.gettext;
const _ = Gettext.gettext;   // domain 在构造函数里绑定到 applet 自带 locale 目录

// 引入同目录绘制模块（本机 xlet 惯用法：appletMeta[uuid].path）
const APPLET_PATH = imports.ui.appletManager.appletMeta[UUID].path;
imports.searchPath.unshift(APPLET_PATH);
const DialPaint = imports.DialPaint;

const MIN_PER_REV = DialPaint.MIN_PER_REV;   // 表盘一圈 = 60 分钟
const DIAL_SIZE = 240;                       // 逻辑像素（乘 ui_scale）
const TICK_MS = 250;

class DialCountdownApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.metadata = metadata;

        Gettext.bindtextdomain(UUID, GLib.build_filenamev([this.metadata.path, "locale"]));
        Gettext.textdomain(UUID);

        this._total = 0;       // 目标时长（秒）
        this._remaining = 0;   // 剩余（秒）
        this._running = false;
        this._paused = false;
        this._sound = true;
        this._tickId = 0;
        this._lastT = 0;

        this.set_applet_tooltip(_("Dial countdown: slide the hand to set the time, click to start/pause, right-click to reset"));
        this.set_applet_icon_path(this.metadata.path + "/dial-icon.svg");
        this.set_applet_label("--:--");

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._buildMenu();
        this._sync();
    }

    _buildMenu() {
        const S = global.ui_scale || 1;
        const size = Math.round(DIAL_SIZE * S);

        this._area = new St.DrawingArea({ reactive: true, width: size, height: size });
        this._canvas = new Clutter.Canvas();
        this._canvas.set_size(size * S, size * S);
        this._area.set_content(this._canvas);
        this._canvas.connect("draw", (canvas, cr, w, h) => this._onDraw(cr, w, h));

        this._area.connect("motion-event", (a, e) => this._onMotion(e));
        this._area.connect("button-press-event", (a, e) => this._onPress(e));
        this._area.connect("scroll-event", (a, e) => this._onScroll(e));

        const dialItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        // 6.6 的 addActor 无对齐参数：由子 actor 的 x_align 决定居中
        this._area.x_align = Clutter.ActorAlign.CENTER;
        this._area.x_fill = false;
        dialItem.addActor(this._area);
        this.menu.addMenuItem(dialItem);

        this._startItem = new PopupMenu.PopupMenuItem(_("Start"));
        this._startItem.connect("activate", () => this._toggle());
        this.menu.addMenuItem(this._startItem);

        const resetItem = new PopupMenu.PopupMenuItem(_("Reset"));
        resetItem.connect("activate", () => this._reset());
        this.menu.addMenuItem(resetItem);

        this._soundItem = new PopupMenu.PopupSwitchMenuItem(_("Sound alert"), true);
        this._soundItem.connect("toggled", (item, state) => { this._sound = state; });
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
        const dir = e.get_scroll_direction();
        let mins = Math.round(this._total / 60) + (dir === Clutter.ScrollDirection.UP ? 1 : -1);
        mins = Math.max(1, Math.min(MIN_PER_REV, mins));
        this._setTotal(mins * 60);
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
        Main.notify(_("Countdown finished"), _("Time is up!"));
        if (this._sound) this._playSound();
    }

    _playSound() {
        try {
            GLib.spawn_command_line_async("canberra-gtk-play -i complete");
        } catch (e) {
            try {
                GLib.spawn_command_line_async(
                    "paplay /usr/share/sounds/freedesktop/stereo/complete.oga");
            } catch (e2) {}
        }
    }

    // ---- 显示 ----

    _sync() {
        if (this._running || this._paused) this.set_applet_label(DialPaint._fmt(this._remaining));
        else if (this._total > 0 && this._remaining === 0) this.set_applet_label(_("Time is up"));
        else this.set_applet_label("");
        if (this._startItem) this._startItem.label.set_text(this._running ? _("Pause") : _("Start"));
        this._repaint();
    }

    _repaint() {
        if (this._canvas) this._canvas.invalidate();
    }

    _hint() {
        if (this._total === 0) return _("Slide the hand to set the time");
        if (this._remaining === this._total) return _("Click to start · scroll to adjust");
        if (!this._running && !this._paused) return _("Right-click to reset");
        return "";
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
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new DialCountdownApplet(metadata, orientation, panel_height, instance_id);
}
