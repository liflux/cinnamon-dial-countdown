// 表盘绘制：纯 cairo 逻辑，不依赖 cinnamon UI。
// applet.js 与离线冒烟测试 (test.js, cjs 运行) 共用同一份代码。

const Cairo = imports.cairo;

var MIN_PER_REV = 60;      // 表盘一圈 = 60 分钟

const COL_FACE   = [0.97, 0.97, 0.95];
const COL_LINE   = [0.30, 0.32, 0.34];
const COL_NUM    = [0.25, 0.27, 0.29];
const COL_REMAIN = [0.36, 0.72, 0.20];   // Mint 绿：剩余时间弧
const COL_HAND   = [0.85, 0.25, 0.18];
const COL_HINT   = [0.45, 0.48, 0.50];

var _fmt = function (sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
};

// 清理路径状态：cairo 会从「当前点」向新弧起点自动补连线，
// 前面 showText/moveTo 留下的当前点必须丢弃。
function _resetPath(cr) {
    if (cr.newPath) cr.newPath();
}

// state: { total, remaining, running, paused }，单位秒
var paintDial = function (cr, w, h, S, state) {
    const cx = w / 2, cy = h / 2;
    const R = Math.min(w, h) / 2 - 6 * S;
    const rgb = (c) => cr.setSourceRGB(c[0], c[1], c[2]);

    // 清空画布：Clutter.Canvas 不会自动清屏，会残留旧帧与未初始化像素
    cr.save();
    cr.setSourceRGBA(0, 0, 0, 0);
    cr.setOperator(Cairo.Operator ? Cairo.Operator.CLEAR : 0); // 0 = CLEAR
    cr.paint();
    cr.restore();
    _resetPath(cr);

    // 表盘
    cr.arc(cx, cy, R, 0, 2 * Math.PI);
    rgb(COL_FACE);
    cr.fillPreserve();
    rgb(COL_LINE);
    cr.setLineWidth(2 * S);
    cr.stroke();

    // 刻度：60 小格，每 5 分钟一大格
    rgb(COL_LINE);
    for (let i = 0; i < 60; i++) {
        const a = i * Math.PI / 30 - Math.PI / 2;
        const major = i % 5 === 0;
        const r1 = R - (major ? 16 : 9) * S;
        const r2 = R - 4 * S;
        cr.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        cr.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
        cr.setLineWidth((major ? 2.2 : 1.2) * S);
        cr.stroke();
    }

    // 数字（每 5 分钟，顺时针 5→60）
    rgb(COL_NUM);
    cr.selectFontFace("sans-serif", Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
    cr.setFontSize(13 * S);
    for (let m = 5; m <= 60; m += 5) {
        const a = m / 60 * 2 * Math.PI;
        const rr = R - 28 * S;
        const label = (m === 60) ? "60" : String(m);
        const x = cx + Math.sin(a) * rr;
        const y = cy - Math.cos(a) * rr;
        cr.moveTo(x - label.length * 3.9 * S, y + 4.5 * S);
        cr.showText(label);
    }

    // 剩余时间弧 + 指针：端点一致 = 剩余分钟数对应刻度，随时间向 12 点退回。
    // 走完（remaining=0 且未运行）显示归零，而不是回落到总时长。
    const isFinished = state.total > 0 && !state.running && !state.paused
        && state.remaining <= 0;
    const show = state.running || state.paused
        ? state.remaining
        : (isFinished ? 0 : state.total);
    if (state.total > 0) {
        const mins = Math.max(0, Math.min(MIN_PER_REV, show / 60));
        const aEnd = -Math.PI / 2 + mins / MIN_PER_REV * 2 * Math.PI;
        if (mins > 0.01) {
            _resetPath(cr);
            const arcR = R - 36 * S;
            rgb(COL_REMAIN);
            cr.setLineWidth(7 * S);
            cr.setLineCap(Cairo.LineCap.ROUND);
            if (mins >= MIN_PER_REV - 0.01) cr.arc(cx, cy, arcR, 0, 2 * Math.PI);
            else cr.arc(cx, cy, arcR, -Math.PI / 2, aEnd);
            cr.stroke();

            _resetPath(cr);
            cr.moveTo(cx, cy);
            cr.lineTo(cx + Math.cos(aEnd) * (R - 14 * S), cy + Math.sin(aEnd) * (R - 14 * S));
            rgb(COL_HAND);
            cr.setLineWidth(3 * S);
            cr.stroke();
            cr.arc(cx, cy, 5 * S, 0, 2 * Math.PI);
            cr.fill();
        }
    }

    // 中央时间
    const disp = state.total > 0 ? _fmt(show) : "--:--";
    cr.selectFontFace("sans-serif", Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
    cr.setFontSize(24 * S);
    rgb(COL_NUM);
    cr.moveTo(cx - disp.length * 7 * S, cy - 2 * S);
    cr.showText(disp);

    // 提示语（由调用方传入，翻译在 UI 层处理）
    if (state.hint) {
        cr.selectFontFace("sans-serif", Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
        cr.setFontSize(11 * S);
        rgb(COL_HINT);
        let tw = state.hint.length * 5.5 * S;   // 兜底估算
        try {
            const ext = cr.textExtents(state.hint);
            if (ext && ext.width > 0) tw = ext.width;
        } catch (e) {}
        cr.moveTo(cx - tw / 2, cy + 20 * S);
        cr.showText(state.hint);
    }
};
