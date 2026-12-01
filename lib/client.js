window.__ModuleLoader__.load({
	id: "dsh-aurorix-agentbook",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");

		// 入口挂到会话顶栏的 utilities 槽位。宿主的分享按钮也在同一个槽里
		// （order 30），我们排在它前面，于是落在宿主自己的按钮组中，
		// 而不是靠几何位置去猜「最右那个按钮在哪」。
		const SLOT = "conversation.session.header.utilities";
		const ENTRY_ID = "aurorix-memory";
		const PANEL_PATH = "/aurorix/";

		/**
		 * 图标：一本打开的书，和状态条上的记忆入口保持同一个符号。
		 * @returns 16×16 描边图标。
		 */
		function BookIcon() {
			return react_jsx_runtime.jsxs("svg", {
				viewBox: "0 0 24 24",
				width: 16,
				height: 16,
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.7,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				children: [
					react_jsx_runtime.jsx("path", { d: "M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v14a1.5 1.5 0 0 0-1.5-1.5H5.5A1.5 1.5 0 0 1 4 17V5.5Z" }),
					react_jsx_runtime.jsx("path", { d: "M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v14a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 0 20 17V5.5Z" }),
				],
			});
		}

		/**
		 * 顶栏的记忆入口：按钮紧跟宿主自己的按钮，点开用覆盖层装载面板。
		 * 面板本身仍是 /aurorix/ 那个页面，因此和原生面板共用同一套接口。
		 * @param props - 宿主注入的槽位属性。
		 * @returns 入口按钮与（打开时的）覆盖层。
		 */
		function MemoryEntry(props) {
			const [open, setOpen] = react.useState(false);
			const boxRef = react.useRef(null);

			// Esc 关闭：与宿主自己的弹层行为一致
			react.useEffect(() => {
				if (!open) return undefined;
				const onKey = (e) => {
					if (e.key === "Escape") setOpen(false);
				};
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [open]);

			const label = "记忆库";

			const button = react_jsx_runtime.jsxs("button", {
				type: "button",
				"data-aurorix-entry": "",
				"aria-label": label,
				title: label,
				"aria-expanded": open ? "true" : "false",
				onClick: () => setOpen((v) => !v),
				style: {
					display: "inline-flex",
					alignItems: "center",
					gap: 6,
					height: 28,
					padding: "0 8px",
					border: 0,
					borderRadius: 6,
					background: open ? "var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.14))" : "transparent",
					color: "var(--dsw-alias-label-primary, inherit)",
					font: "inherit",
					fontSize: 13,
					lineHeight: "1.2",
					cursor: "pointer",
					whiteSpace: "nowrap",
				},
				children: [
					react_jsx_runtime.jsx(BookIcon, {}),
					react_jsx_runtime.jsx("span", { children: label }),
				],
			});

			if (!open) return button;

			return react_jsx_runtime.jsxs(react.Fragment, {
				children: [
					button,
					react_jsx_runtime.jsx("div", {
						"data-aurorix-mask": "",
						onClick: () => setOpen(false),
						style: {
							position: "fixed",
							inset: 0,
							zIndex: 2147483001,
							background: "var(--dsw-alias-bg-mask-1, rgba(0,0,0,.42))",
						},
					}),
					react_jsx_runtime.jsxs("div", {
						ref: boxRef,
						role: "dialog",
						"aria-label": label,
						"data-aurorix-panel": "",
						style: {
							position: "fixed",
							zIndex: 2147483002,
							top: 52,
							right: 16,
							width: "min(560px, calc(100vw - 32px))",
							height: "min(720px, calc(100vh - 96px))",
							display: "flex",
							flexDirection: "column",
							overflow: "hidden",
							borderRadius: "var(--dsw-radius-panel, 14px)",
							background: "var(--dsw-alias-bg-layer-2, #17181b)",
							color: "var(--dsw-alias-label-primary, inherit)",
							border: "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28))",
							boxShadow: "var(--dsw-elevation-prominent, 0 24px 64px rgba(0,0,0,.45))",
						},
						children: [
							react_jsx_runtime.jsxs("div", {
								style: {
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: 10,
									padding: "9px 12px",
									borderBottom: "1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.22))",
									flex: "0 0 auto",
								},
								children: [
									react_jsx_runtime.jsx("div", {
										style: { fontWeight: 600, fontSize: 13.5 },
										children: label,
									}),
									react_jsx_runtime.jsx("button", {
										type: "button",
										"aria-label": "关闭",
										onClick: () => setOpen(false),
										style: {
											display: "inline-flex",
											alignItems: "center",
											justifyContent: "center",
											width: 26,
											height: 26,
											border: 0,
											borderRadius: 6,
											background: "transparent",
											color: "inherit",
											cursor: "pointer",
											opacity: 0.7,
										},
										children: react_jsx_runtime.jsxs("svg", {
											width: 15,
											height: 15,
											viewBox: "0 0 24 24",
											fill: "none",
											stroke: "currentColor",
											strokeWidth: 2,
											strokeLinecap: "round",
											children: [react_jsx_runtime.jsx("path", { d: "M6 6l12 12M18 6L6 18" })],
										}),
									}),
								],
							}),
							react_jsx_runtime.jsx("iframe", {
								src: PANEL_PATH,
								title: label,
								style: { flex: "1 1 auto", width: "100%", border: 0, background: "transparent" },
							}),
						],
					}),
				],
			});
		}

		/** Required client services: the slot registry only. */
		const inject = ["slots"];

		/**
		 * Client plugin body: register the header entry into the utilities slot.
		 * @param ctx - client root context.
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.slots.inject(SLOT, () => ctx.slots.register({
				name: SLOT,
				id: ENTRY_ID,
				// 排在宿主分享按钮（order 30）之前，落在它左手边
				order: 20,
			}, MemoryEntry)), "aurorix: header entry");
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
