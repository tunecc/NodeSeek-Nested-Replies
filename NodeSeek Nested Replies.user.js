// ==UserScript==
// @name         NodeSeek Nested Replies
// @name:zh-CN   NodeSeek 楼中楼回复
// @namespace    https://github.com/tunecc/NodeSeek-Nested-Replies
// @version      1.0.4
// @description  Nested replies for NodeSeek with cleaner hierarchy, cross-page quote loading, deep auto-collapse, and click-to-hide floor cards via the left rainbow border.
// @description:zh-CN 为 NodeSeek 提供回复楼中楼：清晰层级、跨页引用加载、深层自动折叠，并支持点击左侧彩色边框一键隐藏/展开楼层。
// @author       Dean & Gemini
// @match        https://www.nodeseek.com/post-*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @icon         https://www.nodeseek.com/static/image/favicon/android-chrome-192x192.png
// @license      MIT
// @homepageURL  https://github.com/tunecc/NodeSeek-Nested-Replies
// @downloadURL https://update.greasyfork.org/scripts/566828/NodeSeek%20Nested%20Replies.user.js
// @updateURL https://update.greasyfork.org/scripts/566828/NodeSeek%20Nested%20Replies.meta.js
// ==/UserScript==

(function () {
    'use strict';

    // --- 1. Configuration & Settings / 配置与设置 ---
    const settings = {
        // Whether to show user signatures / 是否显示用户签名
        showSignatures: GM_getValue('showSignatures', true),
        // Max number of pages to parse for nested comments (0 = unlimited) / 跨页预加载最大页数 (0=全部解析)
        maxPagesToParse: GM_getValue('maxPagesToParse', 0),
        // Whether to enable deep-thread auto-collapse / 是否启用深层楼中楼自动折叠
        enableAutoCollapse: GM_getValue('enableAutoCollapse', true),
        // Mention nesting feature is always enabled / 提及嵌套始终开启
        enableMentions: true,
        // Auto-collapse threshold for deep nested containers / 深层楼中楼自动折叠层级阈值
        autoCollapseDepth: 4,
        // Auto-collapse when nested container gets too narrow / 嵌套区域宽度过窄时自动折叠
        autoCollapseMinWidth: 420,
        // Cross-page quote concurrent workers / 跨页引用并发数
        crossQuoteConcurrency: 3,
    };

    /**
     * Registers Tampermonkey menu commands.
     * 注册 Tampermonkey 菜单命令。
     */
    function registerMenuCommands() {
        GM_registerMenuCommand(`${settings.showSignatures ? '隐藏' : '显示'} 签名栏 / ${settings.showSignatures ? 'Hide' : 'Show'} Signatures`, () => {
            GM_setValue('showSignatures', !settings.showSignatures);
            window.location.reload(); // Reload page to apply settings / 重新加载页面以应用设置
        });

        let maxPagesStatus = settings.maxPagesToParse === 0 ? '全页解析' : `限 ${settings.maxPagesToParse} 页`;
        GM_registerMenuCommand(`⚙️ 设置跨页解析范围 (当前: ${maxPagesStatus})`, () => {
            const input = window.prompt('请输入预加载解析贴子的最大页数:\n\n- 输入 0 : 无限制解析帖子所有分页 (默认)\n- 输入正数 (如 10) : 仅智能解析离当前页最近的 N 页', settings.maxPagesToParse);
            if (input !== null) {
                const num = parseInt(input, 10);
                if (!isNaN(num) && num >= 0) {
                    GM_setValue('maxPagesToParse', num);
                    window.location.reload();
                } else {
                    alert('请输入有效的正整数！');
                }
            }
        });

        GM_registerMenuCommand(`${settings.enableAutoCollapse ? '关闭' : '开启'} 深层折叠 / ${settings.enableAutoCollapse ? 'Disable' : 'Enable'} Deep Collapse`, () => {
            GM_setValue('enableAutoCollapse', !settings.enableAutoCollapse);
            window.location.reload(); // Reload page to apply settings / 重新加载页面以应用设置
        });
    }

    // --- 2. Page Cache (for cross-page quoting) / 页面缓存 (用于跨页引用) ---
    const pageCache = new Map();
    const inflightPageRequests = new Map();
    const quoteDataCache = new Map();
    const sharedHtmlParser = new DOMParser();

    // --- 3. CSS Styles / CSS 样式 ---
    const nestedAvatarSize = 32; // Nested comment avatar size / 嵌套评论头像大小
    const avatarMargin = 8;      // Avatar margin / 头像外边距
    const nestedIndent = nestedAvatarSize + avatarMargin; // Nested comment indentation / 嵌套评论缩进量
    const depthRainbowPalette = [
        [59, 130, 246],  // blue
        [14, 165, 233],  // sky
        [16, 185, 129],  // emerald
        [132, 204, 22],  // lime
        [245, 158, 11],  // amber
        [249, 115, 22],  // orange
        [239, 68, 68],   // red
        [236, 72, 153],  // pink
        [217, 70, 239],  // fuchsia
        [139, 92, 246],  // violet
        [99, 102, 241],  // indigo
        [20, 184, 166],  // teal
    ];
    const nestedContentIndentMin = 24;
    const nestedContentIndentStep = 2;
    const nestedContainerIndentBase = 10;
    const nestedContainerIndentStep = 2;

    function getDepthColorPair(depth) {
        const safeDepth = Number.isFinite(depth) ? Math.max(1, Math.floor(depth)) : 1;
        const paletteIndex = (safeDepth - 1) % depthRainbowPalette.length;
        const [r, g, b] = depthRainbowPalette[paletteIndex];
        return {
            soft: `rgba(${r}, ${g}, ${b}, 0.42)`,
            strong: `rgb(${r}, ${g}, ${b})`,
        };
    }

    function getAdaptiveContentIndent(depth) {
        const safeDepth = Number.isFinite(depth) ? Math.max(1, Math.floor(depth)) : 1;
        const reducedIndent = nestedIndent - (safeDepth - 1) * nestedContentIndentStep;
        return Math.max(nestedContentIndentMin, reducedIndent);
    }

    function getAdaptiveContainerIndent(depth) {
        const safeDepth = Number.isFinite(depth) ? Math.max(1, Math.floor(depth)) : 1;
        const reducedIndent = nestedContainerIndentBase - (safeDepth - 1) * nestedContainerIndentStep;
        return Math.max(0, reducedIndent);
    }

    /**
     * Applies custom CSS styles to the page.
     * 应用自定义 CSS 样式到页面。
     */
    function applyStyles() {
        const styleSections = {
            themeTokens: `
                :root {
                    --ns-card-bg: #ffffff;
                    --ns-card-border: rgba(15, 23, 42, .10);
                    --ns-card-outline: rgba(59, 130, 246, .10);
                    --ns-card-outline-hover: rgba(59, 130, 246, .28);
                    --ns-card-rail: rgba(59, 130, 246, .52);
                    --ns-card-rail-hover: rgba(59, 130, 246, .78);
                    --ns-card-shadow: 0 1px 2px rgba(15, 23, 42, .05);
                    --ns-card-shadow-hover: 0 8px 20px rgba(15, 23, 42, .10);
                    --ns-accent-line: rgba(59, 130, 246, .50);
                    --ns-accent-rail-bg: rgba(59, 130, 246, .16);
                    --ns-nested-bg: rgba(15, 23, 42, .02);
                    --ns-nested-border: rgba(15, 23, 42, .10);
                    --ns-muted: #64748b;
                    --ns-floor-bg: #eef2f7;
                    --ns-floor-text: #64748b;
                    --ns-quote-bg: #f8fafc;
                    --ns-quote-border: #dbe4ef;
                    --ns-quote-title: #334155;
                    --ns-quote-content: #475569;
                    --ns-skeleton: rgba(148, 163, 184, .24);
                    --ns-skeleton-highlight: rgba(248, 250, 252, .72);
                }

                body.dark-layout {
                    --ns-card-bg: rgba(255, 255, 255, .02);
                    --ns-card-border: rgba(255, 255, 255, .08);
                    --ns-card-outline: rgba(125, 211, 252, .14);
                    --ns-card-outline-hover: rgba(125, 211, 252, .34);
                    --ns-card-rail: rgba(125, 211, 252, .54);
                    --ns-card-rail-hover: rgba(125, 211, 252, .84);
                    --ns-card-shadow: 0 1px 2px rgba(0, 0, 0, .25);
                    --ns-card-shadow-hover: 0 8px 20px rgba(0, 0, 0, .35);
                    --ns-accent-line: rgba(125, 211, 252, .45);
                    --ns-accent-rail-bg: rgba(125, 211, 252, .14);
                    --ns-nested-bg: rgba(255, 255, 255, .02);
                    --ns-nested-border: rgba(255, 255, 255, .12);
                    --ns-muted: #9aa8b8;
                    --ns-floor-bg: rgba(148, 163, 184, .18);
                    --ns-floor-text: rgba(226, 232, 240, .90);
                    --ns-quote-bg: rgba(148, 163, 184, .09);
                    --ns-quote-border: rgba(148, 163, 184, .32);
                    --ns-quote-title: #dbe5ef;
                    --ns-quote-content: #bac8d7;
                    --ns-skeleton: rgba(148, 163, 184, .25);
                    --ns-skeleton-highlight: rgba(241, 245, 249, .35);
                }
            `,
            commentCards: `
                /* --- Top-level comments / 顶层评论 --- */
                .comments > .content-item {
                    background: var(--ns-card-bg) !important;
                    border: 1px solid var(--ns-card-border) !important;
                    border-left: 4px solid var(--ns-card-rail) !important;
                    box-shadow: var(--ns-card-shadow);
                    padding: 12px 12px 12px 18px !important;
                    margin-bottom: 10px !important;
                    border-radius: 10px !important;
                    border-top-left-radius: 8px !important;
                    border-bottom-left-radius: 8px !important;
                    transition: background .2s ease, border-color .2s ease, box-shadow .2s ease;
                    position: relative;
                    overflow: visible !important;
                }
                .comments > .content-item:hover {
                    border-color: var(--ns-card-outline-hover) !important;
                    border-left-color: var(--ns-card-rail-hover) !important;
                    box-shadow: var(--ns-card-shadow-hover);
                }
                /* --- Nested container / 嵌套容器 --- */
                .nested-replies-container {
                    margin-top: 10px;
                    padding: 2px 0 6px var(--ns-branch-indent, 14px); /* Depth-adaptive indent / 深度自适应缩进 */
                    border-left: none;
                    border-radius: 8px;
                    background: transparent !important; /* Fixed stacking dark backgrounds */
                    position: relative;
                }

                /* --- 1. Depth-based Rainbow Border / 按深度分配彩虹左边框 --- */
                .nested-replies-container > .content-item.is-nested {
                    border: 1px solid var(--ns-card-border) !important;
                    background: var(--ns-card-bg) !important;
                    margin: 0 0 4px 2px !important; /* Added 4px bottom margin for vertical separation / 增加底部间距进行垂直分层 */
                    padding: 6px 10px 6px 10px !important;
                    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04) !important;
                    overflow: visible !important;
                    border-left: 2px solid var(--ns-depth-border-soft, rgba(203, 213, 225, 0.4)) !important;
                    border-radius: 6px !important;
                    transition: border-color .2s cubic-bezier(0.4, 0, 0.2, 1);
                    position: relative;
                }
                .dark-layout .nested-replies-container > .content-item.is-nested {
                    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2) !important;
                }
                .nested-replies-container > .content-item.is-nested:last-child {
                    margin-bottom: 0 !important;
                }

                .nested-replies-container > .content-item.is-nested:hover {
                    border-left-color: var(--ns-depth-border-strong, var(--ns-card-rail-hover)) !important;
                }

                /* --- Click left rainbow border to collapse one floor / 点击左侧彩条折叠单层 --- */
                .nested-replies-container > .content-item.is-nested::before {
                    content: "";
                    position: absolute;
                    left: -2px;
                    top: 0;
                    width: 8px;
                    height: 100%;
                    cursor: pointer;
                }
                .nested-replies-container > .content-item.is-nested.ns-floor-hidden {
                    padding-bottom: 6px !important;
                    border-style: dashed !important;
                    opacity: 0.95;
                }
                .nested-replies-container > .content-item.is-nested.ns-floor-hidden > .post-content,
                .nested-replies-container > .content-item.is-nested.ns-floor-hidden > .signature,
                .nested-replies-container > .content-item.is-nested.ns-floor-hidden > .comment-menu,
                .nested-replies-container > .content-item.is-nested.ns-floor-hidden > .nested-collapse-toggle,
                .nested-replies-container > .content-item.is-nested.ns-floor-hidden > .nested-replies-container {
                    display: none !important;
                }
                .nested-replies-container > .content-item.is-nested.ns-floor-hidden::after {
                    content: "已隐藏该楼层（点击左侧彩条展开）";
                    display: block;
                    margin-top: 4px;
                    font-size: 11px;
                    color: var(--ns-muted);
                    user-select: none;
                }


                /* --- Compatibility: external user info ribbon / 外部用户信息条兼容 --- */
                .content-item .user-info-display {
                    z-index: 2 !important;
                    max-width: calc(100% - 8px) !important;
                    overflow: visible !important;
                    text-overflow: clip !important;
                    pointer-events: auto !important;
                }
                /* Adjust top-level comment info display */
                .comments > .content-item .user-info-display {
                    top: -14px !important;
                }
                .content-item .nsk-content-meta-info:has(.user-info-display) {
                    margin-top: 5px !important;
                }
                /* Adjust nested comment info display to align with avatar exactly like top-level, and prevent border overlap */
                .content-item.is-nested .user-info-display {
                    top: -14px !important;
                    left: 0px !important;
                    font-size: 11px !important;
                    background: transparent !important;
                    padding: 0 !important;
                    transform: none !important;
                }
                .content-item.is-nested .nsk-content-meta-info {
                    position: relative !important;
                }
                /* Add padding to the top of nested cards if the ribbon is present to give space for the -14px top */
                .content-item.is-nested:has(.user-info-display) {
                    padding-top: 18px !important;
                }
                .content-item.is-nested .nsk-content-meta-info:has(.user-info-display) {
                    margin-top: 0 !important;
                }
            `,
            collapseControls: `
                /* --- Deep thread collapse toggle / 深层折叠开关 (Pill Button) --- */
                .nested-collapse-toggle {
                    margin-top: 6px;
                    margin-bottom: 2px;
                    width: auto;
                    max-width: 100%;
                    display: inline-flex;
                    align-items: center;
                    gap: 6px;
                    color: var(--ns-quote-title);
                    font-size: 11px;
                    font-weight: 600;
                    background: linear-gradient(90deg, var(--ns-floor-bg), rgba(255, 255, 255, 0));
                    border: 1px solid var(--ns-nested-border);
                    border-left: 2px solid var(--ns-card-rail);
                    border-radius: 12px; /* Pill shape */
                    padding: 4px 10px;
                    cursor: pointer;
                    user-select: none;
                    text-align: left;
                    transition: background .25s ease, border-color .25s ease, box-shadow .25s ease, transform .2s ease;
                }
                .nested-collapse-toggle:hover {
                    background: linear-gradient(90deg, var(--ns-floor-bg), rgba(238, 242, 247, .5));
                    border-color: var(--ns-card-outline-hover);
                    box-shadow: 0 2px 4px rgba(15, 23, 42, .06);
                    transform: translateY(-0.5px);
                }
                .nested-collapse-toggle:active {
                    transform: translateY(0);
                    box-shadow: none;
                }
                .nested-collapse-toggle::before {
                    content: "↳";
                    font-size: 13px;
                    line-height: 1;
                    opacity: 0.7;
                }
                .nested-collapse-toggle.is-collapsed-hint {
                    box-shadow: 0 1px 0 rgba(15, 23, 42, .05);
                }
                .nested-collapse-toggle.is-first-attention {
                    animation: nsCollapsePulse 1.15s ease-out 1;
                }
                @keyframes nsCollapsePulse {
                    0% { box-shadow: 0 0 0 0 rgba(59, 130, 246, .32); transform: translateY(0); }
                    45% { box-shadow: 0 0 0 6px rgba(59, 130, 246, 0); transform: translateY(-1px); }
                    100% { box-shadow: 0 0 0 0 rgba(59, 130, 246, 0); transform: translateY(0); }
                }
                .nested-replies-container.is-collapsed {
                    padding-bottom: 0;
                }
                .nested-replies-container.is-collapsed > .content-item {
                    display: none !important;
                }
            `,
            layoutAndQuote: `
                /* --- Nested layout / 嵌套布局 --- */
                /* Default nested indent */
                .is-nested > .post-content,
                .is-nested > .signature {
                    margin-left: var(--ns-post-indent, ${nestedIndent}px);
                }

                /* --- Floor badge / 楼层胶囊 --- */
                .floor-link {
                    display: inline-flex;
                    align-items: center;
                    line-height: 1;
                    border-radius: 999px;
                    text-decoration: none !important;
                }
                .content-item:not(.is-nested) .floor-link {
                    font-weight: 600;
                    background: var(--ns-floor-bg);
                    color: var(--ns-floor-text);
                    border: 1px solid var(--ns-nested-border);
                    padding: 3px 8px;
                    font-size: 12px;
                    margin-right: 8px;
                }
                .is-nested .floor-link {
                    color: var(--ns-muted);
                    font-weight: 500;
                    font-size: 12px;
                    padding: 0;
                }

                /* --- Cross-page quote block (Inset Card) / 跨页引用块 --- */
                .cross-page-quote {
                    margin: 8px 0;
                    padding: 10px 12px;
                    background: var(--ns-quote-bg);
                    border: 1px solid var(--ns-quote-border);
                    border-left: 3px solid var(--ns-card-rail);
                    border-radius: 8px; /* Softer radius for inset card */
                    font-size: 13px;
                    color: var(--ns-quote-content);
                    box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.02);
                    transition: border-color .2s ease;
                }
                .dark-layout .cross-page-quote {
                    box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.2);
                }
                .cross-page-quote .quote-header {
                    display: flex;
                    align-items: center;
                    margin-bottom: 6px;
                    font-size: 12px;
                }
                .cross-page-quote .quote-avatar {
                    width: 24px;
                    height: 24px;
                    border-radius: 4px;
                    margin-right: 8px;
                    object-fit: cover;
                    background-color: var(--ns-skeleton);
                }
                .cross-page-quote .quote-meta {
                    flex: 1;
                    display: flex;
                    flex-direction: column;
                    line-height: 1.2;
                }
                .cross-page-quote .quote-author {
                    font-weight: 700;
                    color: var(--ns-quote-title);
                }
                .cross-page-quote .quote-author a {
                    color: inherit;
                    text-decoration: none;
                }
                .cross-page-quote .quote-time {
                    font-size: 11px;
                    color: var(--ns-muted);
                    margin-top: 2px;
                }
                .cross-page-quote .quote-floor-id {
                    font-weight: 700;
                    color: var(--ns-muted);
                    margin-left: 8px;
                    transition: color .2s ease;
                }
                .cross-page-quote .quote-floor-id a {
                    color: inherit;
                    text-decoration: none;
                }
                .cross-page-quote .quote-floor-id:hover {
                    color: var(--ns-card-rail);
                }
                .cross-page-quote .quote-content {
                    line-height: 1.6;
                    color: var(--ns-quote-content);
                    overflow-wrap: break-word;
                    word-wrap: break-word;
                    word-break: break-word;
                }
                .cross-page-quote .quote-empty {
                    font-style: italic;
                    color: var(--ns-muted);
                }
                .cross-page-quote blockquote {
                    margin: 6px 0 0 0;
                    padding-left: 10px;
                    border-left: 3px solid var(--ns-quote-border);
                    color: var(--ns-muted);
                }

                /* --- Loading skeleton --- */
                .cross-page-quote.is-loading {
                    opacity: 0.8;
                    pointer-events: none;
                }
                .cross-page-quote .ns-skeleton-line {
                    height: 12px;
                    background-color: var(--ns-skeleton);
                    border-radius: 4px;
                    position: relative;
                    overflow: hidden;
                }
                .cross-page-quote .ns-skeleton-line::after {
                    content: "";
                    position: absolute;
                    top: 0;
                    left: -150%;
                    height: 100%;
                    width: 150%;
                    background: linear-gradient(90deg, transparent, var(--ns-skeleton-highlight), transparent);
                    animation: nsSkeletonShimmer 1.5s ease-in-out infinite; /* Smoother animation curve */
                }
                .cross-page-quote .ns-skeleton-line.w1 { width: 120px; }
                .cross-page-quote .ns-skeleton-line.w2 { width: 80px; }
                .cross-page-quote .ns-skeleton-line.w3 { width: 95%; margin-top: 8px; }
                .cross-page-quote .ns-skeleton-line.w4 { width: 76%; margin-top: 6px; }
                @keyframes nsSkeletonShimmer {
                    0% { left: -150%; }
                    100% { left: 150%; }
                }

                .ns-mainpost-jump {
                    margin: 0 0 10px;
                    display: flex;
                    align-items: center;
                }
                .ns-mainpost-jump-link {
                    display: inline-flex;
                    align-items: center;
                    gap: 6px;
                    padding: 6px 12px;
                    border-radius: 999px;
                    border: 1px solid var(--ns-nested-border);
                    background: linear-gradient(90deg, var(--ns-floor-bg), rgba(255, 255, 255, 0));
                    color: var(--ns-floor-text);
                    font-size: 12px;
                    font-weight: 600;
                    text-decoration: none !important;
                    transition: border-color .2s ease, color .2s ease, box-shadow .2s ease, transform .2s ease;
                }
                .ns-mainpost-jump-link::before {
                    content: "↗";
                    font-size: 12px;
                    line-height: 1;
                    opacity: 0.75;
                }
                .ns-mainpost-jump-link:hover {
                    color: var(--ns-card-rail);
                    border-color: var(--ns-card-outline-hover);
                    box-shadow: 0 2px 6px rgba(15, 23, 42, .08);
                    transform: translateY(-0.5px);
                }
                .ns-mainpost-jump-link:active {
                    transform: translateY(0);
                    box-shadow: none;
                }
            `,
            toastAndWarnings: `
                /* --- Modern Toast System / 现代通知系统 --- */
                .ns-toast-container {
                    position: fixed;
                    right: 20px;
                    bottom: 20px;
                    display: flex;
                    flex-direction: column;
                    align-items: flex-end;
                    gap: 8px;
                    z-index: 99999;
                    pointer-events: none;
                }
                .ns-thread-toast {
                    background: rgba(15, 23, 42, 0.75);
                    backdrop-filter: blur(16px);
                    -webkit-backdrop-filter: blur(16px);
                    color: #fff;
                    border: 1px solid rgba(255, 255, 255, 0.1);
                    border-radius: 12px;
                    padding: 10px 14px;
                    font-size: 13px;
                    font-weight: 500;
                    line-height: 1.4;
                    box-shadow: 0 10px 25px rgba(0, 0, 0, 0.2);
                    transform: translateY(20px);
                    opacity: 0;
                    transition: transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.1), opacity 0.3s ease;
                    will-change: transform, opacity;
                }
                .ns-thread-toast.is-visible {
                    transform: translateY(0);
                    opacity: 1;
                }
                .ns-thread-toast.is-leaving {
                    transform: translateY(20px) scale(0.95);
                    opacity: 0;
                }

                .ns-ref-mismatch-hint {
                    margin: 6px 0 4px;
                    padding: 5px 8px;
                    border-radius: 6px;
                    font-size: 11px;
                    line-height: 1.4;
                    color: #9a3412;
                    background: rgba(251, 146, 60, .12);
                    border: 1px solid rgba(251, 146, 60, .28);
                    border-left: 2px solid rgba(249, 115, 22, .65);
                }
                body.dark-layout .ns-ref-mismatch-hint {
                    color: #fdba74;
                    background: rgba(251, 146, 60, .14);
                    border-color: rgba(251, 146, 60, .30);
                }
            `,
            hideSignature: `.signature { display: none !important; }`
        };

        const styles = [
            styleSections.themeTokens,
            styleSections.commentCards,
            styleSections.collapseControls,
            styleSections.layoutAndQuote,
            styleSections.toastAndWarnings,
            !settings.showSignatures ? styleSections.hideSignature : ''
        ].filter(Boolean).join('\n');

        GM_addStyle(styles);
    }

    // --- 4. Core Logic Functions / 核心逻辑函数 ---

    /**
     * Reliably extracts the author name from a comment element.
     * 从评论元素中可靠地提取作者名。
     * @param {HTMLElement} element The comment element. / 评论元素。
     * @returns {string} The extracted author name or 'unknown'. / 提取到的作者名或 'unknown'。
     */
    function extractAuthorName(element) {
        const authorNameElement = element.querySelector('.author-name');
        if (authorNameElement) {
            const name = authorNameElement.textContent.trim();
            return name || 'unknown';
        }
        return 'unknown';
    }

    /**
     * Escapes text for safe HTML interpolation.
     * 对文本做 HTML 转义。
     */
    function escapeHtml(text) {
        return String(text ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Counts direct child comments of a container.
     * 统计容器直接子评论数量。
     */
    function countDirectCommentChildren(container) {
        if (!container || !container.children) return 0;
        let count = 0;
        for (const child of container.children) {
            if (child.classList && child.classList.contains('content-item')) {
                count += 1;
            }
        }
        return count;
    }

    /**
     * Resolves the comments root container with fallback selectors.
     * 通过多级兜底选择器定位评论根容器。
     */
    function getCommentsContainerFromDoc(rootDoc = document) {
        const preferredSelectors = ['.comments', '#Main .comments', '.post-comments', '.comment-list', '#comments'];
        for (const selector of preferredSelectors) {
            const container = rootDoc.querySelector(selector);
            if (!container) continue;
            if (container.querySelector('.content-item')) return container;
        }

        const allCandidates = Array.from(rootDoc.querySelectorAll('ul,ol,div'));
        let bestContainer = null;
        let bestCount = 0;
        allCandidates.forEach(candidate => {
            const directCount = countDirectCommentChildren(candidate);
            if (directCount > bestCount) {
                bestCount = directCount;
                bestContainer = candidate;
            }
        });
        return bestCount >= 2 ? bestContainer : null;
    }

    /**
     * Resolves comments root from current document.
     * 从当前页面获取评论根容器。
     */
    function getCommentsContainer() {
        return getCommentsContainerFromDoc(document);
    }

    /**
     * Parses one HTML string into a document with a shared parser instance.
     * 用共享解析器把 HTML 字符串转换为文档对象。
     */
    function parseHtmlDocument(html) {
        return sharedHtmlParser.parseFromString(String(html || ''), 'text/html');
    }

    /**
     * Creates a cross-page quote block HTML element.
     * 创建一个跨页引用块的 HTML 元素。
     */
    function createCrossPageQuote(authorName, floorId, content = null, originalPostUrl = '', avatarUrl = null, postTime = null, mismatchHint = '') {
        const safeAuthor = (authorName || 'unknown').trim() || 'unknown';
        const safeFloorId = String(floorId || '');
        const blockquote = document.createElement('blockquote');
        blockquote.className = 'cross-page-quote';

        const authorLink = `<a href="/member?t=${encodeURIComponent(safeAuthor)}" data-eusoft-scrollable-element="1">${safeAuthor}</a>`;
        const floorLink = originalPostUrl
            ? `<a href="${originalPostUrl.split('#')[0]}#${safeFloorId}" data-eusoft-scrollable-element="1">#${safeFloorId}</a>`
            : `#${safeFloorId}`;
        const avatarHtml = avatarUrl
            ? `<img class="quote-avatar" src="${avatarUrl}" alt="${safeAuthor}">`
            : '';
        const timeHtml = postTime ? `<span class="quote-time">${postTime}</span>` : '';
        const contentHtml = content
            ? `<div class="quote-content">${content}</div>`
            : `<div class="quote-empty">无法获取引用内容</div>`;
        const mismatchHtml = mismatchHint
            ? `<div class="ns-ref-mismatch-hint">${escapeHtml(mismatchHint)}</div>`
            : '';

        blockquote.innerHTML = `
            <div class="quote-header">
                ${avatarHtml}
                <div class="quote-meta">
                    <span class="quote-author">${authorLink}</span>
                    ${timeHtml}
                </div>
                <span class="quote-floor-id">${floorLink}</span>
            </div>
            ${mismatchHtml}
            ${contentHtml}
        `;
        return blockquote;
    }

    /**
     * Creates a quote skeleton block while data is loading.
     * 创建跨页引用加载骨架屏。
     */
    function createCrossPageQuoteSkeleton(floorId, authorName = '') {
        const safeFloorId = String(floorId || '');
        const safeAuthor = (authorName || '').trim();
        const blockquote = document.createElement('blockquote');
        blockquote.className = 'cross-page-quote is-loading';
        blockquote.innerHTML = `
            <div class="quote-header">
                <div class="ns-skeleton-line" style="width:26px;height:26px;border-radius:8px;"></div>
                <div class="quote-meta">
                    <div class="ns-skeleton-line w1"></div>
                    <div class="ns-skeleton-line w2"></div>
                </div>
                <span class="quote-floor-id">#${safeFloorId}</span>
            </div>
            <div class="quote-content">
                ${safeAuthor ? `<div style="margin-bottom:8px;color:var(--ns-muted);font-size:12px;">@${safeAuthor}</div>` : ''}
                <div class="ns-skeleton-line w3"></div>
                <div class="ns-skeleton-line w4"></div>
            </div>
        `;
        return blockquote;
    }

    /**
     * Parses comment metadata from fetched HTML.
     * 从获取到的 HTML 中解析评论元数据。
     */
    function parseCommentFromHtml(htmlOrDoc, floorId) {
        const doc = typeof htmlOrDoc === 'string' ? parseHtmlDocument(htmlOrDoc) : htmlOrDoc;
        const commentElement = doc?.getElementById?.(floorId);

        if (!commentElement) {
            return { author: 'unknown', content: null, avatarUrl: null, postTime: null, floorId: String(floorId || '') };
        }

        const author = extractAuthorName(commentElement);
        const contentElement = commentElement.querySelector('.post-content');
        const content = contentElement ? contentElement.innerHTML : null;

        const avatarImg = commentElement.querySelector('.avatar-normal');
        const avatarUrl = avatarImg ? avatarImg.src : null;

        const timeElement = commentElement.querySelector('.date-created time');
        const postTime = timeElement ? timeElement.textContent.trim() : null;

        return { author, content, avatarUrl, postTime, floorId: String(floorId || '') };
    }

    /**
     * Fetches a page and parses quote data from it.
     * 获取页面并从中解析引用数据。
     */
    function getQuoteDataCacheKey(pageUrl, floorId) {
        return `${pageUrl}#${String(floorId || '')}`;
    }

    /**
     * Fetches a page and parses quote data from it.
     * 获取页面并从中解析引用数据。
     */
    async function fetchAndParseQuoteData(parentUrl, parentFloorId, initialAuthorName = null) {
        const pageUrl = parentUrl.split('#')[0];
        const cacheKey = getQuoteDataCacheKey(pageUrl, parentFloorId);
        let finalAuthor = initialAuthorName || 'unknown';

        if (quoteDataCache.has(cacheKey)) {
            const cachedData = quoteDataCache.get(cacheKey);
            if (cachedData.author !== 'unknown') {
                finalAuthor = cachedData.author;
            }
            return { ...cachedData, author: finalAuthor, originalPostUrl: pageUrl };
        }

        const htmlContent = await fetchPageHtml(pageUrl);
        const parsedData = parseCommentFromHtml(htmlContent, parentFloorId);
        quoteDataCache.set(cacheKey, parsedData);

        if (parsedData.author !== 'unknown') {
            finalAuthor = parsedData.author;
        }
        return { ...parsedData, author: finalAuthor, originalPostUrl: pageUrl };
    }

    /**
     * Shows a short-lived toast message with a modern sliding & stacking animation.
     * 显示带有现滑入和堆叠动画的短暂提示信息。
     */
    function showToast(message, duration = 2400) {
        if (!message) return;

        // Ensure container exists / 确保容器存在
        let container = document.querySelector('.ns-toast-container');
        if (!container) {
            container = document.createElement('div');
            container.className = 'ns-toast-container';
            document.body.appendChild(container);
        }

        const toast = document.createElement('div');
        toast.className = 'ns-thread-toast';

        // Add optional icon based on keywords
        let emoji = '';
        if (message.includes('成功') || message.includes('添加')) emoji = '✨ ';
        else if (message.includes('错误') || message.includes('失败')) emoji = '⚠️ ';
        else if (message.includes('合并')) emoji = '📦 ';

        toast.textContent = emoji + message;
        container.appendChild(toast);

        // Trigger reflow for animation
        void toast.offsetWidth;

        // Slide in
        toast.classList.add('is-visible');

        // Slide out and remove
        setTimeout(() => {
            toast.classList.remove('is-visible');
            toast.classList.add('is-leaving');

            // Wait for transition to finish before removing from DOM
            setTimeout(() => {
                toast.remove();
                if (container.children.length === 0) {
                    container.remove();
                }
            }, 300); // matches the 0.3s CSS transition
        }, duration);
    }

    /**
     * Shows an msc dialog using NodeSeek's native structure.
     * 使用 NodeSeek 原生 msc-* 结构显示对话框。
     */
    function showMscDialog(message, withCancel = false) {
        return new Promise((resolve) => {
            const wrapper = document.createElement('div');
            wrapper.className = 'msc-confirm';
            wrapper.style.display = 'block';
            wrapper.innerHTML = `
                <div class="msc-overlay"></div>
                <div class="msc-content msc-confirm--animate">
                    <h3 class="msc-title">${escapeHtml(message)}</h3>
                    <div class="msc-body"><p class="msc-sub"></p></div>
                    <div class="msc-action">
                        <button class="msc-ok">OK</button>
                        ${withCancel ? '<button class="msc-cancel">Cancel</button>' : ''}
                    </div>
                </div>
            `;

            function cleanup(result) {
                wrapper.remove();
                resolve(result);
            }

            wrapper.querySelector('.msc-ok').addEventListener('click', () => cleanup(withCancel ? true : undefined));
            if (withCancel) {
                wrapper.querySelector('.msc-cancel').addEventListener('click', () => cleanup(false));
            }
            wrapper.querySelector('.msc-overlay').addEventListener('click', () => cleanup(withCancel ? false : undefined));
            document.body.appendChild(wrapper);
        });
    }

    /**
     * Shows an alert dialog using the official NodeSeek msc-* structure (single OK button).
     * 使用官方 msc-* 结构显示提示框（仅 OK 按钮）。
     * @param {string} message The alert message. / 提示文本。
     * @returns {Promise<void>} Resolves when OK is clicked.
     */
    function nsAlert(message) {
        return showMscDialog(message, false);
    }

    /**
     * Shows a confirmation dialog using the official NodeSeek msc-* structure (OK + Cancel).
     * 使用官方 msc-* 结构显示确认对话框（OK + Cancel）。
     * @param {string} message The confirmation message. / 确认提示文本。
     * @returns {Promise<boolean>} Resolves true if confirmed, false if cancelled.
     */
    function nsConfirm(message) {
        return showMscDialog(message, true);
    }

    /**
     * Checks whether the user's next chicken-leg (like) action is free today.
     * 检查用户今日加鸡腿是否免费。
     * @returns {Promise<boolean>} true if the next like is free.
     */
    async function checkFreeLikeStatus() {
        try {
            const response = await fetch('/api/progress/today?scope=freelike', {
                credentials: 'include'
            });
            if (!response.ok) return false;
            const data = await response.json();
            return data.maxFreeLike > data.freeLikeUsed;
        } catch (_) {
            return false;
        }
    }

    /**
     * Parses topic id and page number from a NodeSeek post URL.
     * 从 NodeSeek 帖子 URL 中解析主题 ID 与页码。
     */
    function parsePostPathInfo(pathname = window.location.pathname) {
        const match = String(pathname || '').match(/\/post-(\d+)-(\d+)/);
        if (!match) return null;
        return { topicId: match[1], pageNo: Number(match[2]) || 1 };
    }

    /**
     * Extracts topic page info from href if it is a NodeSeek post link.
     * 从链接中提取 NodeSeek 帖子页信息。
     */
    function parsePostHrefInfo(href) {
        if (!href) return null;
        try {
            const url = new URL(href, window.location.origin);
            return parsePostPathInfo(url.pathname);
        } catch (error) {
            return null;
        }
    }

    /**
     * Inserts a lightweight jump entry to topic main post (#0) above comments.
     * 在评论区上方插入轻量“查看主帖 #0”入口。
     */
    function ensureMainPostJumpEntry() {
        const postInfo = parsePostPathInfo();
        if (!postInfo || !postInfo.topicId || postInfo.pageNo <= 1) return;

        const commentsContainer = getCommentsContainer();
        if (!commentsContainer) return;

        const jumpId = 'ns-mainpost-jump';
        const mainPostUrl = `${window.location.origin}/post-${postInfo.topicId}-1#0`;
        const bindJumpBehavior = (link) => {
            if (!link) return;
            link.href = mainPostUrl;
            link.target = '_self';
            link.textContent = '查看#0帖子内容';
            link.onclick = (event) => {
                event.preventDefault();
                event.stopPropagation();
                window.location.href = mainPostUrl;
            };
        };
        const existing = document.getElementById(jumpId);
        if (existing) {
            const existingLink = existing.querySelector('.ns-mainpost-jump-link');
            bindJumpBehavior(existingLink);
            return;
        }

        const jumpWrapper = document.createElement('div');
        jumpWrapper.id = jumpId;
        jumpWrapper.className = 'ns-mainpost-jump';
        jumpWrapper.innerHTML = `<a class="ns-mainpost-jump-link" href="${mainPostUrl}">查看#0帖子内容</a>`;
        bindJumpBehavior(jumpWrapper.querySelector('.ns-mainpost-jump-link'));

        if (commentsContainer.parentElement) {
            commentsContainer.parentElement.insertBefore(jumpWrapper, commentsContainer);
        } else {
            commentsContainer.insertAdjacentElement('afterbegin', jumpWrapper);
        }
    }

    /**
     * Fetches a page HTML with cache reuse.
     * 获取页面 HTML，并复用缓存。
     */
    function fetchPageHtml(pageUrl) {
        if (pageCache.has(pageUrl)) {
            return Promise.resolve(pageCache.get(pageUrl));
        }
        if (inflightPageRequests.has(pageUrl)) {
            return inflightPageRequests.get(pageUrl);
        }

        const requestPromise = new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: pageUrl,
                onload(response) {
                    if (response.status >= 200 && response.status < 400) {
                        pageCache.set(pageUrl, response.responseText);
                        resolve(response.responseText);
                    } else {
                        reject(new Error(`Failed to fetch page ${pageUrl}: Status ${response.status}`));
                    }
                },
                onerror(error) {
                    reject(new Error(`Network error fetching page: ${pageUrl} - ${error}`));
                }
            });
        }).finally(() => {
            inflightPageRequests.delete(pageUrl);
        });

        inflightPageRequests.set(pageUrl, requestPromise);
        return requestPromise;
    }

    /**
     * Gets a stable key for one comment node.
     * 获取评论节点稳定键值。
     */
    function getCommentKey(commentElement) {
        if (!commentElement) return '';
        return commentElement.getAttribute('data-comment-id') || commentElement.id || '';
    }

    /**
     * Extracts top-level comment elements from fetched page HTML.
     * 从抓取页面中提取顶层评论节点。
     */
    function extractTopLevelCommentsFromHtml(html) {
        const doc = parseHtmlDocument(html);
        const commentsContainer = getCommentsContainerFromDoc(doc);
        if (!commentsContainer) return [];
        return Array.from(commentsContainer.children).filter(child => child.classList && child.classList.contains('content-item'));
    }

    /**
     * Reorders top-level comments by floor id.
     * 按楼层号重排顶层评论。
     */
    function sortTopLevelComments(commentsContainer) {
        const topLevelComments = Array.from(commentsContainer.querySelectorAll(':scope > .content-item'));
        topLevelComments.sort((a, b) => {
            const aNum = Number(a.id);
            const bNum = Number(b.id);
            if (!Number.isFinite(aNum) && !Number.isFinite(bNum)) return 0;
            if (!Number.isFinite(aNum)) return 1;
            if (!Number.isFinite(bNum)) return -1;
            return aNum - bNum;
        });
        topLevelComments.forEach(comment => commentsContainer.appendChild(comment));
    }

    /**
     * Removes duplicate comment nodes in current DOM by stable comment key.
     * 按稳定键去重当前 DOM 中的重复评论节点。
     */
    function dedupeCommentsInDom() {
        const commentsContainer = getCommentsContainer();
        if (!commentsContainer) return;
        const allComments = Array.from(commentsContainer.querySelectorAll('.content-item'));
        const seenKeys = new Set();

        allComments.forEach(comment => {
            const key = getCommentKey(comment);
            if (!key) return;

            if (!seenKeys.has(key)) {
                seenKeys.add(key);
                return;
            }

            const parentContainer = comment.parentElement;
            comment.remove();

            // Clean up empty nested container + orphan toggle.
            // 清理空嵌套容器与孤立折叠按钮。
            if (parentContainer && parentContainer.classList.contains('nested-replies-container')) {
                const hasDirectItems = parentContainer.querySelector(':scope > .content-item');
                if (!hasDirectItems) {
                    const hostComment = parentContainer.parentElement;
                    parentContainer.remove();
                    if (hostComment && hostComment.classList && hostComment.classList.contains('content-item')) {
                        const toggle = hostComment.querySelector(':scope > .nested-collapse-toggle');
                        if (toggle) toggle.remove();
                    }
                }
            }
        });
    }

    /**
     * Loads all pages for current topic and merges replies before nesting.
     * 在楼中楼处理前加载当前主题全部分页并合并回复。
     */
    async function preloadAllPagesReplies() {

        const commentsContainer = getCommentsContainer();
        if (!commentsContainer) return;

        const postInfo = parsePostPathInfo();
        if (!postInfo || !postInfo.topicId) return;

        const pageNumberSet = new Set([postInfo.pageNo]);
        const postLinks = Array.from(document.querySelectorAll(`a[href*="/post-${postInfo.topicId}-"]`));
        postLinks.forEach(link => {
            const hrefInfo = parsePostHrefInfo(link.href);
            if (!hrefInfo) return;
            if (hrefInfo.topicId !== postInfo.topicId) return;
            const text = (link.textContent || '').trim();
            const classText = `${link.className || ''} ${link.parentElement?.className || ''}`.toLowerCase();
            const isPrevNextText = /^(上一页|下一页|上一頁|下一頁|prev|next|‹|›|«|»)$/i.test(text);
            const looksLikePagination =
                /^\d+$/.test(text) ||
                isPrevNextText ||
                classText.includes('page') ||
                classText.includes('pager') ||
                classText.includes('pagination');
            if (!looksLikePagination) return;
            pageNumberSet.add(hrefInfo.pageNo);
        });

        const maxPageNo = Math.max(...Array.from(pageNumberSet));
        if (!Number.isFinite(maxPageNo) || maxPageNo <= 1) return;

        const existingCommentKeys = new Set(
            Array.from(commentsContainer.querySelectorAll('.content-item'))
                .map(comment => getCommentKey(comment))
                .filter(Boolean)
        );

        let pagesToLoad = [];
        for (let pageNo = 1; pageNo <= maxPageNo; pageNo += 1) {
            if (pageNo !== postInfo.pageNo) {
                pagesToLoad.push(pageNo);
            }
        }

        // Apply max pages limit (if configured) / 应用最大解析页数限制
        if (settings.maxPagesToParse > 0 && pagesToLoad.length > settings.maxPagesToParse) {
            pagesToLoad = pagesToLoad
                // Calculate distance to current page / 计算与当前页的距离
                .map(p => ({ pageNo: p, dist: Math.abs(p - postInfo.pageNo) }))
                // Sort by distance (closer first), then by page number (older first) / 按距离排序，距离相同则优先加载更早的页
                .sort((a, b) => a.dist !== b.dist ? a.dist - b.dist : a.pageNo - b.pageNo)
                // Take top N / 截取前 N 页
                .slice(0, settings.maxPagesToParse)
                // Extract original page numbers and re-sort / 还原页码并重新按正序排列以便按序抓取
                .map(item => item.pageNo)
                .sort((a, b) => a - b);
        }

        if (!pagesToLoad.length) return;

        const mergedComments = [];
        const workerCount = Math.min(settings.crossQuoteConcurrency || 3, pagesToLoad.length);
        let cursor = 0;

        async function worker() {
            while (cursor < pagesToLoad.length) {
                const currentIndex = cursor;
                cursor += 1;
                const pageNo = pagesToLoad[currentIndex];
                const pageUrl = `${window.location.origin}/post-${postInfo.topicId}-${pageNo}`;
                try {
                    const html = await fetchPageHtml(pageUrl);
                    const topLevelComments = extractTopLevelCommentsFromHtml(html);
                    topLevelComments.forEach(comment => {
                        const key = getCommentKey(comment);
                        if (!key || existingCommentKeys.has(key)) return;
                        existingCommentKeys.add(key);
                        const imported = document.importNode(comment, true);
                        imported.classList.remove('is-nested', 'nested-processed', 'mention-processed', 'cross-quote-processed');
                        imported.removeAttribute('data-ns-depth');
                        const importedBranchComments = [imported, ...Array.from(imported.querySelectorAll('.content-item'))];
                        importedBranchComments.forEach(branchComment => {
                            branchComment.dataset.nsSourcePage = pageUrl;
                        });
                        mergedComments.push(imported);
                    });
                } catch (error) {
                    console.warn('[NodeSeek Threads] 分页预加载失败:', pageUrl, error);
                }
            }
        }

        await Promise.all(Array.from({ length: workerCount }, () => worker()));

        if (!mergedComments.length) return;

        const fragment = document.createDocumentFragment();
        mergedComments.forEach(comment => fragment.appendChild(comment));
        commentsContainer.appendChild(fragment);
        sortTopLevelComments(commentsContainer);

        showToast(`已完成全页解析（共 ${maxPageNo} 页），从其他页面合并 ${mergedComments.length} 条回复`);
    }

    /**
     * Normalizes a username for consistent matching.
     * 规范化用户名以便一致匹配。
     */
    function normalizeUsername(name) {
        return name.replace(/^@/, '')
            .replace(/\s+/g, '')
            .replace(/[^\w\u4e00-\u9fa5]/g, '')
            .toLowerCase();
    }

    /**
     * Extracts initial author hint from a floor reference link text.
     * 从楼层引用链接文本中提取初始作者提示。
     */
    function extractInitialAuthorFromReplyText(linkText) {
        const match = String(linkText || '').match(/@([^#\s]+)/);
        return match ? match[1] : null;
    }

    /**
     * Extracts initial author hint from one reply link with quote fallback.
     * 从单个回复链接提取初始作者提示，支持引用块兜底。
     */
    function extractInitialAuthorFromReplyLink(replyLink) {
        if (!replyLink) return null;

        const directHint = extractInitialAuthorFromReplyText(replyLink.textContent);
        if (directHint) return directHint;

        const quoteBlock = replyLink.closest('blockquote');
        if (!quoteBlock) return null;

        const quoteMentions = Array.from(quoteBlock.querySelectorAll('a[href^="/member?"]'));
        for (const mentionLink of quoteMentions) {
            const position = mentionLink.compareDocumentPosition(replyLink);
            if (!(position & Node.DOCUMENT_POSITION_FOLLOWING)) {
                continue;
            }
            const mentionText = (mentionLink.textContent || '').trim();
            if (mentionText.startsWith('@') && mentionText.length > 1) {
                return mentionText.substring(1).trim();
            }
        }

        return null;
    }

    /**
     * Parses floor-reference links from one comment.
     * 解析单条评论中的楼层引用链接。
     */
    function parseFloorReferenceCandidates(comment, commentMap) {
        const postContent = comment.querySelector(':scope > .post-content');
        const allReplyLinks = postContent ? Array.from(postContent.querySelectorAll('a[href*="/post-"]')) : [];
        const nonQuoteReplyLinks = allReplyLinks.filter(replyLink => !replyLink.closest('blockquote'));
        // Fallback: for quote-only replies, use the first floor-link in each blockquote.
        // 兜底：纯引用回复时，取每个 blockquote 的首个楼层链接。
        const quoteFallbackReplyLinks = (!nonQuoteReplyLinks.length && postContent)
            ? Array.from(postContent.querySelectorAll('blockquote'))
                .map(quoteBlock => quoteBlock.querySelector('a[href*="/post-"]'))
                .filter(Boolean)
            : [];
        const replyLinks = nonQuoteReplyLinks.length ? nonQuoteReplyLinks : quoteFallbackReplyLinks;
        let hasAnyFloorReference = false;
        const samePageCandidates = [];
        const crossPageCandidates = [];
        const sourceUrl = (comment?.dataset?.nsSourcePage || `${window.location.origin}${window.location.pathname}`).split('#')[0];
        const sourcePostInfo = parsePostHrefInfo(sourceUrl) || parsePostPathInfo();
        const currentTopicId = sourcePostInfo?.topicId || '';

        replyLinks.forEach((replyLink, index) => {
            if (!replyLink.hash) {
                return;
            }

            const hrefInfo = parsePostHrefInfo(replyLink.href);
            // Only treat canonical post links as floor references.
            // 只把可解析的帖子链接识别为楼层引用，避免普通跳转链接误判。
            if (!hrefInfo) {
                return;
            }
            // Ignore references pointing to another topic.
            // 跨主题链接不参与楼层嵌套，避免把普通帖内链接错误嵌套。
            if (currentTopicId && hrefInfo.topicId !== currentTopicId) {
                return;
            }

            // #0 points to the topic body. Treat it as an explicit floor reference,
            // so mention fallback won't incorrectly nest this comment.
            if (replyLink.hash === '#0') {
                hasAnyFloorReference = true;
                return;
            }

            const parentFloorId = replyLink.hash.substring(1);
            const parentFloorNum = Number(parentFloorId);
            if (!Number.isFinite(parentFloorNum)) {
                return;
            }
            hasAnyFloorReference = true;

            const candidateBase = {
                order: index,
                parentFloorId,
                parentFloorNum,
                initialAuthorName: extractInitialAuthorFromReplyLink(replyLink),
                replyHref: replyLink.href,
                topicId: hrefInfo.topicId
            };

            const parentComment = commentMap.get(parentFloorId);
            if (parentComment) {
                const parentAuthor = extractAuthorName(parentComment);
                const expectedAuthorNormalized = normalizeUsername(candidateBase.initialAuthorName || '');
                const parentAuthorNormalized = normalizeUsername(parentAuthor || '');
                const isAuthorMismatch = Boolean(
                    expectedAuthorNormalized &&
                    parentAuthorNormalized &&
                    expectedAuthorNormalized !== parentAuthorNormalized
                );
                samePageCandidates.push({
                    ...candidateBase,
                    parentComment,
                    parentAuthor,
                    isAuthorMismatch
                });
            } else {
                crossPageCandidates.push(candidateBase);
            }
        });

        return { hasAnyFloorReference, samePageCandidates, crossPageCandidates };
    }

    /**
     * Clears mismatch warning UI from one comment.
     * 清理评论上的错配提示。
     */
    function clearReferenceWarning(comment) {
        comment.classList.remove('ns-ref-mismatch');
        const warningNode = comment.querySelector(':scope > .ns-ref-mismatch-hint');
        if (warningNode) warningNode.remove();
    }

    /**
     * Shows mismatch warning UI on one comment.
     * 在评论上显示错配提示。
     */
    function showReferenceWarning(comment, text) {
        if (!text) return;
        comment.classList.add('ns-ref-mismatch');
        let warningNode = comment.querySelector(':scope > .ns-ref-mismatch-hint');
        if (!warningNode) {
            warningNode = document.createElement('div');
            warningNode.className = 'ns-ref-mismatch-hint';
            const postContent = comment.querySelector(':scope > .post-content');
            if (postContent) {
                comment.insertBefore(warningNode, postContent);
            } else {
                comment.appendChild(warningNode);
            }
        }
        warningNode.textContent = text;
    }

    /**
     * Selects one floor-reference candidate with explicit priority:
     * same-page valid match > cross-page match.
     * 按固定优先级选择引用候选：同页有效引用 > 跨页引用。
     */
    function selectFloorReferenceCandidate(comment, parsedCandidates) {
        const currentFloorNum = Number(comment.id);
        const validSamePage = parsedCandidates.samePageCandidates.find(candidate => {
            if (!candidate.parentComment || candidate.parentComment === comment) {
                return false;
            }
            if (!Number.isFinite(currentFloorNum)) {
                return false;
            }
            return candidate.parentFloorNum < currentFloorNum;
        });
        if (validSamePage) {
            return { type: 'same-page', candidate: validSamePage };
        }
        if (parsedCandidates.crossPageCandidates.length > 0) {
            return { type: 'cross-page', candidate: parsedCandidates.crossPageCandidates[0] };
        }
        return null;
    }

    /**
     * Parses mention candidates from one comment.
     * 解析单条评论中的 @ 提及候选。
     */
    function parseMentionCandidates(comment) {
        const postContent = comment.querySelector(':scope > .post-content');
        const mentionLinks = postContent ? postContent.querySelectorAll('a[href^="/member?"]') : [];
        const normalizedUsernames = [];
        mentionLinks.forEach(mentionLink => {
            if (mentionLink.closest('blockquote') || !mentionLink.textContent.startsWith('@')) {
                return;
            }
            const username = mentionLink.textContent.substring(1).trim();
            const normalizedUsername = normalizeUsername(username);
            if (normalizedUsername.length < 2) {
                return;
            }
            normalizedUsernames.push(normalizedUsername);
        });
        return normalizedUsernames;
    }

    /**
     * Resolves mention parent comment with dual validity checks (username + author match).
     * 解析提及父评论并做双重校验（用户名 + 作者匹配）。
     * Inspired by V2Next's findChildren() which requires both floor and username to match.
     */
    function resolveMentionParentComment(comment, normalizedUsername, mentionMap) {
        const parentComment = mentionMap.get(normalizedUsername);
        if (!parentComment || parentComment === comment || comment.contains(parentComment)) {
            return null;
        }
        const parentFloorNum = Number(parentComment.id);
        const currentFloorNum = Number(comment.id);
        if (!Number.isFinite(parentFloorNum) || !Number.isFinite(currentFloorNum)) {
            return null;
        }
        if (parentFloorNum >= currentFloorNum) {
            return null;
        }
        // Dual validation: verify the parent comment's author matches the @mentioned username.
        // 双重校验：确认父评论作者与 @提及 的用户名一致。
        const parentAuthor = extractAuthorName(parentComment);
        if (parentAuthor && parentAuthor !== 'unknown') {
            const parentAuthorNormalized = normalizeUsername(parentAuthor);
            if (parentAuthorNormalized && parentAuthorNormalized !== normalizedUsername) {
                return null;
            }
        }
        return parentComment;
    }

    /**
     * Ensures nested reply container exists directly under a parent comment.
     * 确保父评论下存在直接子级的嵌套容器。
     */
    function getOrCreateNestedContainer(parentComment) {
        let container = parentComment.querySelector(':scope > .nested-replies-container');
        if (!container) {
            container = document.createElement('div');
            container.className = 'nested-replies-container';
            parentComment.appendChild(container);
        }
        return container;
    }

    /**
     * Returns the depth of a comment by counting ancestor nested containers.
     * 通过统计祖先嵌套容器数量获取评论深度。
     */
    function getCommentDepth(comment) {
        let depth = 0;
        let current = comment.parentElement;
        while (current) {
            if (current.classList && current.classList.contains('nested-replies-container')) {
                depth += 1;
            }
            current = current.parentElement;
        }
        return depth;
    }

    /**
     * Expands or collapses one container, optionally cascading to descendants.
     * 展开或折叠容器，可选级联到所有子容器。
     */
    function setContainerCollapsedState(container, shouldCollapse, cascade = false, markUserExpanded = false) {
        const targets = cascade
            ? [container, ...Array.from(container.querySelectorAll('.nested-replies-container'))]
            : [container];

        targets.forEach(target => {
            if (shouldCollapse) {
                target.classList.add('is-collapsed');
                delete target.dataset.nsUserExpanded;
            } else {
                target.classList.remove('is-collapsed');
                if (markUserExpanded) {
                    target.dataset.nsUserExpanded = '1';
                }
            }
        });
    }

    /**
     * Creates or updates the toggle UI for a nested container.
     * 创建或更新嵌套容器的折叠按钮。
     */
    function createOrUpdateCollapseToggle(parentComment, container, nestedDepth, collapseByWidth, suppressByAncestor = false) {
        let toggle = parentComment.querySelector(':scope > .nested-collapse-toggle');
        const autoCollapse = settings.enableAutoCollapse && (nestedDepth >= settings.autoCollapseDepth || collapseByWidth);

        if (!toggle) {
            toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'nested-collapse-toggle';
            toggle.addEventListener('click', () => {
                const isCollapsed = container.classList.contains('is-collapsed');
                if (isCollapsed) {
                    // Expand the whole branch in one click.
                    // 一次性展开整条分支，避免逐层点开。
                    setContainerCollapsedState(container, false, true, true);
                } else {
                    // Collapse this branch and clear user-expanded flags.
                    // 收起整条分支并清理用户展开标记。
                    setContainerCollapsedState(container, true, true, false);
                }
                applyDepthAndCollapse();
            });
            parentComment.insertBefore(toggle, container);
        }

        if (suppressByAncestor) {
            // Descendant container is controlled by an ancestor collapse root.
            // 子容器由祖先折叠根统一控制，不再单独显示开关。
            setContainerCollapsedState(container, false, false, false);
            delete container.dataset.nsUserExpanded;
            toggle.classList.remove('is-collapsed-hint', 'is-first-attention');
            toggle.style.display = 'none';
            return;
        }

        if (autoCollapse) {
            if (container.dataset.nsUserExpanded) {
                container.classList.remove('is-collapsed');
            } else {
                container.classList.add('is-collapsed');
            }
            toggle.style.display = 'inline-flex';
            if (container.classList.contains('is-collapsed')) {
                const reason = nestedDepth >= settings.autoCollapseDepth ? '层级较深' : '可视区域较窄';
                toggle.textContent = `${reason}，点击展开整支对话`;
                toggle.classList.add('is-collapsed-hint');
                if (!container.dataset.nsCollapseAnimated) {
                    container.dataset.nsCollapseAnimated = '1';
                    toggle.classList.add('is-first-attention');
                    setTimeout(() => {
                        toggle.classList.remove('is-first-attention');
                    }, 1200);
                }
            } else {
                toggle.textContent = '收起整支对话';
                toggle.classList.remove('is-collapsed-hint', 'is-first-attention');
            }
        } else {
            setContainerCollapsedState(container, false, false, false);
            delete container.dataset.nsUserExpanded;
            toggle.classList.remove('is-collapsed-hint', 'is-first-attention');
            toggle.style.display = 'none';
        }
    }

    /**
     * Applies depth labels and auto-collapse behavior to nested comment blocks.
     * 应用深度标记和自动折叠行为。
     */
    function applyDepthAndCollapse() {
        const commentsContainer = getCommentsContainer();
        if (!commentsContainer) return;
        const legacyQuickReplies = Array.from(commentsContainer.querySelectorAll('.nested-quick-reply'));
        legacyQuickReplies.forEach(button => button.remove());

        const allComments = Array.from(commentsContainer.querySelectorAll('.content-item'));
        allComments.forEach(comment => {
            const depth = getCommentDepth(comment);
            comment.dataset.nsDepth = String(depth);

            if (comment.classList.contains('is-nested') && depth > 0) {
                const depthColor = getDepthColorPair(depth);
                comment.style.setProperty('--ns-depth-border-soft', depthColor.soft);
                comment.style.setProperty('--ns-depth-border-strong', depthColor.strong);
                comment.style.setProperty('--ns-post-indent', `${getAdaptiveContentIndent(depth)}px`);
            } else {
                comment.style.removeProperty('--ns-depth-border-soft');
                comment.style.removeProperty('--ns-depth-border-strong');
                comment.style.removeProperty('--ns-post-indent');
            }
        });

        const allContainers = Array.from(commentsContainer.querySelectorAll('.nested-replies-container'));
        allContainers.forEach(container => {
            const parentComment = container.parentElement && container.parentElement.classList.contains('content-item')
                ? container.parentElement
                : null;
            if (!parentComment) return;

            const parentDepth = Number(parentComment.dataset.nsDepth || '0');
            const nestedDepth = parentDepth + 1;
            container.style.setProperty('--ns-branch-indent', `${getAdaptiveContainerIndent(nestedDepth)}px`);
            const rect = container.getBoundingClientRect();
            const collapseByWidth = rect.width > 0 && rect.width < settings.autoCollapseMinWidth;
            const autoCollapseCandidate = settings.enableAutoCollapse && (nestedDepth >= settings.autoCollapseDepth || collapseByWidth);
            const ancestorControlled = Boolean(
                container.parentElement &&
                container.parentElement.closest('.nested-replies-container[data-ns-collapse-control="1"]')
            );
            const suppressByAncestor = autoCollapseCandidate && ancestorControlled;
            container.dataset.nsCollapseControl = autoCollapseCandidate && !suppressByAncestor ? '1' : '0';

            createOrUpdateCollapseToggle(parentComment, container, nestedDepth, collapseByWidth, suppressByAncestor);
        });

        const orphanToggles = Array.from(commentsContainer.querySelectorAll('.content-item > .nested-collapse-toggle'));
        orphanToggles.forEach(toggle => {
            const parent = toggle.parentElement;
            if (!parent) return;
            const hasNestedContainer = parent.querySelector(':scope > .nested-replies-container');
            if (!hasNestedContainer) {
                toggle.remove();
            }
        });
    }

    // --- 5. Main Comment Processing Logic / 主要评论处理逻辑 ---
    let commentsToProcessForMentionsGlobal = [];
    let userLastCommentMap = new Map();
    let commentsToProcessForCrossQuotesGlobal = [];

    /**
     * Processes comments for same-page nesting and collects data for async tasks.
     * 处理同页嵌套并收集异步任务数据。
     */
    function processComments() {
        const commentsContainer = getCommentsContainer();
        if (!commentsContainer) return;
        const allCommentsInDOM = Array.from(commentsContainer.querySelectorAll('.content-item'));
        const commentMap = new Map();

        commentsToProcessForMentionsGlobal = [];
        userLastCommentMap = new Map();
        commentsToProcessForCrossQuotesGlobal = [];

        // Pass 1: normalize state and build lookup maps up front.
        // 第一遍：先统一重置状态并建立索引，避免受遍历顺序影响。
        allCommentsInDOM.forEach(comment => {
            comment.classList.remove('nested-processed', 'mention-processed');
            clearReferenceWarning(comment);

            const floorId = comment.getAttribute('id');
            if (floorId) {
                commentMap.set(floorId, comment);
            }

            const authorName = extractAuthorName(comment);
            if (authorName !== 'unknown') {
                userLastCommentMap.set(normalizeUsername(authorName), comment);
            }
        });

        // Pass 2: apply same-page nesting and collect async tasks.
        // 第二遍：执行同页嵌套并收集异步任务。
        allCommentsInDOM.forEach(comment => {
            // Nested comments should not be reprocessed as top-level comments.
            if (comment.parentElement && comment.parentElement.classList.contains('nested-replies-container')) {
                return;
            }

            const parsedCandidates = parseFloorReferenceCandidates(comment, commentMap);
            const selected = selectFloorReferenceCandidate(comment, parsedCandidates);

            if (selected && selected.type === 'same-page') {
                const container = getOrCreateNestedContainer(selected.candidate.parentComment);
                container.appendChild(comment);
                comment.classList.add('is-nested');
                if (selected.candidate.isAuthorMismatch && selected.candidate.initialAuthorName) {
                    showReferenceWarning(
                        comment,
                        `引用可能有误：@${selected.candidate.initialAuthorName} 与 #${selected.candidate.parentFloorId} 楼作者 @${selected.candidate.parentAuthor} 不一致`
                    );
                }
            } else if (selected && selected.type === 'cross-page' && !comment.classList.contains('cross-quote-processed')) {
                comment.classList.add('cross-quote-processed');
                commentsToProcessForCrossQuotesGlobal.push({
                    replyHref: selected.candidate.replyHref,
                    parentFloorId: selected.candidate.parentFloorId,
                    currentComment: comment,
                    initialAuthorName: selected.candidate.initialAuthorName
                });
            }

            if (!parsedCandidates.hasAnyFloorReference) {
                commentsToProcessForMentionsGlobal.push(comment);
            }
            comment.classList.add('nested-processed');
        });

        applyDepthAndCollapse();
    }

    /**
     * Asynchronously processes mention nesting logic with boundary search.
     * 异步处理提及嵌套逻辑，带边界搜索限定。
     * V2Next-inspired: limits search to avoid misattribution when same user has multiple comments.
     */
    function processMentionsSeparately() {
        if (!settings.enableMentions) return;

        // Build a floor-ordered list of comments for boundary search.
        // 构建按楼层排序的评论列表用于边界搜索。
        const allComments = commentsToProcessForMentionsGlobal.slice();

        allComments.forEach((comment, commentIdx) => {
            if (comment.classList.contains('is-nested')) {
                return;
            }

            const currentAuthor = normalizeUsername(extractAuthorName(comment) || '');
            const mentionCandidates = parseMentionCandidates(comment);

            // nextMeIndex boundary: find the next comment by the same author.
            // This prevents nesting under the wrong parent when the same user posts multiple times.
            // nextMeIndex 边界：找到同一作者的下一条评论，避免错误嵌套。
            let nextMeIndex = -1;
            if (currentAuthor) {
                for (let i = commentIdx + 1; i < allComments.length; i++) {
                    const otherAuthor = normalizeUsername(extractAuthorName(allComments[i]) || '');
                    if (otherAuthor === currentAuthor) {
                        // Skip self-replies (same user replying to themselves).
                        // 跳过自己回复自己的情况。
                        const otherMentions = parseMentionCandidates(allComments[i]);
                        if (otherMentions.length === 1 && otherMentions[0] === currentAuthor) {
                            continue;
                        }
                        nextMeIndex = i;
                        break;
                    }
                }
            }

            for (const normalizedUsername of mentionCandidates) {
                const parentComment = resolveMentionParentComment(comment, normalizedUsername, userLastCommentMap);
                if (!parentComment) continue;

                // Boundary check: if the parent comment is beyond the next-me boundary, skip it.
                // 边界检查：如果父评论在下一条同用户评论之后，则跳过。
                if (nextMeIndex > -1) {
                    const parentFloorNum = Number(parentComment.id);
                    const boundaryFloorNum = Number(allComments[nextMeIndex].id);
                    if (Number.isFinite(parentFloorNum) && Number.isFinite(boundaryFloorNum)) {
                        if (parentFloorNum >= boundaryFloorNum) {
                            continue;
                        }
                    }
                }

                const container = getOrCreateNestedContainer(parentComment);
                container.appendChild(comment);
                comment.classList.add('is-nested');
                break;
            }
        });

        applyDepthAndCollapse();
    }

    /**
     * Keeps only the first signature per user inside each thread branch.
     * 每条楼中楼分支里，同一用户仅保留首次出现的签名。
     */
    function dedupeSignaturesInThreads() {
        if (!settings.showSignatures) return;
        const commentsContainer = getCommentsContainer();
        if (!commentsContainer) return;

        const rootComments = Array.from(commentsContainer.children).filter(
            child => child.classList && child.classList.contains('content-item')
        );

        rootComments.forEach(rootComment => {
            const seenUsers = new Set();
            const threadComments = [
                rootComment,
                ...Array.from(rootComment.querySelectorAll('.nested-replies-container .content-item'))
            ];

            threadComments.forEach(comment => {
                const signature = comment.querySelector(':scope > .signature');
                if (!signature) return;

                const authorName = extractAuthorName(comment);
                if (authorName === 'unknown') return;
                const key = normalizeUsername(authorName);
                if (!key) return;

                if (seenUsers.has(key)) {
                    signature.remove();
                } else {
                    seenUsers.add(key);
                }
            });
        });
    }

    /**
     * Returns menu item label text.
     * 获取菜单项标签文本。
     */
    function getMenuItemLabel(menuItem) {
        if (!menuItem) return '';
        const spanText = menuItem.querySelector('span')?.textContent?.trim() || '';
        const titleText = menuItem.getAttribute('title') || '';
        const normalizedSpanText = spanText.replace(/\s+/g, '');
        const spanLooksLikeCounter = normalizedSpanText && /^[\d+.\-]+$/.test(normalizedSpanText);
        if (spanText && !spanLooksLikeCounter) {
            return spanText;
        }
        if (titleText) {
            return titleText.trim();
        }
        return spanText;
    }

    /**
     * Normalizes one menu label to an action key.
     * 归一化菜单标签到动作键。
     */
    function normalizeMenuAction(labelText = '') {
        const text = String(labelText || '').trim();
        if (!text) return '';
        if (text.includes('点赞')) return 'like';
        if (text.includes('加鸡腿')) return 'chicken';
        if (text.includes('反对')) return 'dislike';
        if (text.includes('收藏')) return 'favorite';
        if (text.includes('引用')) return 'quote';
        if (text.includes('回复')) return 'reply';
        return '';
    }

    /**
     * Returns Chinese display label for one action key.
     * 返回动作键对应的中文展示名称。
     */
    function getActionDisplayName(actionKey) {
        const map = {
            like: '点赞',
            chicken: '加鸡腿',
            dislike: '反对',
            favorite: '收藏',
            quote: '引用',
            reply: '回复'
        };
        return map[actionKey] || actionKey;
    }

    function isElementUsable(node) {
        if (!node) return false;
        if ('disabled' in node && node.disabled) return false;
        if ('readOnly' in node && node.readOnly) return false;
        const style = window.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = node.getBoundingClientRect();
        if (!rect.width && !rect.height) return false;
        return true;
    }

    /**
     * Finds a usable reply editor adapter on the page.
     * 查找可用的回复编辑器适配器（CodeMirror / textarea）。
     */
    function findReplyEditorAdapter() {
        const codeMirrorCandidates = Array.from(document.querySelectorAll('.CodeMirror')).filter(node => {
            return node && node.CodeMirror && isElementUsable(node);
        });
        const codeMirrorNode = codeMirrorCandidates.find(node => {
            return Boolean(node.closest('#code-mirror-editor, .reply-box, .comment-editor, .content-area'));
        }) || codeMirrorCandidates[0];
        if (codeMirrorNode && codeMirrorNode.CodeMirror) {
            const cm = codeMirrorNode.CodeMirror;
            return {
                type: 'codemirror',
                element: codeMirrorNode,
                getValue: () => {
                    try {
                        return String(cm.getValue() || '');
                    } catch (_) {
                        return '';
                    }
                },
                setValue: (text) => {
                    cm.setValue(String(text || ''));
                },
                focus: () => {
                    try {
                        cm.focus();
                    } catch (_) { }
                },
                setCursorToEnd: () => {
                    try {
                        const doc = cm.getDoc();
                        const lastLine = doc.lastLine();
                        const lastCh = (doc.getLine(lastLine) || '').length;
                        doc.setCursor({ line: lastLine, ch: lastCh });
                    } catch (_) { }
                }
            };
        }

        // Keep textarea selectors strict to avoid writing into unrelated textareas (settings/search/modals).
        // 选择器保持严格，避免写入到无关输入框（设置/搜索/弹窗）。
        const textareaSelectors = [
            'textarea[placeholder*="鼓励友善发言"]',
            '#code-mirror-editor textarea',
            '.content-area textarea',
            '.reply-box textarea',
            '.comment-editor textarea',
            'textarea[placeholder*="回复"]'
        ];
        for (const selector of textareaSelectors) {
            const textarea = Array.from(document.querySelectorAll(selector)).find(node => isElementUsable(node));
            if (!textarea) continue;
            return {
                type: 'textarea',
                element: textarea,
                getValue: () => String(textarea.value || ''),
                setValue: (text) => {
                    textarea.value = String(text || '');
                    textarea.dispatchEvent(new Event('input', { bubbles: true }));
                    textarea.dispatchEvent(new Event('change', { bubbles: true }));
                },
                focus: () => {
                    try {
                        textarea.focus();
                    } catch (_) { }
                },
                setCursorToEnd: () => {
                    try {
                        const len = textarea.value.length;
                        textarea.setSelectionRange(len, len);
                    } catch (_) { }
                }
            };
        }
        return null;
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Directly opens the reply editor as a fixed bottom panel.
     * Ported from NodeSeek X's quickComment module — no dependency on external scripts.
     * 直接将回复编辑器以底部固定面板形式打开（移植自 NodeSeek X quickComment 模块）。
     */
    let _nsEditorPanelOpen = false;
    function openReplyEditorPanel() {
        if (_nsEditorPanelOpen) return true;

        const editor = document.querySelector('.md-editor');
        if (!editor) return false;

        // Apply fixed-bottom panel style (same as NodeSeek X quickComment).
        // 应用底部固定面板样式（与 NodeSeek X quickComment 相同）。
        editor.style.cssText = `position:fixed;bottom:0;margin:0;width:100%;max-width:${editor.clientWidth || 720}px;z-index:999`;
        _nsEditorPanelOpen = true;

        // Add close button in the editor toolbar header.
        // 在编辑器工具栏头部添加关闭按钮。
        const toolbar = editor.querySelector('#editor-body .window_header > :last-child');
        if (toolbar && !document.querySelector('.ns-close-editor')) {
            const closeBtn = toolbar.cloneNode(true);
            closeBtn.classList.add('ns-close-editor');
            closeBtn.title = '关闭';
            const span = closeBtn.querySelector('span');
            if (span) {
                span.innerHTML = `<svg width="16" height="16" viewBox="0 0 48 48" fill="none"><path d="M8 8L40 40M8 40L40 8" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
            }
            closeBtn.onclick = () => {
                editor.style.cssText = '';
                closeBtn.remove();
                _nsEditorPanelOpen = false;
            };
            toolbar.after(closeBtn);
        }
        return true;
    }

    /**
     * Ensures reply editor is available; opens panel directly, falls back to #back-to-comment.
     * 确保回复编辑器可用；优先直接打开面板，回退到 #back-to-comment。
     */
    async function ensureReplyEditorReady(timeoutMs = 4200) {
        let editor = findReplyEditorAdapter();

        // 1. Try opening the editor panel directly (works without NodeSeek X).
        // 优先直接打开编辑器面板（不依赖 NodeSeek X）。
        if (openReplyEditorPanel()) {
            await sleep(80);
            editor = findReplyEditorAdapter();
            if (editor) return editor;
        }

        // 2. Fallback: try #back-to-comment if NodeSeek X is installed.
        // 回退：如果安装了 NodeSeek X 则尝试其按钮。
        const openBtn = document.querySelector('#back-to-comment');
        if (openBtn) {
            try { openBtn.click(); } catch (_) { }
            await sleep(80);
            editor = findReplyEditorAdapter();
            if (editor) return editor;
        }

        // 3. If editor was already visible, return it.
        if (editor) return editor;

        // 4. Poll until editor appears or timeout.
        // 轮询等待编辑器出现或超时。
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            await sleep(120);
            editor = findReplyEditorAdapter();
            if (editor) return editor;
        }
        return null;
    }

    /**
     * Appends text to reply editor and focuses it.
     * 向回复编辑器追加文本并聚焦。
     */
    async function appendToReplyTextarea(text, options = {}) {
        const editor = await ensureReplyEditorReady();
        if (!editor) {
            showToast('未找到回复输入框，已尝试打开编辑器但失败');
            return false;
        }
        const separator = typeof options.separator === 'string' ? options.separator : '\n';
        const normalizedText = String(text || '').replace(/^\s+/, '');
        if (!normalizedText) return false;

        const baseText = String(editor.getValue() || '').replace(/\s+$/, '');
        const spacer = baseText ? separator : '';
        editor.setValue(`${baseText}${spacer}${normalizedText}`);
        editor.focus();
        if (typeof editor.setCursorToEnd === 'function') {
            editor.setCursorToEnd();
        }
        return true;
    }

    /**
     * Appends one reply target token in inline style:
     * @user [#floor](url)
     * 向回复框按行内格式追加一个回复对象 token。
     */
    async function appendReplyTargetToken(token) {
        const editor = await ensureReplyEditorReady();
        if (!editor) {
            showToast('未找到回复输入框，已尝试打开编辑器但失败');
            return false;
        }
        const text = String(token || '').trim();
        if (!text) return false;

        const baseText = editor.getValue();
        const spacer = baseText && !/\s$/.test(baseText) ? ' ' : '';
        editor.setValue(`${baseText}${spacer}${text} `);
        editor.focus();
        if (typeof editor.setCursorToEnd === 'function') {
            editor.setCursorToEnd();
        }
        return true;
    }

    function getCommentSourcePage(comment) {
        return (comment?.dataset?.nsSourcePage || `${window.location.origin}${window.location.pathname}`).split('#')[0];
    }

    function getCommentFloorId(comment) {
        const id = (comment?.getAttribute?.('id') || '').trim().replace(/^#/, '');
        if (id) return id;
        const floorText = comment?.querySelector?.(':scope > .nsk-content-meta-info .floor-link')?.textContent?.trim() || '';
        return floorText.replace(/^#/, '').trim();
    }

    /**
     * Builds reply token: @user [#floor](url)
     * 构造回复 token：@user [#floor](url)
     */
    function buildReplyTargetToken(comment) {
        const author = extractAuthorName(comment);
        const floorId = getCommentFloorId(comment);
        const floorLabel = `#${floorId || '?'}`;
        const sourcePage = getCommentSourcePage(comment);
        const floorUrl = floorId ? `${sourcePage}#${floorId}` : sourcePage;

        if (author && author !== 'unknown') {
            return floorUrl ? `@${author} [${floorLabel}](${floorUrl})` : `@${author} ${floorLabel}`;
        }
        return floorUrl ? `[${floorLabel}](${floorUrl})` : floorLabel;
    }

    /**
     * Gets created time text from comment meta, if available.
     * 获取评论发布时间文本（若可用）。
     */
    function getCommentCreatedTimeText(comment) {
        const timeNode = comment?.querySelector?.(':scope > .nsk-content-meta-info .content-info .date-created time');
        if (!timeNode) return '';
        const titleText = (timeNode.getAttribute('title') || '').trim();
        if (titleText) return titleText;
        return String(timeNode.textContent || '').trim();
    }

    function normalizeInlineSpaces(text) {
        return String(text || '')
            .replace(/\u00a0/g, ' ')
            .replace(/[ \t]+/g, ' ')
            .replace(/\s+([,.!?;:)\]])/g, '$1')
            .replace(/([(\[])\s+/g, '$1')
            .trim();
    }

    function renderInlineNodeToText(node) {
        if (!node) return '';
        if (node.nodeType === Node.TEXT_NODE) {
            // Treat template/indent newlines as plain spaces; real line-breaks are handled by <br>.
            // 将模板缩进换行视为普通空格；真实换行由 <br> 负责。
            return String(node.nodeValue || '').replace(/\s+/g, ' ');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return '';
        }

        const tag = String(node.tagName || '').toLowerCase();
        if (tag === 'br') return '\n';
        if (node.classList?.contains('utags_ul') || node.classList?.contains('utags_li') || node.classList?.contains('utags_text_tag')) {
            return '';
        }

        if (tag === 'a') {
            const rawText = normalizeInlineSpaces(node.textContent || '');
            if (!rawText) return '';
            const href = node.getAttribute('href') || node.href || '';
            if (!href) return rawText;

            const absoluteHref = /^https?:\/\//i.test(href)
                ? href
                : `${window.location.origin}${href.startsWith('/') ? href : `/${href}`}`;

            // Keep @mention plain; keep floor links as markdown; other links as markdown.
            // @提及保持纯文本；楼层链接与其他链接保持 Markdown 链接。
            if (rawText.startsWith('@')) return rawText;
            return `[${rawText}](${absoluteHref})`;
        }

        let out = '';
        node.childNodes.forEach(child => {
            out += renderInlineNodeToText(child);
        });
        return out;
    }

    function extractCompactQuoteLines(comment, maxParagraphs = 10, maxChars = 2600) {
        const postContent = comment?.querySelector?.(':scope > .post-content');
        if (!postContent) return [];

        const cloned = postContent.cloneNode(true);
        cloned.querySelectorAll('.cross-page-quote, blockquote').forEach(node => node.remove());
        cloned.querySelectorAll('.utags_ul, .utags_li, .utags_text_tag, .utags_captain_tag').forEach(node => node.remove());

        const blocks = Array.from(cloned.children).length ? Array.from(cloned.children) : [cloned];
        const paragraphs = [];
        blocks.forEach(block => {
            const inline = renderInlineNodeToText(block)
                .replace(/\r\n?/g, '\n')
                .split('\n')
                .map(line => normalizeInlineSpaces(line))
                .filter(Boolean)
                .filter(line => !/(发布于|编辑于)/.test(line));
            if (inline.length) {
                paragraphs.push(inline);
            }
        });

        if (!paragraphs.length) return [];

        const output = [];
        let used = 0;
        const pickedParagraphs = paragraphs.slice(0, Math.max(1, maxParagraphs));

        for (let i = 0; i < pickedParagraphs.length; i += 1) {
            if (i > 0) {
                output.push('');
            }
            const paraLines = pickedParagraphs[i];
            for (const line of paraLines) {
                if (used >= maxChars) break;
                const remain = maxChars - used;
                let next = line;
                if (next.length > remain) {
                    next = `${next.slice(0, Math.max(0, remain - 1)).trimEnd()}…`;
                }
                if (!next) continue;
                output.push(next);
                used += next.length;
                if (next.endsWith('…')) break;
            }
            if (used >= maxChars) break;
        }
        return output;
    }

    /**
     * Builds compact markdown quote block.
     * 构建紧凑型 Markdown 引用块。
     */
    function buildCompactQuoteBlock(comment) {
        const header = buildReplyTargetToken(comment);
        const createdTimeText = getCommentCreatedTimeText(comment);
        const headerWithMeta = createdTimeText ? `${header} 发布于${createdTimeText}` : header;
        const lines = extractCompactQuoteLines(comment);
        const allLines = [`> ${headerWithMeta}`];
        lines.forEach(line => allLines.push(line ? `> ${line}` : '> '));
        return allLines.join('\n') + '\n\n';
    }

    /**
     * Gets refract headers from runtime context when available.
     * 从运行时上下文尽量提取 refract 头。
     */
    function getRefractHeaders() {
        const headers = {};
        const ls = (key) => {
            try {
                return localStorage.getItem(key) || '';
            } catch (_) {
                return '';
            }
        };
        const key = window.refractKey || window.refract?.key || ls('refract-key') || ls('refractKey');
        const sign = window.refractSign || window.refract?.sign || ls('refract-sign') || ls('refractSign');
        const version = window.refractVersion || window.refract?.version || ls('refract-version') || ls('refractVersion');
        if (key) headers['refract-key'] = String(key);
        if (sign) headers['refract-sign'] = String(sign);
        if (version) headers['refract-version'] = String(version);
        return headers;
    }

    function isActionResponseSuccess(response, data, text) {
        if (data && typeof data === 'object') {
            if ('success' in data) return Boolean(data.success);
            if ('ok' in data) return Boolean(data.ok);
            if ('status' in data && [0, 1, 200].includes(Number(data.status))) return true;
            if ('code' in data && [0, 1, 200].includes(Number(data.code))) return true;
            if ('message' in data && /(成功|success|ok)/i.test(String(data.message))) return true;
            if ('msg' in data && /(成功|success|ok)/i.test(String(data.msg))) return true;
        }
        if (/(成功|success|ok)/i.test(String(text || ''))) return true;
        return Boolean(response?.ok);
    }

    async function postAction(url, body, extraHeaders = {}) {
        const response = await fetch(url, {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
                ...extraHeaders
            },
            body: JSON.stringify(body)
        });
        const text = await response.text();
        let data = null;
        try {
            data = JSON.parse(text);
        } catch (_) { }
        return { response, text, data };
    }

    /**
     * Calls known comment interaction APIs directly.
     * 直接调用已知的评论交互接口。
     */
    async function callKnownActionApi(actionKey, commentId) {
        const numericId = Number(commentId);
        if (!Number.isFinite(numericId)) {
            return { ok: false, message: '无效评论 ID', unsupported: false };
        }

        try {
            if (actionKey === 'like') {
                // 先走你抓到的 /aics/upvote，失败再尝试 statistics/upvote。
                // Prefer /aics/upvote, then fallback to statistics/upvote.
                const primary = await postAction('/aics/upvote', { commentId: numericId, action: 'add' }, { 'accept': 'application/json, text/plain, */*' });
                if (isActionResponseSuccess(primary.response, primary.data, primary.text)) {
                    return { ok: true, message: 'ok', unsupported: false };
                }
                const secondary = await postAction('/api/statistics/upvote', { commentId: numericId, action: 'add' }, getRefractHeaders());
                if (isActionResponseSuccess(secondary.response, secondary.data, secondary.text)) {
                    return { ok: true, message: 'ok', unsupported: false };
                }
                return {
                    ok: false,
                    message: (secondary.data && (secondary.data.message || secondary.data.msg)) || secondary.text || primary.text || '点赞接口失败',
                    unsupported: false
                };
            }

            if (actionKey === 'chicken') {
                const res = await postAction('/api/statistics/like', { commentId: numericId, action: 'add' });
                return {
                    ok: isActionResponseSuccess(res.response, res.data, res.text),
                    message: (res.data && (res.data.message || res.data.msg)) || res.text || '加鸡腿接口失败',
                    unsupported: false
                };
            }

            if (actionKey === 'dislike') {
                const res = await postAction('/api/statistics/dislike', { commentId: numericId, action: 'add' });
                return {
                    ok: isActionResponseSuccess(res.response, res.data, res.text),
                    message: (res.data && (res.data.message || res.data.msg)) || res.text || '反对接口失败',
                    unsupported: false
                };
            }

            // 收藏接口暂未确认
            // Favorite endpoint is still unknown.
            return { ok: false, message: '未找到收藏接口', unsupported: true };
        } catch (error) {
            return { ok: false, message: String(error?.message || error || '接口请求失败'), unsupported: false };
        }
    }

    /**
     * Executes one fallback menu action for a specific comment.
     * 执行回填菜单动作。
     */
    let isActionRunning = false;
    async function runFallbackMenuAction(actionKey, comment) {
        if (!actionKey || !comment) return;
        if (isActionRunning) return;
        isActionRunning = true;
        try {
            await _runFallbackMenuActionInner(actionKey, comment);
        } finally {
            isActionRunning = false;
        }
    }
    async function _runFallbackMenuActionInner(actionKey, comment) {
        const author = extractAuthorName(comment);
        const floorId = getCommentFloorId(comment);
        const floor = `#${floorId || '?'}`;
        const authorPrefix = author && author !== 'unknown' ? `@${author} ` : '';

        if (actionKey === 'reply') {
            const token = buildReplyTargetToken(comment);
            const ok = await appendReplyTargetToken(token);
            if (ok) showToast(`已添加回复对象 ${floor}`);
            return;
        }

        if (actionKey === 'quote') {
            const quoteText = buildCompactQuoteBlock(comment);
            const ok = await appendToReplyTextarea(quoteText, { separator: '\n\n' });
            if (ok) showToast(`已插入引用 ${floor}`);
            return;
        }

        if (['like', 'chicken', 'dislike', 'favorite'].includes(actionKey)) {
            const commentId = comment.getAttribute('data-comment-id') || '';
            if (!commentId) {
                await nsAlert(`${getActionDisplayName(actionKey)}失败：缺少评论 ID`);
                return;
            }

            // --- Confirmation dialogs matching the official NodeSeek behavior ---
            // --- 与官方一致的确认对话框流程 ---
            if (actionKey === 'chicken') {
                const isFree = await checkFreeLikeStatus();
                const confirmMsg = isFree
                    ? '是否投喂鸡腿，本次投喂免费'
                    : '是否投喂鸡腿，这将消耗你一个鸡腿';
                const confirmed = await nsConfirm(confirmMsg);
                if (!confirmed) return;
            }
            if (actionKey === 'dislike') {
                const confirmed = await nsConfirm('是否反对该回答，这将消耗你两个鸡腿');
                if (!confirmed) return;
            }

            const apiResult = await callKnownActionApi(actionKey, commentId);
            if (apiResult.ok) {
                // 点赞成功无需弹窗，与官方行为一致
                // Upvote success needs no popup, matching official behavior.
                if (actionKey !== 'like') {
                    showToast(`${getActionDisplayName(actionKey)}成功`);
                }
                return;
            }
            // 失败时使用官方 msc 弹窗展示错误信息
            // On failure, show error via official msc dialog.
            await nsAlert(apiResult.message || `${getActionDisplayName(actionKey)}失败`);
            return;
        }

        showToast('未知操作');
    }

    let hasBoundFallbackMenuDelegation = false;
    let hasBoundNestedStripeToggleDelegation = false;

    /**
     * Binds delegated click handlers for both fallback and native menus.
     * 为回填菜单和原生菜单绑定事件委托。
     */
    function bindFallbackMenuDelegation() {
        if (hasBoundFallbackMenuDelegation) return;
        hasBoundFallbackMenuDelegation = true;

        // 1. Fallback menu delegation (imported comments).
        // 回填菜单委托（跨页导入评论）。
        window.addEventListener('click', (event) => {
            const menuItem = event.target?.closest?.('.comment-menu.ns-fallback-menu > .menu-item');
            if (!menuItem) return;
            const comment = menuItem.closest('.content-item');
            if (!comment) return;

            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') {
                event.stopImmediatePropagation();
            }

            const actionKey = menuItem.dataset.nsFallbackAction || normalizeMenuAction(getMenuItemLabel(menuItem));
            if (!actionKey) return;
            runFallbackMenuAction(actionKey, comment);
        }, true);

        // 2. Native menu interception for reply/quote — opens our fixed bottom editor panel
        //    instead of the forum's default scroll-to-bottom behavior.
        // 拦截原生菜单的回复/引用点击，使用脚本的底部面板编辑器替代论坛默认的滚动行为。
        window.addEventListener('click', (event) => {
            const menuItem = event.target?.closest?.('.comment-menu:not(.ns-fallback-menu) > .menu-item');
            if (!menuItem) return;

            const actionKey = normalizeMenuAction(getMenuItemLabel(menuItem));
            // Only intercept reply and quote — leave other actions (like, chicken, etc) to native handlers.
            // 仅拦截回复和引用，其他操作（点赞等）保留原生行为。
            if (actionKey !== 'reply' && actionKey !== 'quote') return;

            const comment = menuItem.closest('.content-item');
            if (!comment) return;

            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') {
                event.stopImmediatePropagation();
            }

            runFallbackMenuAction(actionKey, comment);
        }, true);
    }

    /**
     * Toggles one nested floor card's collapsed visibility.
     * 切换单条嵌套楼层卡片的折叠可见状态。
     */
    function toggleNestedFloorVisibility(comment) {
        if (!comment || !comment.classList || !comment.classList.contains('is-nested')) return;
        const hidden = comment.classList.toggle('ns-floor-hidden');
        comment.dataset.nsFloorHidden = hidden ? '1' : '0';
    }

    /**
     * Binds delegated click handler for left-stripe floor toggle.
     * 绑定左侧彩条点击折叠的事件委托。
     */
    function bindNestedStripeToggleDelegation() {
        if (hasBoundNestedStripeToggleDelegation) return;
        hasBoundNestedStripeToggleDelegation = true;

        window.addEventListener('click', (event) => {
            const nestedComment = event.target?.closest?.('.nested-replies-container > .content-item.is-nested');
            if (!nestedComment) return;

            const rect = nestedComment.getBoundingClientRect();
            const offsetX = event.clientX - rect.left;
            // Left rainbow-border hit area: small and precise to avoid hijacking normal clicks.
            // 左侧彩条命中区保持窄范围，避免影响正文/菜单正常点击。
            if (!Number.isFinite(offsetX) || offsetX < -2 || offsetX > 8) {
                return;
            }

            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') {
                event.stopImmediatePropagation();
            }

            toggleNestedFloorVisibility(nestedComment);
        }, true);
    }

    /**
     * Builds a fallback menu template from an existing native menu.
     * 从已有原生菜单构建回填模板（仅保留核心操作项）。
     */
    function buildFallbackMenuTemplate(commentsContainer) {
        if (!commentsContainer) return null;
        const keepActions = new Set(['like', 'chicken', 'dislike', 'favorite', 'quote', 'reply']);
        const nativeMenus = Array.from(commentsContainer.querySelectorAll('.content-item > .comment-menu:not(.ns-fallback-menu)'));
        if (!nativeMenus.length) return null;

        let sourceMenu = null;
        let bestScore = -1;
        nativeMenus.forEach(menu => {
            const score = Array.from(menu.querySelectorAll(':scope > .menu-item')).reduce((acc, item) => {
                const action = normalizeMenuAction(getMenuItemLabel(item));
                return acc + (keepActions.has(action) ? 1 : 0);
            }, 0);
            if (score > bestScore) {
                bestScore = score;
                sourceMenu = menu;
            }
        });
        if (!sourceMenu) return null;

        const fallbackMenu = sourceMenu.cloneNode(false);
        fallbackMenu.classList.add('ns-fallback-menu');

        Array.from(sourceMenu.querySelectorAll(':scope > .menu-item')).forEach(menuItem => {
            const action = normalizeMenuAction(getMenuItemLabel(menuItem));
            if (!keepActions.has(action)) return;

            const clonedItem = menuItem.cloneNode(true);
            clonedItem.dataset.nsFallbackAction = action;
            const valueSpan = clonedItem.querySelector('span');
            if (valueSpan && /^\d+$/.test((valueSpan.textContent || '').trim())) {
                valueSpan.textContent = '0';
            }
            fallbackMenu.appendChild(clonedItem);
        });

        return fallbackMenu.children.length ? fallbackMenu : null;
    }

    /**
     * Ensures each comment has a visible action menu row.
     * 确保每层评论都有可见操作菜单行。
     */
    function ensureCommentMenusVisible() {
        const commentsContainer = getCommentsContainer();
        if (!commentsContainer) return;

        const fallbackTemplate = buildFallbackMenuTemplate(commentsContainer);
        if (!fallbackTemplate) return;

        const currentPage = `${window.location.origin}${window.location.pathname}`.split('#')[0];
        const allComments = Array.from(commentsContainer.querySelectorAll('.content-item'));
        allComments.forEach(comment => {
            const nativeMenu = comment.querySelector(':scope > .comment-menu:not(.ns-fallback-menu)');
            const fallbackMenu = comment.querySelector(':scope > .comment-menu.ns-fallback-menu');
            const sourcePage = (comment.dataset.nsSourcePage || '').split('#')[0];
            const isImportedComment = Boolean(sourcePage && sourcePage !== currentPage);

            // Imported comments should always use fallback menu to avoid dead/jumpy native handlers.
            // 跨页导入评论强制使用回填菜单，避免原生菜单无效或触发跳转。
            if (isImportedComment && nativeMenu) {
                nativeMenu.remove();
            }

            // Native menu exists on local page: remove stale fallback if any.
            // 当前页原生菜单存在时，清理回填菜单。
            if (!isImportedComment && nativeMenu) {
                if (fallbackMenu) fallbackMenu.remove();
                return;
            }

            // Reuse existing fallback if its structure matches the template (avoids DOM churn).
            // 已有回填菜单且结构一致时跳过重建（避免 MutationObserver 循环重建导致点击失效）。
            if (fallbackMenu) {
                const existingCount = fallbackMenu.querySelectorAll(':scope > .menu-item').length;
                const templateCount = fallbackTemplate.querySelectorAll(':scope > .menu-item').length;
                if (existingCount === templateCount) {
                    return;
                }
                fallbackMenu.remove();
            }

            const clonedMenu = fallbackTemplate.cloneNode(true);
            const mount = comment.querySelector(':scope > .comment-menu-mount');
            if (mount) {
                mount.insertAdjacentElement('afterend', clonedMenu);
            } else {
                const nestedToggle = comment.querySelector(':scope > .nested-collapse-toggle');
                if (nestedToggle) {
                    nestedToggle.insertAdjacentElement('beforebegin', clonedMenu);
                } else {
                    comment.appendChild(clonedMenu);
                }
            }
        });
    }

    /**
     * Processes cross-page quote tasks with concurrency + loading skeleton.
     * 并发处理跨页引用，并显示加载骨架屏。
     */
    async function processCrossPageQuotesSeparately() {
        const taskQueue = commentsToProcessForCrossQuotesGlobal
            .map(quoteData => {
                const postContent = quoteData.currentComment.querySelector('.post-content');
                if (!postContent) return null;
                const skeleton = createCrossPageQuoteSkeleton(quoteData.parentFloorId, quoteData.initialAuthorName || '');
                postContent.prepend(skeleton);
                return { ...quoteData, skeleton };
            })
            .filter(Boolean);

        if (!taskQueue.length) {
            return;
        }

        const workerCount = Math.min(settings.crossQuoteConcurrency, taskQueue.length);
        let cursor = 0;

        async function worker() {
            while (cursor < taskQueue.length) {
                const taskIndex = cursor;
                cursor += 1;
                const task = taskQueue[taskIndex];
                if (!task) continue;

                try {
                    const parsedQuoteData = await fetchAndParseQuoteData(
                        task.replyHref || task.replyLink?.href || '',
                        task.parentFloorId,
                        task.initialAuthorName
                    );
                    const expectedAuthor = normalizeUsername(task.initialAuthorName || '');
                    const actualAuthor = normalizeUsername(parsedQuoteData.author || '');
                    const mismatchHint =
                        expectedAuthor &&
                            actualAuthor &&
                            parsedQuoteData.author !== 'unknown' &&
                            expectedAuthor !== actualAuthor
                            ? `引用用户可能不一致：链接里是 @${task.initialAuthorName}，楼层作者是 @${parsedQuoteData.author}`
                            : '';
                    const blockquote = createCrossPageQuote(
                        parsedQuoteData.author,
                        parsedQuoteData.floorId || task.parentFloorId,
                        parsedQuoteData.content,
                        parsedQuoteData.originalPostUrl,
                        parsedQuoteData.avatarUrl,
                        parsedQuoteData.postTime,
                        mismatchHint
                    );
                    task.skeleton.replaceWith(blockquote);
                } catch (error) {
                    const blockquote = createCrossPageQuote(
                        task.initialAuthorName || 'unknown',
                        task.parentFloorId,
                        '加载失败',
                        task.replyHref || task.replyLink?.href || '',
                        null,
                        null
                    );
                    task.skeleton.replaceWith(blockquote);
                }
            }
        }

        await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }

    // --- 6. Initialization / 初始化 ---
    let isPipelineRunning = false;
    let shouldRerunPipeline = false;
    let processTimer = null;
    const processingModules = {
        threading: [
            { id: 'dedupe-dom', label: '去重阶段', run: dedupeCommentsInDom },
            { id: 'same-page-nesting', label: '同页嵌套阶段', run: processComments },
            { id: 'mention-nesting', label: '提及嵌套阶段', run: processMentionsSeparately },
            { id: 'signature-dedupe', label: '签名去重阶段', run: dedupeSignaturesInThreads }
        ],
        menu: [
            { id: 'menu-fallback', label: '菜单回填阶段', run: ensureCommentMenusVisible }
        ],
        quotes: [
            { id: 'cross-page-quotes', label: '跨页引用阶段', run: processCrossPageQuotesSeparately }
        ]
    };

    function getProcessingStages() {
        return [
            ...processingModules.threading,
            ...processingModules.menu,
            ...processingModules.quotes
        ];
    }

    const stageIdGroups = {
        threading: processingModules.threading.map(stage => stage.id),
        menu: processingModules.menu.map(stage => stage.id),
        quotes: processingModules.quotes.map(stage => stage.id)
    };
    stageIdGroups.all = [
        ...stageIdGroups.threading,
        ...stageIdGroups.menu,
        ...stageIdGroups.quotes
    ];

    let pendingStageIds = new Set(stageIdGroups.all);

    function markStagesDirty(stageIds = stageIdGroups.all) {
        const ids = Array.isArray(stageIds) ? stageIds : [stageIds];
        ids.forEach(id => {
            if (!id) return;
            if (!stageIdGroups.all.includes(id)) return;
            pendingStageIds.add(id);
        });
    }

    function getPendingStagesInOrder() {
        if (!pendingStageIds.size) return [];
        return getProcessingStages().filter(stage => pendingStageIds.has(stage.id));
    }

    async function runProcessingPipeline() {
        if (isPipelineRunning) {
            shouldRerunPipeline = true;
            return;
        }
        if (isActionRunning) {
            shouldRerunPipeline = true;
            if (!processTimer) {
                processTimer = setTimeout(() => {
                    processTimer = null;
                    runProcessingPipeline();
                }, 180);
            }
            return;
        }

        const stagesToRun = getPendingStagesInOrder();
        if (!stagesToRun.length) {
            shouldRerunPipeline = false;
            return;
        }

        stagesToRun.forEach(stage => pendingStageIds.delete(stage.id));

        isPipelineRunning = true;
        try {
            for (const stage of stagesToRun) {
                try {
                    await stage.run();
                } catch (error) {
                    console.warn(`[NodeSeek Threads] ${stage.label}失败`, error);
                }
            }
        } finally {
            isPipelineRunning = false;
            if (shouldRerunPipeline || pendingStageIds.size) {
                shouldRerunPipeline = false;
                setTimeout(() => {
                    runProcessingPipeline();
                }, 0);
            }
        }
    }

    function scheduleProcessingPipeline(stageIds = stageIdGroups.all, delay = 260) {
        if (Array.isArray(stageIds) ? stageIds.length > 0 : Boolean(stageIds)) {
            markStagesDirty(stageIds);
        }
        if (processTimer) {
            clearTimeout(processTimer);
        }
        processTimer = setTimeout(() => {
            processTimer = null;
            runProcessingPipeline();
        }, delay);
    }

    function isElementNode(node) {
        return Boolean(node && node.nodeType === Node.ELEMENT_NODE);
    }

    function classifyMutationStageIds(mutations) {
        let structuralChanged = false;
        let menuChanged = false;

        for (const mutation of mutations) {
            const target = isElementNode(mutation.target) ? mutation.target : null;
            const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];

            if (!changedNodes.length) {
                if (target && target.closest('.comments')) {
                    structuralChanged = true;
                    break;
                }
                continue;
            }

            for (const node of changedNodes) {
                if (!isElementNode(node)) continue;

                if (node.matches('.ns-toast-container, .msc-confirm') || node.closest('.ns-toast-container, .msc-confirm')) {
                    continue;
                }

                const isQuoteMutation = node.matches('.cross-page-quote, .ns-skeleton-line')
                    || Boolean(node.querySelector('.cross-page-quote, .ns-skeleton-line'))
                    || Boolean(target && (target.matches('.cross-page-quote, .ns-skeleton-line') || target.closest('.cross-page-quote')));
                if (isQuoteMutation) {
                    continue;
                }

                const isMenuMutation = node.matches('.comment-menu, .menu-item')
                    || Boolean(node.closest('.comment-menu'))
                    || Boolean(node.querySelector('.comment-menu, .menu-item'))
                    || Boolean(target && (target.matches('.comment-menu, .menu-item') || target.closest('.comment-menu')));
                if (isMenuMutation) {
                    menuChanged = true;
                    continue;
                }

                const isStructuralMutation = node.matches('.content-item, .nested-replies-container')
                    || Boolean(node.querySelector('.content-item, .nested-replies-container'))
                    || Boolean(target && target.closest('.comments'));
                if (isStructuralMutation) {
                    structuralChanged = true;
                    break;
                }
            }

            if (structuralChanged) {
                break;
            }
        }

        if (structuralChanged) return stageIdGroups.all;
        if (menuChanged) return stageIdGroups.menu;
        return [];
    }

    function observeCommentsContainer(commentsContainer) {
        if (!commentsContainer) {
            console.warn('[NodeSeek Threads] 未找到评论容器，已跳过监听。');
            return;
        }
        const observer = new MutationObserver((mutations) => {
            // Ignore internal DOM churn while pipeline is already normalizing comments.
            // 流水线执行中忽略内部 DOM 抖动，避免重复全量重跑。
            if (isPipelineRunning) {
                return;
            }
            const stageIds = classifyMutationStageIds(mutations);
            if (!stageIds.length) {
                return;
            }
            scheduleProcessingPipeline(stageIds, 260);
        });
        observer.observe(commentsContainer, { childList: true, subtree: true });
    }

    async function bootstrapNodeSeekThreads() {
        registerMenuCommands();
        applyStyles();
        bindFallbackMenuDelegation();
        bindNestedStripeToggleDelegation();
        ensureMainPostJumpEntry();

        await preloadAllPagesReplies();
        await runProcessingPipeline();
        observeCommentsContainer(getCommentsContainer());
    }

    window.addEventListener('load', () => {
        bootstrapNodeSeekThreads();
    });

})();
