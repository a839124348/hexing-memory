window.__ModuleLoader__.load({
  id: "hexing-memory-ui",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    let React = require("react");

    function Icon() {
      return React.createElement("span", {
        "aria-hidden": "true",
        style: {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: "16px",
          height: "16px",
          fontSize: "15px",
          lineHeight: "1",
          color: "#ffd479",
        },
      }, "✦");
    }

    function QQIcon() {
      return React.createElement("span", {
        "aria-hidden": "true",
        style: {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: "16px",
          height: "16px",
          fontSize: "9px",
          fontWeight: "700",
          lineHeight: "1",
          color: "#9fb4ff",
        },
      }, "QQ");
    }

    function TaskIcon() {
      return React.createElement("span", {
        "aria-hidden": "true",
        style: {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: "16px",
          height: "16px",
          fontSize: "9px",
          fontWeight: "700",
          lineHeight: "1",
          color: "#8fe3ce",
        },
      }, "任");
    }

    function FramePage(title, src) {
      return function Page() {
        return React.createElement("div", {
          style: {
            display: "flex",
            flexDirection: "column",
            width: "100%",
            height: "100%",
            minHeight: 0,
            background: "#02040b",
          },
        },
          React.createElement("div", {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              padding: "8px 14px",
              borderBottom: "1px solid rgba(110,145,235,.14)",
              fontSize: "12px",
              color: "#8d9bc0",
              flex: "none",
            },
          },
            React.createElement("span", null, title),
            React.createElement("a", {
              href: src,
              target: "_blank",
              rel: "noopener noreferrer",
              style: { color: "#9fb4ff", textDecoration: "none" },
            }, "新标签打开 ↗")
          ),
          React.createElement("iframe", {
            title,
            src,
            style: {
              flex: "1 1 auto",
              width: "100%",
              minHeight: 0,
              border: "0",
              background: "#02040b",
            },
          })
        );
      };
    }
    const MemoryPage = FramePage("核星记忆 · 总览", "http://127.0.0.1:3099/");
    const QQPage = FramePage("QQ 接入", "http://127.0.0.1:3099/qq-switch");
    const TaskPage = FramePage("任务进度", "http://127.0.0.1:3099/task");

    function ToolTrimItem(props) {
      if (props && props.view === "summary") {
        return React.createElement("span", null, "工具结果太长时只保留有界结果，原始内容仍在会话日志。");
      }
      return React.createElement("iframe", {
        title: "工具结果裁剪",
        src: "http://127.0.0.1:3099/tool-trim",
        style: {
          display: "block",
          width: "100%",
          height: "620px",
          border: "0",
          borderRadius: "10px",
          background: "#02040b",
        },
      });
    }

    function installToolTrimIcon() {
      if (typeof document === "undefined") return;
      if (document.querySelector("style[data-jiandu-icon]")) return;
      const svg = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" fill="none">',
        '<rect x="7.5" y="5.5" width="6" height="25" rx="2" stroke="#6f8cff" stroke-width="2"/>',
        '<rect x="15" y="5.5" width="6" height="25" rx="2" stroke="#6f8cff" stroke-width="2"/>',
        '<rect x="22.5" y="5.5" width="6" height="25" rx="2" stroke="#6f8cff" stroke-width="2"/>',
        '<path d="M7 12h22M7 24h22" stroke="#8fe3ce" stroke-width="2" stroke-linecap="round"/>',
        '</svg>',
      ].join("");
      const url = "data:image/svg+xml," + encodeURIComponent(svg);
      const style = document.createElement("style");
      style.dataset.jianduIcon = "1";
      style.textContent = [
        '[data-plugin-item="hexing-tool-trim"] [class*="cardIcon"] > svg,',
        '[data-plugin-item-detail="hexing-tool-trim"] [class*="cardIcon"] > svg { display: none; }',
        '[data-plugin-item="hexing-tool-trim"] [class*="cardIcon"]::after,',
        '[data-plugin-item-detail="hexing-tool-trim"] [class*="cardIcon"]::after {',
        '  content: "";',
        '  display: block;',
        '  width: 36px;',
        '  height: 36px;',
        '  background: url("' + url + '") center / contain no-repeat;',
        '}',
      ].join("\n");
      document.head.appendChild(style);
    }

    const JIANDU_API = "http://127.0.0.1:3099";

    function JianduUpdateToast() {
      const [info, setInfo] = React.useState(null);
      const [phase, setPhase] = React.useState("idle");
      const [message, setMessage] = React.useState("");
      const frameRef = React.useRef(null);

      React.useEffect(() => {
        const onMessage = (event) => {
          if (event.origin !== JIANDU_API) return;
          const data = event.data;
          if (!data || typeof data !== "object") return;
          if (data.type === "jiandu-update-status") {
            if (data.ok === false || !data.updateAvailable) return;
            let dismissed = "";
            try { dismissed = window.localStorage.getItem("jiandu-update-dismissed") || ""; } catch (_) { /* ignore */ }
            if (dismissed === String(data.latest)) return;
            setInfo(data);
            setPhase("available");
            return;
          }
          if (data.type === "jiandu-update-result") {
            if (data.ok === false) {
              setPhase("error");
              setMessage(data.error || "更新失败");
              return;
            }
            setInfo((previous) => ({ ...(previous || {}), ...data }));
            setPhase("done");
          }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
      }, []);

      const bridge = React.createElement("iframe", {
        ref: frameRef,
        src: JIANDU_API + "/tool-trim?bridge=1",
        title: "简牍更新检查",
        tabIndex: -1,
        "aria-hidden": "true",
        style: {
          position: "fixed",
          left: "-9999px",
          top: "-9999px",
          width: "1px",
          height: "1px",
          opacity: 0,
          pointerEvents: "none",
          border: 0,
        },
      });

      if (phase === "idle" || !info) return bridge;

      const dismiss = () => {
        try { window.localStorage.setItem("jiandu-update-dismissed", String(info.latest)); } catch (_) { /* ignore */ }
        setPhase("idle");
      };

      const apply = () => {
        setPhase("applying");
        setMessage("");
        const win = frameRef.current && frameRef.current.contentWindow;
        if (!win) {
          setPhase("error");
          setMessage("更新页还没有加载好，请稍后再试");
          return;
        }
        win.postMessage({ type: "jiandu-update-apply" }, JIANDU_API);
      };

      const wrap = {
        position: "fixed",
        right: "24px",
        bottom: "24px",
        zIndex: 10000,
        width: "360px",
        maxWidth: "calc(100vw - 32px)",
        padding: "16px",
        borderRadius: "14px",
        border: "1px solid #e3e6ee",
        background: "#ffffff",
        color: "#1d2433",
        boxShadow: "0 12px 36px rgba(20, 30, 60, .18)",
        fontFamily: 'ui-sans-serif, "Microsoft YaHei", sans-serif',
      };
      const titleRow = { display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" };
      const badge = {
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        height: "20px", padding: "0 7px", borderRadius: "6px",
        background: "rgba(111, 140, 255, .12)", color: "#4f6bd8",
        fontSize: "11px", fontWeight: 700,
      };
      const title = { fontSize: "14px", fontWeight: 650 };
      const text = { fontSize: "12px", lineHeight: 1.7, color: "#66708a" };
      const actions = { display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "14px" };
      const primary = {
        border: 0, borderRadius: "8px", padding: "7px 12px", cursor: "pointer",
        background: "#1d2433", color: "#fff", fontSize: "12px",
      };
      const secondary = {
        border: "1px solid #e3e6ee", borderRadius: "8px", padding: "7px 12px",
        cursor: "pointer", background: "#fff", color: "#66708a", fontSize: "12px",
      };
      const ok = { marginTop: "10px", padding: "8px 10px", borderRadius: "8px", background: "#f1f8f5", color: "#1f7a5c", fontSize: "12px", lineHeight: 1.6 };
      const err = { marginTop: "10px", padding: "8px 10px", borderRadius: "8px", background: "#fff1f1", color: "#b64a4a", fontSize: "12px", lineHeight: 1.6, wordBreak: "break-all" };

      return React.createElement(React.Fragment, null,
        bridge,
        React.createElement("div", { style: wrap, role: "status" },
          React.createElement("div", { style: titleRow },
            React.createElement("span", { style: badge }, "简牍"),
            React.createElement("span", { style: title }, phase === "done" ? "已更新" : "发现新版本")
          ),
          React.createElement("div", { style: text },
            phase === "done"
              ? "新版本已经替换，重启 DSH 后加载。"
              : "v" + info.current + " → v" + info.latest + "。更新前会先备份当前版本，更新后需要重启 DSH。"
          ),
          phase === "applying" ? React.createElement("div", { style: ok }, "正在下载并备份，请稍候…") : null,
          phase === "done" ? React.createElement("div", { style: ok },
            "已更新到 v" + (info.to || info.latest) + "，重启 DSH 生效。"
            + (info.backup ? " 备份：" + info.backup : "")
          ) : null,
          phase === "error" ? React.createElement("div", { style: err }, message) : null,
          React.createElement("div", { style: actions },
            phase === "available" ? React.createElement("button", { type: "button", style: primary, onClick: apply }, "更新并备份") : null,
            phase === "available" ? React.createElement("button", { type: "button", style: secondary, onClick: dismiss }, "稍后") : null,
            phase === "done" ? React.createElement("button", { type: "button", style: primary, onClick: () => setPhase("idle") }, "知道了") : null,
            phase === "error" ? React.createElement("button", { type: "button", style: secondary, onClick: dismiss }, "关闭") : null
          )
        )
      );
    }

    function VoiceSessionToggle(props) {
      const sessionId = String((props && props.sessionId) || "");
      const [mode, setMode] = React.useState("off");
      const enabled = mode !== "off";
      const [phase, setPhase] = React.useState("loading");
      const [message, setMessage] = React.useState("");
      const [pendingAudio, setPendingAudio] = React.useState("");
      const [provider, setProvider] = React.useState("");
      const [fallback, setFallback] = React.useState(false);
      const [marker, setMarker] = React.useState(null);
      const [lastAudio, setLastAudio] = React.useState(null);
      const frameRef = React.useRef(null);
      const audioRef = React.useRef(null);
      const markerTimer = React.useRef(null);

      const voiceQueue = React.useRef([]);
      const playingRef = React.useRef(false);
      const pumpVoiceQueue = () => {
        if (playingRef.current) return;
        const next = voiceQueue.current.shift();
        if (!next) return;
        playingRef.current = true;
        let audio;
        try {
          audio = new Audio(next);
        } catch (_) {
          playingRef.current = false;
          voiceQueue.current = [];
          setPendingAudio(next);
          return;
        }
        audioRef.current = audio;
        const finish = () => {
          if (audioRef.current === audio) audioRef.current = null;
          playingRef.current = false;
          setTimeout(() => pumpVoiceQueue(), 150);
        };
        audio.onended = finish;
        audio.onerror = finish;
        audio.play().then(() => setPendingAudio("")).catch(() => {
          playingRef.current = false;
          voiceQueue.current = [];
          setPendingAudio(next);
        });
      };
      const play = (url) => {
        voiceQueue.current.push(url);
        pumpVoiceQueue();
      };

      React.useEffect(() => {
        if (!sessionId) return undefined;
        const onMessage = (event) => {
          if (event.origin !== JIANDU_API) return;
          const data = event.data;
          if (!data || data.session !== sessionId) return;
          if (data.type === "voice-session-state") {
            setMode(data.mode === "tool" ? "tool" : (data.mode === "auto" || data.enabled ? "auto" : "off"));
            setPhase("ready");
            setMessage(data.error ? String(data.error) : "");
            if (data.provider) setProvider(String(data.provider));
            setFallback(!!data.fallback);
            return;
          }
          if (data.type === "voice-session-audio" && data.item && data.item.url) {
            if (data.item.provider) setProvider(String(data.item.provider));
            setFallback(!!data.item.fallback);
            setLastAudio({ url: String(data.item.url) });
            setMarker({
              provider: data.item.provider === "breeze" ? "Breeze"
                : (data.item.provider === "deepseek" ? "DeepSeek" : "语音"),
              fallback: !!data.item.fallback,
              note: String(data.item.note || ""),
              text: String(data.item.text || "").replace(/\s+/g, " ").slice(0, 80),
            });
            if (markerTimer.current) clearTimeout(markerTimer.current);
            markerTimer.current = setTimeout(() => setMarker(null), 6000);
            play(String(data.item.url));
          }
        };
        window.addEventListener("message", onMessage);
        return () => {
          window.removeEventListener("message", onMessage);
          if (markerTimer.current) clearTimeout(markerTimer.current);
          voiceQueue.current = [];
          playingRef.current = false;
          if (audioRef.current) {
            try { audioRef.current.pause(); } catch (_) { /* ignore */ }
            audioRef.current = null;
          }
        };
      }, [sessionId]);

      if (!sessionId) return null;

      const toggle = () => {
        const win = frameRef.current && frameRef.current.contentWindow;
        if (!win) {
          setPhase("error");
          setMessage("语音桥接还没加载好");
          return;
        }
        const order = ["off", "auto", "tool"];
        const next = order[(order.indexOf(mode) + 1) % order.length];
        setMode(next);
        setMessage("");
        win.postMessage({ type: "voice-session-mode", mode: next }, JIANDU_API);
      };

      const frame = React.createElement("iframe", {
        ref: frameRef,
        src: JIANDU_API + "/voice-session?session=" + encodeURIComponent(sessionId),
        title: "语音会话桥接",
        tabIndex: -1,
        "aria-hidden": "true",
        style: {
          position: "fixed",
          left: "-9999px",
          top: "-9999px",
          width: "1px",
          height: "1px",
          opacity: 0,
          pointerEvents: "none",
          border: 0,
        },
      });

      const providerLabel = provider === "breeze" ? "Breeze" : (provider === "deepseek" ? "DeepSeek" : "");
      const modeLabel = mode === "auto" ? "自动" : (mode === "tool" ? "工具" : "关");
      const label = "语音 " + modeLabel
        + (enabled && providerLabel ? " · " + providerLabel + (fallback ? " 回落" : "") : "");

      const button = React.createElement("button", {
        type: "button",
        onClick: toggle,
        title: message || (fallback
          ? "Breeze 失败，已回落 DeepSeek；点击切换：关 / 自动朗读 / 模型工具"
          : (mode === "tool"
            ? "语音工具模式：模型调用 voice_speak 才出声；点击切换模式"
            : "语音朗读：自动读引号里的台词；点击切换：关 / 自动 / 工具")),
        style: {
          display: "inline-flex",
          alignItems: "center",
          gap: "5px",
          border: "1px solid #e3e6ee",
          background: "#fff",
          color: enabled ? (fallback ? "#9a6a16" : "#1f7a5c") : "#66708a",
          borderRadius: "8px",
          padding: "4px 8px",
          fontSize: "12px",
          cursor: "pointer",
          fontFamily: "inherit",
          opacity: phase === "loading" ? 0.6 : 1,
        },
      },
        React.createElement("span", {
          "aria-hidden": "true",
          style: {
            width: "6px",
            height: "6px",
            borderRadius: "50%",
            background: enabled ? (fallback ? "#e0a84f" : "#37b98b") : "#b9c0cf",
          },
        }),
        label
      );

      const playButton = pendingAudio ? React.createElement("button", {
        type: "button",
        onClick: () => play(pendingAudio),
        style: {
          border: "1px solid #e3e6ee",
          background: "#fff",
          color: "#4f6bd8",
          borderRadius: "8px",
          padding: "4px 8px",
          fontSize: "12px",
          cursor: "pointer",
          fontFamily: "inherit",
          marginLeft: "4px",
        },
      }, "播放") : null;

      const replayButton = lastAudio && enabled ? React.createElement("button", {
        type: "button",
        onClick: () => play(lastAudio.url),
        title: "重播上一条语音",
        style: {
          border: "1px solid #e3e6ee",
          background: "#fff",
          color: "#1f7a5c",
          borderRadius: "8px",
          padding: "4px 8px",
          fontSize: "12px",
          cursor: "pointer",
          fontFamily: "inherit",
          marginLeft: "4px",
        },
      }, "重播") : null;

      const markerEl = marker ? React.createElement("div", {
        style: {
          position: "fixed",
          right: "24px",
          bottom: "84px",
          zIndex: 10000,
          maxWidth: "340px",
          padding: "8px 12px",
          borderRadius: "10px",
          border: "1px solid #e3e6ee",
          background: "#fff",
          color: "#1d2433",
          boxShadow: "0 8px 26px rgba(20, 30, 60, .16)",
          fontFamily: 'ui-sans-serif, "Microsoft YaHei", sans-serif',
          fontSize: "12px",
          lineHeight: 1.5,
          pointerEvents: "none",
        },
      },
        React.createElement("span", {
          style: {
            fontWeight: 700,
            color: marker.fallback ? "#9a6a16" : "#1f7a5c",
          },
        }, marker.fallback ? "语音 · " + marker.provider + " 回落" : "语音 · " + marker.provider),
        marker.text ? React.createElement("span", {
          style: { color: "#66708a", marginLeft: "7px" },
        }, marker.text) : null
      ) : null;

      return React.createElement(React.Fragment, null, frame, button, playButton, replayButton, markerEl);
    }

    function CacheReportButton(props) {
      const sessionId = String((props && props.sessionId) || "");
      if (!sessionId) return null;
      const open = () => {
        const url = JIANDU_API + "/context-report?session=" + encodeURIComponent(sessionId);
        window.open(url, "_blank", "noopener,noreferrer");
      };
      return React.createElement("button", {
        type: "button",
        onClick: open,
        title: "查看当前会话的上下文构成和缓存命中线索（只读，不进入模型上下文）",
        style: {
          display: "inline-flex",
          alignItems: "center",
          gap: "5px",
          border: "1px solid #e3e6ee",
          background: "#fff",
          color: "#4f6bd8",
          borderRadius: "8px",
          padding: "4px 8px",
          fontSize: "12px",
          cursor: "pointer",
          fontFamily: "inherit",
        },
      },
        React.createElement("span", {
          "aria-hidden": "true",
          style: {
            width: "6px",
            height: "6px",
            borderRadius: "50%",
            background: "#7d8cf0",
          },
        }),
        "缓存体检"
      );
    }

    function apply(ctx) {
      installToolTrimIcon();
      ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({
        name: "conversation.session.header.utilities",
        id: "hexing-voice-session",
        order: 20,
      }, VoiceSessionToggle));
      ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({
        name: "conversation.session.header.utilities",
        id: "hexing-cache-report",
        order: 21,
      }, CacheReportButton));
      ctx.slots.inject("shell.overlay", () => ctx.slots.register({
        name: "shell.overlay",
        id: "hexing-jiandu-update",
        order: 30,
      }, JianduUpdateToast));
      ctx.slots.inject("plugins.item", () => ctx.slots.register({
        name: "plugins.item",
        id: "hexing-tool-trim",
        order: 30,
        label: () => "工具结果裁剪",
      }, ToolTrimItem));
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main",
        key: "hexing-task",
        label: "任务进度",
      }, TaskPage));
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main",
        key: "hexing-memory",
        label: "记忆总览",
      }, MemoryPage));
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main",
        key: "hexing-qq",
        label: "QQ 接入",
      }, QQPage));
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
        name: "sidebar.panellist",
        id: "hexing-task",
        order: 19,
        label: "任务进度",
      }, TaskIcon));
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
        name: "sidebar.panellist",
        id: "hexing-memory",
        order: 20,
        label: "记忆总览",
      }, Icon));
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
        name: "sidebar.panellist",
        id: "hexing-qq",
        order: 21,
        label: "QQ 接入",
      }, QQIcon));
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    return module.exports;
  },
});
