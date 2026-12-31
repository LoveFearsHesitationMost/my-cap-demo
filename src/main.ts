import "cap-widget";
import type { CapWidget } from "cap-widget";
import "./style.css";

type StatusKind = "idle" | "progress" | "verifying" | "success" | "error";

const DEFAULT_CAP_URL = "http://localhost:3000";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) {
  throw new Error("找不到 #app 挂载节点");
}

const rawCapUrl = (import.meta.env.VITE_CAP_URL as string | undefined)?.trim() || DEFAULT_CAP_URL;
const capUrl = rawCapUrl.replace(/\/+$/, "");
const siteKey = (import.meta.env.VITE_CAP_SITE_KEY as string | undefined)?.trim() ?? "";
const configError = !siteKey ? "缺少 VITE_CAP_SITE_KEY 配置，无法加载验证组件。" : "";

// ---------- DOM 构建 ----------
const page = document.createElement("main");
page.className = "page";

const header = document.createElement("header");
header.className = "page__header";

const title = document.createElement("h1");
title.className = "page__title";
title.textContent = "Cap 验证演示";

const subtitle = document.createElement("p");
subtitle.className = "page__subtitle";
subtitle.textContent = "完成下方人机验证，页面会将令牌提交到本地服务端进行二次校验。";

header.append(title, subtitle);

const card = document.createElement("section");
card.className = "card";
card.setAttribute("aria-labelledby", "widget-heading");

const widgetHeading = document.createElement("h2");
widgetHeading.id = "widget-heading";
widgetHeading.className = "card__heading";
widgetHeading.textContent = "人机验证";

const widgetArea = document.createElement("div");
widgetArea.className = "widget-area";

const statusPanel = document.createElement("section");
statusPanel.className = "status-panel";
statusPanel.dataset.state = "idle";
statusPanel.setAttribute("aria-labelledby", "status-heading");

const statusHeading = document.createElement("h2");
statusHeading.id = "status-heading";
statusHeading.className = "status-panel__heading";
statusHeading.textContent = "验证状态";

const statusIndicator = document.createElement("span");
statusIndicator.className = "status-panel__dot";
statusIndicator.setAttribute("aria-hidden", "true");

const statusText = document.createElement("p");
statusText.className = "status-panel__text";
statusText.setAttribute("role", "status");
statusText.setAttribute("aria-live", "polite");
statusText.setAttribute("aria-atomic", "true");
statusText.textContent = "等待验证";

const statusDetail = document.createElement("p");
statusDetail.className = "status-panel__detail";
statusDetail.hidden = true;

const statusBody = document.createElement("div");
statusBody.className = "status-panel__body";
statusBody.append(statusText, statusDetail);

const statusHeader = document.createElement("div");
statusHeader.className = "status-panel__head";
statusHeader.append(statusIndicator, statusHeading);

statusPanel.append(statusHeader, statusBody);

const resetButton = document.createElement("button");
resetButton.type = "button";
resetButton.className = "button";
resetButton.textContent = "重新验证";

card.append(widgetHeading, widgetArea, statusPanel, resetButton);
page.append(header, card);
app.append(page);

// ---------- 状态管理 ----------
let generation = 0;
let widget: CapWidget | null = null;

function setStatus(kind: StatusKind, text: string, detail = "") {
  statusPanel.dataset.state = kind;
  statusText.textContent = text;
  if (detail) {
    statusDetail.textContent = detail;
    statusDetail.hidden = false;
  } else {
    statusDetail.textContent = "";
    statusDetail.hidden = true;
  }
}

function resetToIdle() {
  generation += 1;
  setStatus("idle", "等待验证");
}

function showConfigError(message: string) {
  const notice = document.createElement("p");
  notice.className = "config-error";
  notice.setAttribute("role", "alert");
  notice.textContent = message;
  widgetArea.append(notice);
  resetButton.disabled = true;
  resetButton.setAttribute("aria-disabled", "true");
  setStatus("error", "配置错误", message);
}

async function verifyToken(token: string, requestGeneration: number) {
  setStatus("verifying", "正在向服务器验证…");

  let response: Response;
  try {
    response = await fetch("/api/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
  } catch {
    if (requestGeneration !== generation) return;
    setStatus("error", "验证失败", "网络请求失败，无法连接验证接口。");
    return;
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (requestGeneration !== generation) return;

  const result = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;

  if (response.ok && result && result.success === true) {
    setStatus("success", "验证成功", "服务端已确认该验证令牌有效。");
    return;
  }

  const reason =
    result && typeof result.error === "string" && result.error.trim()
      ? result.error.trim()
      : `服务端返回异常（HTTP ${response.status}）。`;
  setStatus("error", "验证失败", reason);
}

function mountWidget() {
  const element = document.createElement("cap-widget") as CapWidget;
  element.setAttribute("data-cap-api-endpoint", `${capUrl}/${encodeURIComponent(siteKey)}/`);
  element.setAttribute("data-cap-action", "demo");
  element.setAttribute("data-cap-lang", "zh-cn");

  element.addEventListener("progress", (event) => {
    const progress = Math.max(0, Math.min(100, Math.round(Number(event.detail?.progress ?? 0))));
    setStatus("progress", `正在验证（${progress}%）`);
  });

  element.addEventListener("solve", (event) => {
    const token = event.detail?.token;
    if (typeof token !== "string" || token.trim() === "") {
      generation += 1;
      setStatus("error", "验证失败", "组件未返回有效的验证令牌。");
      return;
    }
    generation += 1;
    const requestGeneration = generation;
    setStatus("verifying", "组件验证完成，正在向服务器验证…");
    void verifyToken(token, requestGeneration);
  });

  element.addEventListener("error", (event) => {
    generation += 1;
    const detail = event.detail;
    const message = detail?.message?.trim() || "验证组件发生错误。";
    const code = detail?.code ? `错误代码：${detail.code}` : "";
    setStatus("error", "验证失败", code ? `${message}（${code}）` : message);
  });

  element.addEventListener("reset", () => {
    resetToIdle();
  });

  widget = element;
  widgetArea.append(element);
}

resetButton.addEventListener("click", () => {
  resetToIdle();
  widget?.reset();
});

if (configError) {
  showConfigError(configError);
} else {
  mountWidget();
}
