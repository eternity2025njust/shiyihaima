const play = document.getElementById("play");
const install = document.getElementById("install");
const installInfo = document.getElementById("install-info");
const offline = document.getElementById("offline");
const offlineStatus = document.getElementById("offline-status");
const launch = document.getElementById("launch");
const game = document.getElementById("game");
const canvas = document.getElementById("game-canvas");
const loading = document.getElementById("loading");
const progress = document.getElementById("progress");
const loadStatus = document.getElementById("load-status");
const retry = document.getElementById("retry");
const rotate = document.getElementById("rotate");
const portrait = window.matchMedia("(orientation: portrait)");
const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const touchMode = ios || /Android/i.test(navigator.userAgent) ||
  window.matchMedia("(pointer: coarse)").matches ||
  new URLSearchParams(location.search).get("touch") === "1";
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const assetIndexPath = "runtime-assets.json";
let installPrompt;
let gameInstance;
let textReceiver;
let multilineInput;
const textDialog = document.getElementById("text-dialog");
const textForm = document.getElementById("text-form");
const gameInput = document.getElementById("game-input");

function finishTextEntry(accepted) {
  const receiver = textReceiver;
  textReceiver = undefined;
  if (textDialog.open) textDialog.close();
  if (receiver && gameInstance) {
    gameInstance.SendMessage(receiver, accepted ? "AcceptText" : "CancelText", accepted ? gameInput.value : undefined);
  }
  if (!touchMode) canvas.focus({ preventScroll: true });
}

window.PickMemOpenTextEntry = (receiver, current, placeholder, limit, multiline) => {
  if (!gameInstance || textDialog.open) return false;
  textReceiver = receiver;
  multilineInput = multiline;
  gameInput.value = current;
  gameInput.placeholder = placeholder;
  gameInput.maxLength = limit > 0 ? limit : 1000;
  gameInput.rows = multiline ? 4 : 2;
  gameInput.enterKeyHint = multiline ? "enter" : "done";
  textDialog.showModal();
  gameInput.focus();
  return true;
};

window.PickMemCloseTextEntry = receiver => {
  if (textReceiver !== receiver) return;
  textReceiver = undefined;
  textDialog.close();
};

textForm.addEventListener("submit", event => {
  event.preventDefault();
  finishTextEntry(true);
});
document.getElementById("cancel-text").addEventListener("click", () => finishTextEntry(false));
textDialog.addEventListener("cancel", event => {
  event.preventDefault();
  finishTextEntry(false);
});
gameInput.addEventListener("keydown", event => {
  if (!multilineInput && event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    finishTextEntry(true);
  }
});

function showInstallInfo(text) {
  installInfo.textContent = text;
  installInfo.hidden = !text;
  install.setAttribute("aria-expanded", String(Boolean(text)));
}

install.hidden = Boolean(standalone);
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener("appinstalled", () => {
  showInstallInfo("");
  install.hidden = true;
  installPrompt = undefined;
});

install.addEventListener("click", async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = undefined;
    try {
      await prompt.prompt();
      if ((await prompt.userChoice).outcome === "accepted") install.hidden = true;
      return;
    } catch { /* The browser menu remains available. */ }
  }
  const hint = ios
    ? "在 Safari 中点“分享”，选择“添加到主屏幕”，开启“作为网页 App 打开”后点“添加”。"
    : "在手机浏览器的菜单中，选择“安装应用”或“添加到主屏幕”。";
  showInstallInfo(installInfo.hidden ? hint : "");
});

const worker = "serviceWorker" in navigator && window.isSecureContext
  ? navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).catch(() => null)
  : Promise.resolve(null);

function sendToWorker(registration, type, onProgress) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      if (data.progress != null) {
        onProgress?.(data.progress);
        return;
      }
      channel.port1.close();
      if (data.error) reject(new Error(data.error));
      else resolve(data.complete);
    };
    registration.active.postMessage({ type }, [channel.port2]);
  });
}

worker.then(async registration => {
  if (!registration?.active) return;
  offline.hidden = false;
  try {
    if (await sendToWorker(registration, "offline-status")) {
      offline.textContent = "已下载离线资源";
      offline.disabled = true;
    }
  } catch { /* A failed status check remains recoverable by downloading. */ }
});

offline.addEventListener("click", async () => {
  offline.disabled = true;
  offlineStatus.hidden = false;
  offlineStatus.textContent = "正在准备下载…";
  try {
    const registration = await worker;
    if (!registration?.active) throw new Error("当前浏览器无法保存离线资源。");
    await sendToWorker(registration, "offline-download", value => {
      offlineStatus.textContent = `正在下载离线资源 ${Math.round(value * 100)}%`;
    });
    offline.textContent = "已下载离线资源";
    offlineStatus.textContent = "下载完成。可以断网游玩。";
  } catch {
    offlineStatus.textContent = "下载未完成，请检查网络和可用存储后重试。";
    offline.disabled = false;
  }
});

function refreshOrientation() {
  rotate.hidden = game.hidden || !touchMode || !portrait.matches;
}

portrait.addEventListener("change", refreshOrientation);
play.addEventListener("click", start);
retry.addEventListener("click", () => location.reload());
canvas.addEventListener("contextmenu", event => event.preventDefault());

async function resolveAsset(asset, temporaryUrls, onProgress) {
  if (typeof asset === "string") return asset;
  const blobs = [];
  for (const part of asset.parts) {
    const response = await fetch(part);
    if (!response.ok) throw new Error(`资源分片加载失败 (${response.status})`);
    blobs.push(await response.blob());
    onProgress?.(blobs.length / asset.parts.length);
  }
  const url = URL.createObjectURL(new Blob(blobs, { type: asset.type }));
  temporaryUrls.push(url);
  return url;
}

async function start() {
  play.disabled = true;
  launch.hidden = true;
  game.hidden = false;
  document.body.style.overflow = "hidden";
  refreshOrientation();
  const temporaryUrls = [];
  function showError(message) {
    loadStatus.textContent = message;
    loading.hidden = false;
    progress.hidden = true;
    retry.hidden = false;
  }

  try {
    if (!("WebGL2RenderingContext" in window)) {
      throw new Error("当前浏览器不支持 WebGL 2。请使用最新版 Safari、Chrome 或 Edge。");
    }
    const response = await fetch(assetIndexPath);
    if (!response.ok) throw new Error("无法读取游戏资源清单，请重新加载。");
    const assets = await response.json();
    const config = {
      companyName: "PickMem",
      productName: "拾忆海马体协议",
      productVersion: assets.version,
      streamingAssetsUrl: "StreamingAssets",
      devicePixelRatio: Math.min(devicePixelRatio || 1, touchMode ? 1.25 : 1.75),
      showBanner: (message, type) => {
        if (type === "error") showError(message);
      },
      errorHandler: message => {
        console.error(message);
        showError("游戏运行中断，请重新加载。");
        return true;
      },
    };
    const loader = document.createElement("script");
    loader.src = assets.loader;
    const loaderReady = new Promise((resolve, reject) => {
      loader.onload = resolve;
      loader.onerror = () => reject(new Error("无法加载游戏引擎，请检查网络。"));
    });
    document.head.append(loader);

    const engineReady = Promise.all(Object.entries(assets.engine).map(async ([key, asset]) => {
      const report = key === "dataUrl" ? value => {
        progress.value = value;
        loadStatus.textContent = `正在下载游戏数据 ${Math.round(value * 100)}%`;
      } : undefined;
      return [key, await resolveAsset(asset, temporaryUrls, report)];
    }));
    const [entries] = await Promise.all([engineReady, loaderReady]);
    Object.assign(config, Object.fromEntries(entries));
    gameInstance = await window.createUnityInstance(canvas, config, value => {
      progress.value = value;
      loadStatus.textContent = `正在载入游戏 ${Math.round(value * 100)}%`;
    });
    loading.hidden = true;
    if (!touchMode) canvas.focus({ preventScroll: true });
  } catch (error) {
    showError(error instanceof Error ? error.message : String(error));
  } finally {
    for (const url of temporaryUrls) URL.revokeObjectURL(url);
  }
}
