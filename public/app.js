const form = document.getElementById("download-form");
const input = document.getElementById("video-url");
const viewBtn = document.getElementById("view-btn");
const downloadBtn = document.getElementById("download-btn");
const statusBox = document.getElementById("status");
const progress = document.getElementById("progress-track");
const result = document.getElementById("video-result");
const qualityGrid = document.getElementById("quality-grid");
let selectedHeight = null;
let currentInfo = null;

document.getElementById("year").textContent = new Date().getFullYear();
document.getElementById("clear-btn").addEventListener("click", () => {
  input.value = "";
  result.hidden = true;
  currentInfo = null;
  selectedHeight = null;
  setStatus("Paste a public video link, then tap View Video.");
  input.focus();
});

function setStatus(message, kind = "") {
  statusBox.textContent = message;
  statusBox.className = `status ${kind}`;
}
function setBusy(busy, label = "View Video") {
  viewBtn.disabled = busy;
  viewBtn.querySelector("span").textContent = busy ? "Loading video..." : label;
  progress.classList.toggle("show", busy);
}
function formatDuration(seconds) {
  if (!seconds) return "";
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const url = input.value.trim();
  if (!url) return;
  result.hidden = true;
  currentInfo = null;
  selectedHeight = null;
  setBusy(true);
  setStatus("Checking the video link and available resolutions...");
  try {
    const response = await fetch("/api/info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url })
    });
    const info = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(info.error || "Unable to view this video.");
    currentInfo = info;
    document.getElementById("video-title").textContent = info.title;
    document.getElementById("video-uploader").textContent =
      [info.uploader, formatDuration(info.duration)].filter(Boolean).join(" • ");
    const thumb = document.getElementById("video-thumbnail");
    thumb.src = info.thumbnail || "";
    thumb.hidden = !info.thumbnail;
    const video = document.getElementById("video-preview");
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.hidden = true;
    // A direct preview URL is optional; many platforms block browser playback.
    if (info.previewUrl) {
      video.src = info.previewUrl;
      video.hidden = false;
      video.addEventListener("error", () => { video.hidden = true; }, { once: true });
    }
    qualityGrid.querySelectorAll(".quality-option").forEach(btn => {
      const entry = info.formats.find(f => f.height === Number(btn.dataset.height));
      const available = Boolean(entry?.available);
      btn.disabled = !available;
      btn.classList.remove("selected");
      btn.querySelector("small").textContent = available ? "Available" : "Unavailable";
    });
    downloadBtn.disabled = true;
    document.getElementById("quality-hint").textContent = "Choose an available resolution to continue.";
    result.hidden = false;
    setStatus("Video found! Choose your preferred resolution.", "success");
    result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    setBusy(false);
  }
});

qualityGrid.addEventListener("click", event => {
  const btn = event.target.closest(".quality-option");
  if (!btn || btn.disabled || !currentInfo) return;
  selectedHeight = Number(btn.dataset.height);
  qualityGrid.querySelectorAll(".quality-option").forEach(b => b.classList.toggle("selected", b === btn));
  downloadBtn.disabled = false;
  document.getElementById("quality-hint").textContent = `${selectedHeight}p selected. Ready to download.`;
});

downloadBtn.addEventListener("click", async () => {
  if (!selectedHeight || !currentInfo) return;
  downloadBtn.disabled = true;
  downloadBtn.querySelector("span").textContent = `Preparing ${selectedHeight}p...`;
  progress.classList.add("show");
  setStatus(`Preparing your ${selectedHeight}p MP4. Please wait...`);
  try {
    const response = await fetch("/api/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: input.value.trim(), height: selectedHeight })
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Download failed. Try a lower resolution.");
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = `allvid-${selectedHeight}p.mp4`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    setStatus(`Your ${selectedHeight}p video is ready. Check your Downloads folder.`, "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    downloadBtn.disabled = false;
    downloadBtn.querySelector("span").textContent = "DOWNLOAD";
    progress.classList.remove("show");
  }
});
