const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const ffmpeg = require('fluent-ffmpeg');
const archiver = require('archiver');

const app = express();
const PORT = process.env.PORT || 3000;

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const OUTPUT_DIR = path.join(__dirname, 'output');
[UPLOAD_DIR, OUTPUT_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Upload ----------

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const id = uuidv4();
    const ext = path.extname(file.originalname);
    cb(null, `${id}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 * 1024 } // 5GB ceiling, adjust as needed
});

app.post('/api/upload', upload.single('video'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No video file received.' });

  const videoPath = req.file.path;
  const videoId = path.basename(req.file.filename, path.extname(req.file.filename));

  ffmpeg.ffprobe(videoPath, (err, metadata) => {
    if (err) {
      console.error('ffprobe error:', err.message);
      return res.status(500).json({ error: 'Could not read video metadata. Is ffmpeg installed?' });
    }
    const duration = metadata.format.duration;
    res.json({
      videoId,
      filename: req.file.filename,
      originalName: req.file.originalname,
      duration
    });
  });
});

// Serve the raw uploaded video so the browser <video> tag can play/scrub it
app.get('/api/video/:filename', (req, res) => {
  const filePath = path.join(UPLOAD_DIR, req.params.filename);
  if (!fs.existsSync(filePath)) return res.status(404).end();

  const stat = fs.statSync(filePath);
  const range = req.headers.range;

  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
    const chunkSize = end - start + 1;
    const stream = fs.createReadStream(filePath, { start, end });
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': 'video/mp4'
    });
    stream.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': 'video/mp4'
    });
    fs.createReadStream(filePath).pipe(res);
  }
});

// ---------- Clipping ----------

// In-memory job status tracker (fine for a personal/local tool)
const jobs = {};

function runClip(inputPath, start, duration, outputPath) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .setStartTime(start)
      .duration(duration)
      .outputOptions(['-c copy', '-avoid_negative_ts make_zero'])
      .on('end', resolve)
      .on('error', (err) => {
        // Fallback: some formats can't stream-copy at arbitrary cut points cleanly.
        // Retry with re-encode for a clean cut.
        ffmpeg(inputPath)
          .setStartTime(start)
          .duration(duration)
          .outputOptions(['-c:v libx264', '-c:a aac', '-preset veryfast'])
          .on('end', resolve)
          .on('error', reject)
          .save(outputPath);
      })
      .save(outputPath);
  });
}

app.post('/api/clip', async (req, res) => {
  const { filename, mode, interval, segments } = req.body;
  if (!filename) return res.status(400).json({ error: 'Missing filename.' });

  const inputPath = path.join(UPLOAD_DIR, filename);
  if (!fs.existsSync(inputPath)) return res.status(404).json({ error: 'Uploaded video not found.' });

  const jobId = uuidv4();
  jobs[jobId] = { status: 'processing', progress: 0, total: 0 };
  res.json({ jobId });

  try {
    let clipSpecs = [];

    if (mode === 'fixed') {
      const secs = Number(interval);
      if (!secs || secs <= 0) throw new Error('Invalid interval.');
      const meta = await new Promise((resolve, reject) =>
        ffmpeg.ffprobe(inputPath, (err, data) => (err ? reject(err) : resolve(data)))
      );
      const duration = meta.format.duration;
      let start = 0;
      let idx = 1;
      while (start < duration) {
        const clipDur = Math.min(secs, duration - start);
        clipSpecs.push({ start, duration: clipDur, name: `clip_${String(idx).padStart(2, '0')}.mp4` });
        start += secs;
        idx++;
      }
    } else if (mode === 'manual') {
      if (!Array.isArray(segments) || segments.length === 0) throw new Error('No segments provided.');
      clipSpecs = segments.map((seg, i) => ({
        start: Number(seg.start),
        duration: Number(seg.end) - Number(seg.start),
        name: (seg.name && seg.name.trim() ? seg.name.trim().replace(/[^a-z0-9_\-]/gi, '_') : `clip_${i + 1}`) + '.mp4'
      }));
    } else {
      throw new Error('Invalid mode.');
    }

    jobs[jobId].total = clipSpecs.length;
    const jobDir = path.join(OUTPUT_DIR, jobId);
    fs.mkdirSync(jobDir, { recursive: true });

    for (let i = 0; i < clipSpecs.length; i++) {
      const spec = clipSpecs[i];
      const outPath = path.join(jobDir, spec.name);
      await runClip(inputPath, spec.start, spec.duration, outPath);
      jobs[jobId].progress = i + 1;
    }

    // Zip it up
    const zipPath = path.join(OUTPUT_DIR, `${jobId}.zip`);
    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = archiver('zip', { zlib: { level: 9 } });
      output.on('close', resolve);
      archive.on('error', reject);
      archive.pipe(output);
      archive.directory(jobDir, false);
      archive.finalize();
    });

    jobs[jobId].status = 'done';
    jobs[jobId].zip = `${jobId}.zip`;
  } catch (err) {
    console.error('Clip job failed:', err.message);
    jobs[jobId].status = 'error';
    jobs[jobId].error = err.message;
  }
});

app.get('/api/status/:jobId', (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  res.json(job);
});

app.get('/api/download/:jobId', (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job || job.status !== 'done') return res.status(404).json({ error: 'Not ready.' });
  const zipPath = path.join(OUTPUT_DIR, job.zip);
  res.download(zipPath, 'clips.zip');
});

app.listen(PORT, () => {
  console.log(`Video Clipper running at http://localhost:${PORT}`);
  console.log('Make sure ffmpeg is installed and available on your PATH.');
});
