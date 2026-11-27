// 离线渲染冒烟测试：用 cjs 在 ImageSurface 上渲染各状态出 PNG，人工比对。
// 运行：cjs ~/.local/share/cinnamon/applets/dial-countdown@aug/test.js
// 输出：/tmp/dialtest/*.png

const Cairo = imports.cairo;
const GLib = imports.gi.GLib;
const System = imports.system;

// 定位 DialPaint.js：优先脚本所在目录（安装位置），回退到开发目录
const CANDIDATES = [
    System.programPath ? GLib.path_get_dirname(System.programPath) : null,
    GLib.build_filenamev([GLib.get_home_dir(), "tmp/dial-countdown@aug"]),
    GLib.build_filenamev([GLib.get_home_dir(), ".local/share/cinnamon/applets/dial-countdown@aug"]),
];
const APPLET_DIR = CANDIDATES.find(
    (d) => d && GLib.file_test(GLib.build_filenamev([d, "DialPaint.js"]), GLib.FileTest.EXISTS));
if (!APPLET_DIR) throw new Error("DialPaint.js not found");
imports.searchPath.unshift(APPLET_DIR);
const DialPaint = imports.DialPaint;

const OUT_DIR = "/tmp/dialtest";
GLib.mkdir_with_parents(OUT_DIR, 0o755);

const W = 260, H = 260;

// frames 在同一个 cr 上依次绘制：顺带探测路径/画布状态跨帧泄漏
function render(name, frames) {
    const surf = new Cairo.ImageSurface(Cairo.Format.ARGB32, W, H);
    const cr = new Cairo.Context(surf);
    for (const st of frames) {
        DialPaint.paintDial(cr, W, H, 1, st);
    }
    surf.writeToPNG(GLib.build_filenamev([OUT_DIR, name + ".png"]));
    print("wrote " + name + ".png");
}

const fresh = (sec, hint) => ({ total: sec, remaining: sec, running: false, paused: false, hint: hint || "" });

render("1-fresh60", [fresh(3600, "Click to start · scroll to adjust")]);  // 全圆弧+指针指60：回归「弦线」bug
render("2-fresh21", [fresh(1260)]);                     // 弧 12→21，指针指 21
render("3-run15of60", [{ total: 3600, remaining: 900, running: true, paused: false }]);
render("4-paused10of21", [{ total: 1260, remaining: 600, running: false, paused: true }]);
render("5-finished", [{ total: 1260, remaining: 0, running: false, paused: false }]);
render("6-empty", [{ total: 0, remaining: 0, running: false, paused: false }]);
// 状态切换泄漏探测：先画 15 分钟再画 60 分钟（同一画布、同一 cr）
render("7-seq15then60", [fresh(900), fresh(3600)]);
print("done");
