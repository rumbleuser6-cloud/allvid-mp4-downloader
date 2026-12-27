const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";
const FFMPEG = process.env.FFMPEG_LOCATION || undefined;
const MAX_SECONDS = 15 * 60;
const MAX_HEIGHT = 720;

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/api/", rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false }));

function isAllowedUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const exact = new Set([
    "youtube.com", "youtu.be", "m.youtube.com", "youtube-nocookie.com",
    "tiktok.com", "vm.tiktok.com", "vt.tiktok.com",
    "facebook.com", "fb.watch", "m.facebook.com",
    "instagram.com", "instagr.am", "vimeo.com", "dailymotion.com",
    "twitch.tv", "x.com", "twitter.com", "reddit.com"
  ]);
  return exact.has(host) || [...exact].some(d => host.endsWith("." + d));
}

function runYtDlp(args, timeoutMs = 45_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(YTDLP, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", d => { stdout += d.toString(); });
    child.stderr.on("data", d => { stderr += d.toString(); });
    child.on("error", err => { clearTimeout(timer); reject(err); });
    child.on("close", code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr || "Unable to read video information."));
      resolve(stdout);
    });
  });
}

function validRequestUrl(req, res) {
  const raw = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  if (!raw || raw.length > 2048 || !isAllowedUrl(raw)) {
    res.status(400).json({ error: "Enter a valid HTTPS link from a supported public video platform." });
    return null;
  }
  return raw;
}

app.post("/api/info", async (req, res) => {
  const raw = validRequestUrl(req, res);
  if (!raw) return;
  try {
    const args = ["--no-playlist", "--no-warnings", "--skip-download", "--dump-single-json", raw];
    const info = JSON.parse(await runYtDlp(args));
    const heights = [...new Set((info.formats || [])
      .filter(f => Number(f.height) > 0 && Number(f.height) <= MAX_HEIGHT)
      .map(f => Number(f.height)))].sort((a, b) => a - b);
    const choices = [120, 240, 360, 720].map(height => ({
      height,
      available: heights.some(h => h <= height),
      actualHeight: heights.filter(h => h <= height).sort((a, b) => b - a)[0] || null
    }));
    const previewFormat = (info.formats || [])
      .filter(f => f.url && Number(f.height) > 0 && Number(f.height) <= MAX_HEIGHT)
      .sort((a, b) => Number(b.height) - Number(a.height))[0];
    res.json({
      title: info.title || "Video preview",
      thumbnail: info.thumbnail || "",
      duration: Number(info.duration) || null,
      uploader: info.uploader || info.channel || "",
      formats: choices,
      previewUrl: previewFormat?.url || null,
      previewMime: previewFormat?.ext === "webm" ? "video/webm" : "video/mp4"
    });
  } catch (err) {
    const msg = /Unsupported URL/i.test(err.message) ? "This platform or link is not currently supported." :
      /Sign in|login|private|members-only/i.test(err.message) ? "This video is private or requires sign-in. Restricted videos are not supported." :
      "Couldn't load this video. Check the link or try another public video.";
    res.status(422).json({ error: msg });
  }
});

app.post("/api/download", async (req, res) => {
  const raw = validRequestUrl(req, res);
  if (!raw) return;
  const height = Number(req.body?.height);
  if (![120, 240, 360, 720].includes(height)) {
    return res.status(400).json({ error: "Choose 120p, 240p, 360p, or 720p." });
  }

  const id = crypto.randomUUID();
  const tempDir = path.join(os.tmpdir(), `allvid-${id}`);
  fs.mkdirSync(tempDir, { recursive: true });
  const output = path.join(tempDir, "video.%(ext)s");
  const format = `bestvideo[height<=${height}]+bestaudio/best[height<=${height}]`;
  const args = [
    "--no-playlist", "--no-warnings", "--restrict-filenames",
    "--max-filesize", "500M", "--match-filter", "duration <= 900",
    "-f", format, "--merge-output-format", "mp4", "-o", output,
    "--print", "after_move:filepath", raw
  ];
  if (FFMPEG) args.splice(args.length - 1, 0, "--ffmpeg-location", FFMPEG);

  let finished = false;
  const cleanup = () => { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {} };
  const child = spawn(YTDLP, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  const timer = setTimeout(() => child.kill("SIGKILL"), MAX_SECONDS * 1000);
  child.stdout.on("data", d => { stdout += d.toString(); });
  child.stderr.on("data", d => { stderr += d.toString(); });
  child.on("error", () => {
    clearTimeout(timer); cleanup();
    if (!res.headersSent) res.status(503).json({ error: "Downloader could not start. Install yt-dlp and FFmpeg on the server." });
  });
  child.on("close", code => {
    clearTimeout(timer);
    if (finished) return;
    const savedPath = stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop();
    if (code !== 0 || !savedPath || !fs.existsSync(savedPath)) {
      cleanup();
      if (!res.headersSent) res.status(422).json({ error: "That resolution may not be available, or the video could not be downloaded. Try a lower quality." });
      return;
    }
    finished = true;
    res.download(savedPath, `allvid-${height}p.mp4`, () => cleanup());
  });
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.listen(PORT, () => console.log(`ALLVID running at http://localhost:${PORT}`));
